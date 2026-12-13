// Shared deterministic audio-pipeline test harness for Stage 0 -> Stage 6 tests.
// Matches Web Audio API (BiquadFilterNode + AnalyserNode) bit-for-bit in pure Node.js
// with zero external dependencies.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SAMPLES_DIR = path.join(__dirname, 'samples');
export const GOLDENS_DIR = path.join(__dirname, 'goldens');
export const SRC_DIR = path.resolve(__dirname, '../../src');

export const PROFILES = ['default', 'clp845'];
export const PC_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const A4_HZ = 440;
export const FFT_SIZE = 16384;

export function midiToName(midi) {
  if (midi < 0) return 'none';
  const pc = ((midi % 12) + 12) % 12;
  const oct = Math.floor(midi / 12) - 1;
  return `${PC_NAMES[pc]}${oct}`;
}

// ===========================================================================
// PRODUCTION MODULE LOADER (../../src/theory.js, dsp.js, session.js)
// ===========================================================================
let _prodModules = null;

export function loadProductionModules() {
  if (_prodModules) return _prodModules;
  const require = createRequire(import.meta.url);
  const theoryPath = path.join(SRC_DIR, 'theory.js');
  const frontendPath = path.join(SRC_DIR, 'dsp-frontend.js');
  const dspPath = path.join(SRC_DIR, 'dsp.js');
  const sessionPath = path.join(SRC_DIR, 'session.js');

  const ChordTheory = require(theoryPath);
  globalThis.ChordTheory = ChordTheory;

  const ChordDSPFrontend = require(frontendPath);
  globalThis.ChordDSPFrontend = ChordDSPFrontend;

  const ChordDSP = require(dspPath);
  globalThis.ChordDSP = ChordDSP;

  const sessionMod = require(sessionPath);
  const PracticeSession = sessionMod.PracticeSession || sessionMod;

  if (
    !ChordDSP.MIC_FILTER_SPEC ||
    !ChordDSP.computeSpectralPeaks ||
    !ChordDSP.attenuateHarmonics ||
    !ChordDSP.foldChromaAndBass ||
    !ChordDSP.ChordStabilityGate
  ) {
    throw new Error(
      'Production src/dsp.js does not expose required modular stage exports ' +
      '(MIC_FILTER_SPEC, computeSpectralPeaks, attenuateHarmonics, foldChromaAndBass, ChordStabilityGate).'
    );
  }

  _prodModules = { ChordTheory, ChordDSPFrontend, ChordDSP, PracticeSession };
  return _prodModules;
}

// ===========================================================================
// WAV READER & W3C WEB AUDIO RBJ BIQUAD CASCADE
// ===========================================================================
export function readWavMono(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`Invalid WAV header in ${filePath}`);
  }
  let offset = 12;
  let sampleRate = 48000;
  let numChannels = 1;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (id === 'fmt ') {
      const audioFormat = buf.readUInt16LE(chunkStart);
      if (audioFormat !== 1) throw new Error(`Unsupported WAV format ${audioFormat} in ${filePath}`);
      numChannels = buf.readUInt16LE(chunkStart + 2);
      sampleRate = buf.readUInt32LE(chunkStart + 4);
      bitsPerSample = buf.readUInt16LE(chunkStart + 14);
    } else if (id === 'data') {
      dataStart = chunkStart;
      dataSize = size;
      break;
    }
    offset = chunkStart + size + (size & 1);
  }
  if (dataStart < 0 || bitsPerSample !== 16) {
    throw new Error(`Unsupported WAV structure (bits=${bitsPerSample}) in ${filePath}`);
  }

  const bytesPerFrame = numChannels * 2;
  const numFrames = Math.floor(dataSize / bytesPerFrame);
  const samples = new Float64Array(numFrames);
  const scale = 1 / (32768 * numChannels);
  for (let i = 0; i < numFrames; i++) {
    let sum = 0;
    const base = dataStart + i * bytesPerFrame;
    for (let c = 0; c < numChannels; c++) {
      sum += buf.readInt16LE(base + c * 2);
    }
    samples[i] = sum * scale;
  }
  return { samples, sampleRate, durationSec: numFrames / sampleRate };
}

export function computeWebAudioBiquad(type, cutoffHz, qDb, sampleRate) {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cw = Math.cos(w0);
  const sw = Math.sin(w0);
  const qLin = Math.pow(10, qDb / 20);
  const alpha = sw / (2 * qLin);

  let b0, b1, b2;
  if (type === 'lowpass') {
    b0 = (1 - cw) * 0.5;
    b1 = 1 - cw;
    b2 = (1 - cw) * 0.5;
  } else if (type === 'highpass') {
    b0 = (1 + cw) * 0.5;
    b1 = -(1 + cw);
    b2 = (1 + cw) * 0.5;
  } else {
    throw new Error(`Unsupported biquad type: ${type}`);
  }
  const a0 = 1 + alpha;
  const a1 = -2 * cw;
  const a2 = 1 - alpha;
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

export function buildMicFilterStages(micFilterSpec, sampleRate, getMicFilterStagesFn = null) {
  if (typeof getMicFilterStagesFn === 'function') {
    const rawStages = getMicFilterStagesFn(sampleRate);
    const stages = rawStages.map(s => computeWebAudioBiquad(s.type, s.frequencyHz, s.qDb, sampleRate));
    const hpHz = rawStages.find(s => s.type === 'highpass')?.frequencyHz ?? micFilterSpec.highpassHz;
    const lpHz = rawStages.find(s => s.type === 'lowpass')?.frequencyHz ?? micFilterSpec.lowpassHz;
    return { stages, rawStages, hpHz, lpHz };
  }
  const hpHz = micFilterSpec.highpassHz;
  const lpHz = Math.min(micFilterSpec.lowpassHz, Math.floor(sampleRate * (micFilterSpec.lowpassNyquistRatio || 0.45)));
  const qList = micFilterSpec.butterworthQDb || micFilterSpec.butterworth4QDb;
  const stages = [];
  for (const qDb of qList) {
    stages.push(computeWebAudioBiquad('highpass', hpHz, qDb, sampleRate));
  }
  for (const qDb of qList) {
    stages.push(computeWebAudioBiquad('lowpass', lpHz, qDb, sampleRate));
  }
  return { stages, hpHz, lpHz };
}

export function evalCascadeMagDb(stages, freqHz, sampleRate) {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  let magSq = 1;
  for (const { b0, b1, b2, a1, a2 } of stages) {
    const nr = b0 + b1 * cw + b2 * c2;
    const ni = -(b1 * sw + b2 * s2);
    const dr = 1 + a1 * cw + a2 * c2;
    const di = -(a1 * sw + a2 * s2);
    magSq *= (nr * nr + ni * ni) / (dr * dr + di * di);
  }
  return 10 * Math.log10(Math.max(1e-20, magSq));
}

export function applyBiquadCascade(samples, stages) {
  const cur = Float64Array.from(samples);
  const next = new Float64Array(samples.length);
  for (const { b0, b1, b2, a1, a2 } of stages) {
    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < cur.length; i++) {
      const x = cur[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      next[i] = y;
    }
    cur.set(next);
  }
  return cur;
}

// ===========================================================================
// COOLEY-TUKEY 16384-PT BLACKMAN FFT & OFFLINE ANALYSER
// ===========================================================================
const _fftCache = new Map();

function getFftPlan(N) {
  let plan = _fftCache.get(N);
  if (plan) return plan;

  const bits = Math.round(Math.log2(N));
  if (1 << bits !== N) throw new Error(`FFT size must be power of 2, got ${N}`);

  const bitRev = new Uint32Array(N);
  for (let i = 0; i < N; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = r;
  }

  // W3C Web Audio AnalyserNode exact Blackman window (alpha = 0.16)
  const window = new Float64Array(N);
  const twoPiOverN = (2 * Math.PI) / N;
  const fourPiOverN = (4 * Math.PI) / N;
  for (let n = 0; n < N; n++) {
    window[n] = 0.42 - 0.5 * Math.cos(twoPiOverN * n) + 0.08 * Math.cos(fourPiOverN * n);
  }

  const cosTable = new Float64Array(N / 2);
  const sinTable = new Float64Array(N / 2);
  for (let i = 0; i < N / 2; i++) {
    const angle = (-2 * Math.PI * i) / N;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }

  plan = { N, bitRev, window, cosTable, sinTable, re: new Float64Array(N), im: new Float64Array(N) };
  _fftCache.set(N, plan);
  return plan;
}

export function computeBlackmanFftMag(samples, endIndex, fftSize = 16384) {
  const plan = getFftPlan(fftSize);
  const { N, bitRev, window, cosTable, sinTable, re, im } = plan;
  const startIndex = endIndex - N;

  for (let n = 0; n < N; n++) {
    const idx = startIndex + n;
    const x = idx >= 0 && idx < samples.length ? samples[idx] : 0;
    const r = bitRev[n];
    re[r] = x * window[n];
    im[r] = 0;
  }

  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1;
    const step = N / size;
    for (let i = 0; i < N; i += size) {
      let tableIdx = 0;
      for (let j = i; j < i + half; j++) {
        const k = j + half;
        const wr = cosTable[tableIdx];
        const wi = sinTable[tableIdx];
        tableIdx += step;
        const tr = re[k] * wr - im[k] * wi;
        const ti = re[k] * wi + im[k] * wr;
        re[k] = re[j] - tr;
        im[k] = im[j] - ti;
        re[j] += tr;
        im[j] += ti;
      }
    }
  }

  const halfN = N >> 1;
  const invN = 1 / N;
  const mag = new Float32Array(halfN);
  for (let k = 0; k < halfN; k++) {
    mag[k] = Math.hypot(re[k], im[k]) * invN;
  }
  return mag;
}

export function magToDb(mag) {
  const db = new Float32Array(mag.length);
  for (let k = 0; k < mag.length; k++) {
    const m = mag[k];
    db[k] = m > 0 ? 20 * Math.log10(m) : -Infinity;
  }
  return db;
}

export class OfflineAnalyser {
  constructor(fftSize = 16384, smoothingTimeConstant = 0.25) {
    this.fftSize = fftSize;
    this.smoothingTimeConstant = smoothingTimeConstant;
    this.prevMag = new Float32Array(fftSize >> 1);
    this.hasPrev = false;
  }

  reset() {
    this.prevMag.fill(0);
    this.hasPrev = false;
  }

  analyzeAt(samples, endIndex) {
    const rawMag = computeBlackmanFftMag(samples, endIndex, this.fftSize);
    const s = this.smoothingTimeConstant;
    const oneMinusS = 1 - s;
    const smoothed = new Float32Array(rawMag.length);
    if (!this.hasPrev || s <= 0) {
      smoothed.set(rawMag);
      this.hasPrev = true;
    } else {
      for (let k = 0; k < rawMag.length; k++) {
        smoothed[k] = s * this.prevMag[k] + oneMinusS * rawMag[k];
      }
    }
    this.prevMag.set(smoothed);

    const freqDb = magToDb(smoothed);
    const timeBuf = new Float32Array(this.fftSize);
    const start = endIndex - this.fftSize;
    for (let i = 0; i < this.fftSize; i++) {
      const idx = start + i;
      timeBuf[i] = idx >= 0 && idx < samples.length ? samples[idx] : 0;
    }
    return { mag: smoothed, freqDb, timeBuf };
  }
}

// ===========================================================================
// SPECTRAL METRICS
// ===========================================================================
export function computeRms(samples, startIdx = 0, endIdx = samples.length) {
  const s = Math.max(0, startIdx);
  const e = Math.min(samples.length, endIdx);
  if (e <= s) return 0;
  let sumSq = 0;
  for (let i = s; i < e; i++) sumSq += samples[i] * samples[i];
  return Math.sqrt(sumSq / (e - s));
}

export function bandEnergyDb(mag, sampleRate, fftSize, lowHz, highHz) {
  const binHz = sampleRate / fftSize;
  const kStart = Math.max(1, Math.ceil(lowHz / binHz));
  const kEnd = Math.min(mag.length - 1, Math.floor(highHz / binHz));
  let power = 0;
  for (let k = kStart; k <= kEnd; k++) {
    power += mag[k] * mag[k];
  }
  return 10 * Math.log10(Math.max(1e-16, power));
}

export function probePeakDb(freqDb, sampleRate, fftSize, targetHz, tolHz = 6) {
  const binHz = sampleRate / fftSize;
  const kStart = Math.max(1, Math.floor((targetHz - tolHz) / binHz));
  const kEnd = Math.min(freqDb.length - 1, Math.ceil((targetHz + tolHz) / binHz));
  let best = -160;
  let bestHz = targetHz;
  for (let k = kStart; k <= kEnd; k++) {
    if (freqDb[k] > best) {
      best = freqDb[k];
      bestHz = k * binHz;
    }
  }
  return { peakDb: best, freqHz: bestHz };
}

export function topSpectralPeaks(freqDb, sampleRate, fftSize, count = 8, minHz = 15, maxHz = 8000, minSepHz = 12) {
  const binHz = sampleRate / fftSize;
  const kMin = Math.max(2, Math.floor(minHz / binHz));
  const kMax = Math.min(freqDb.length - 2, Math.ceil(maxHz / binHz));
  const peaks = [];
  for (let k = kMin; k <= kMax; k++) {
    const b = freqDb[k];
    if (b > freqDb[k - 1] && b >= freqDb[k + 1] && b > -110) {
      const a = freqDb[k - 1];
      const c = freqDb[k + 1];
      const denom = a - 2 * b + c;
      let offset = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
      offset = Math.max(-0.5, Math.min(0.5, offset));
      const exactHz = (k + offset) * binHz;
      const peakDb = b - 0.25 * (a - c) * offset;
      peaks.push({ freqHz: exactHz, db: peakDb });
    }
  }
  peaks.sort((x, y) => y.db - x.db);
  const selected = [];
  for (const p of peaks) {
    if (selected.every(s => Math.abs(s.freqHz - p.freqHz) >= minSepHz)) {
      selected.push(p);
      if (selected.length >= count) break;
    }
  }
  return selected;
}

export function roundNum(val, digits = 3) {
  if (!Number.isFinite(val)) return val;
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

export function extractTopNoteAmps(arr, limit = 12) {
  const list = [];
  for (let m = 21; m < arr.length; m++) {
    if (arr[m] > 0.005) {
      list.push({ midi: m, note: midiToName(m), amp: roundNum(arr[m], 4) });
    }
  }
  list.sort((a, b) => b.amp - a.amp);
  return list.slice(0, limit);
}

// ===========================================================================
// SNAPSHOT CLIP DEFINITIONS (Stages 0 - 5)
// ===========================================================================
export const SNAPSHOT_CASES = [
  {
    id: 'yamaha_c5_c_major_noisy',
    file: '01_yamaha_c5_c_major_noisy.wav',
    windowEndSec: 0.45,
    expectedChord: 'C',
    expectedTarget: 'C',
    expectedBassPc: 0,
    expectedChordPcs: [0, 4, 7],
    isNoise: false,
    overtoneMidi: 83, // B5 = E4 H3
    overtoneLabel: 'E4_H3_B5',
    coreMidis: [48, 55, 60, 64, 67],
    probes: [
      { label: 'thump_30Hz', hz: 30, tolHz: 4, kind: 'stop_low' },
      { label: 'C2_65Hz', hz: 65.4, tolHz: 4, kind: 'pass_low' },
      { label: 'C4_262Hz', hz: 261.6, tolHz: 5, kind: 'pass_mid' },
      { label: 'E4_330Hz', hz: 329.6, tolHz: 5, kind: 'pass_mid' },
      { label: 'G4_392Hz', hz: 392.0, tolHz: 5, kind: 'pass_mid' },
      { label: 'E4_H3_988Hz', hz: 987.8, tolHz: 8, kind: 'pass_mid' },
      { label: 'hiss_5500Hz', hz: 5500, tolHz: 20, kind: 'stop_high_5500' },
    ],
  },
  {
    id: 'yamaha_c5_g_major_h3',
    file: '02_yamaha_c5_g_major_h3.wav',
    windowEndSec: 0.45,
    expectedChord: 'G',
    expectedTarget: 'G',
    expectedBassPc: 7,
    expectedChordPcs: [7, 11, 2],
    isNoise: false,
    overtoneMidi: 78, // F#5 = B3 H3
    overtoneLabel: 'B3_H3_Fs5',
    coreMidis: [43, 55, 59, 62, 67],
    probes: [
      { label: 'thump_28Hz', hz: 28, tolHz: 4, kind: 'stop_low' },
      { label: 'G2_98Hz', hz: 98.0, tolHz: 4, kind: 'pass_mid' },
      { label: 'B3_247Hz', hz: 246.9, tolHz: 5, kind: 'pass_mid' },
      { label: 'D4_294Hz', hz: 293.7, tolHz: 5, kind: 'pass_mid' },
      { label: 'G4_392Hz', hz: 392.0, tolHz: 5, kind: 'pass_mid' },
      { label: 'B3_H3_740Hz', hz: 740.0, tolHz: 8, kind: 'pass_mid' },
    ],
  },
  {
    id: 'steinway_slash_g_over_b',
    file: '03_steinway_slash_g_over_b.wav',
    windowEndSec: 0.50,
    expectedChord: 'G',
    expectedTarget: 'G/B',
    expectedBassPc: 11,
    expectedBassMidi: 47,
    expectedChordPcs: [7, 11, 2],
    isNoise: false,
    coreMidis: [47, 50, 55, 59, 62],
    probes: [
      { label: 'B2_123Hz', hz: 123.5, tolHz: 4, kind: 'pass_mid' },
      { label: 'D3_147Hz', hz: 146.8, tolHz: 4, kind: 'pass_mid' },
      { label: 'G3_196Hz', hz: 196.0, tolHz: 4, kind: 'pass_mid' },
      { label: 'B3_247Hz', hz: 246.9, tolHz: 5, kind: 'pass_mid' },
      { label: 'D4_294Hz', hz: 293.7, tolHz: 5, kind: 'pass_mid' },
    ],
  },
  {
    id: 'steinway_passband_c2_e6',
    file: '04_steinway_passband_c2_e6.wav',
    windowEndSec: 0.35,
    expectedChord: null, // Full-compass passband benchmark (C2+C4+G4+E6)
    expectedTarget: null,
    expectedBassPc: 0,
    expectedChordPcs: [0, 4, 7],
    isNoise: false,
    probes: [
      { label: 'thump_25Hz', hz: 25, tolHz: 4, kind: 'stop_low' },
      { label: 'thump_38Hz', hz: 38, tolHz: 4, kind: 'stop_low_38' },
      { label: 'C2_65Hz', hz: 65.4, tolHz: 4, kind: 'pass_low' },
      { label: 'C4_262Hz', hz: 261.6, tolHz: 5, kind: 'pass_mid' },
      { label: 'G4_392Hz', hz: 392.0, tolHz: 5, kind: 'pass_mid' },
      { label: 'E6_1319Hz', hz: 1318.5, tolHz: 8, kind: 'pass_high' },
      { label: 'hiss_5000Hz', hz: 5000, tolHz: 20, kind: 'stop_high_5000' },
      { label: 'hiss_6800Hz', hz: 6800, tolHz: 20, kind: 'stop_high_6800' },
    ],
  },
  {
    id: 'room_noise_moderate',
    file: '05_room_noise_and_hiss.wav',
    windowEndSec: 0.60,
    expectedChord: null,
    expectedTarget: null,
    isNoise: true,
    probes: [
      { label: 'hvac_32Hz', hz: 32, tolHz: 4, kind: 'stop_low' },
      { label: 'hiss_5500Hz', hz: 5500, tolHz: 20, kind: 'stop_high_5500' },
    ],
  },
  {
    id: 'room_noise_quiet_loophole',
    file: '05_room_noise_and_hiss.wav',
    windowEndSec: 1.80,
    expectedChord: null,
    expectedTarget: null,
    isNoise: true,
    probes: [],
  },
  {
    id: 'yamaha_c5_low_a0_major',
    file: '09_yamaha_c5_low_a0_major.wav',
    windowEndSec: 0.50,
    expectedChord: 'A',
    expectedTarget: 'A',
    expectedBassPc: 9,
    expectedBassMidi: 21,
    expectedChordPcs: [9, 1, 4],
    isNoise: false,
    coreMidis: [21, 28, 33, 37],
    probes: [
      { label: 'E2_82Hz', hz: 82.4, tolHz: 4, kind: 'pass_mid' },
      { label: 'A2_110Hz', hz: 110.0, tolHz: 5, kind: 'pass_mid' },
      { label: 'Cs3_139Hz', hz: 138.6, tolHz: 5, kind: 'pass_mid' },
    ],
  },
  {
    id: 'steinway_low_c1_phonemic_hp85',
    file: '10_steinway_low_c1_phonemic_hp85.wav',
    windowEndSec: 0.50,
    expectedChord: 'C',
    expectedTarget: 'C',
    expectedBassPc: 0,
    expectedBassMidi: 24,
    expectedChordPcs: [0, 4, 7],
    isNoise: false,
    coreMidis: [24, 31, 40],
    maxNonChord: 0.36,
    minSepRatio: 1.8,
    probes: [
      { label: 'E2_82Hz', hz: 82.4, tolHz: 4, kind: 'pass_mid' },
      { label: 'G2_98Hz', hz: 98.0, tolHz: 4, kind: 'pass_mid' },
    ],
  },
  {
    id: 'steinway_high_c6_triad',
    file: '11_steinway_high_c6_triad.wav',
    windowEndSec: 0.40,
    expectedChord: 'C',
    expectedTarget: 'C',
    expectedBassPc: 0,
    expectedBassMidi: 84,
    expectedChordPcs: [0, 4, 7],
    isNoise: false,
    coreMidis: [84, 88, 91],
    probes: [
      { label: 'C6_1052Hz', hz: 1052.0, tolHz: 12, kind: 'pass_high' },
      { label: 'E6_1326Hz', hz: 1326.0, tolHz: 12, kind: 'pass_high' },
      { label: 'G6_1580Hz', hz: 1580.0, tolHz: 14, kind: 'pass_high' },
    ],
  },
  {
    id: 'steinway_high_f7_c8_triad',
    file: '12_steinway_high_f7_c8_triad.wav',
    windowEndSec: 0.34,
    expectedChord: 'F',
    expectedTarget: 'F',
    expectedBassPc: 5,
    expectedBassMidi: 101,
    expectedChordPcs: [5, 9, 0],
    isNoise: false,
    coreMidis: [101, 105, 108],
    maxNonChord: 0.48,
    minSepRatio: 1.45,
    probes: [
      { label: 'F7_2822Hz', hz: 2822.0, tolHz: 25, kind: 'pass_high' },
      { label: 'A7_3615Hz', hz: 3615.0, tolHz: 30, kind: 'pass_high' },
      { label: 'C8_4296Hz', hz: 4296.0, tolHz: 35, kind: 'pass_c8' },
    ],
  },
  {
    id: 'yamaha_c5_wide_5oct_g',
    file: '13_yamaha_c5_wide_5oct_g.wav',
    windowEndSec: 0.42,
    expectedChord: 'G',
    expectedTarget: 'G',
    expectedBassPc: 7,
    expectedBassMidi: 31,
    expectedChordPcs: [7, 11, 2],
    isNoise: false,
    coreMidis: [31, 38, 83, 86, 91],
    maxNonChord: 0.34,
    probes: [
      { label: 'D2_73Hz', hz: 73.4, tolHz: 4, kind: 'pass_low' },
      { label: 'B5_988Hz', hz: 987.8, tolHz: 10, kind: 'pass_mid' },
      { label: 'D6_1175Hz', hz: 1174.7, tolHz: 12, kind: 'pass_high' },
      { label: 'G6_1568Hz', hz: 1568.0, tolHz: 18, kind: 'pass_high' },
    ],
  },
  {
    id: 'steinway_wide_slash_g_b1',
    file: '14_steinway_wide_slash_g_b1.wav',
    windowEndSec: 0.50,
    expectedChord: 'G',
    expectedTarget: 'G/B',
    expectedBassPc: 11,
    expectedBassMidi: 35,
    expectedChordPcs: [7, 11, 2],
    isNoise: false,
    coreMidis: [35, 67, 71, 74],
    probes: [
      { label: 'B1_62Hz', hz: 61.7, tolHz: 4, kind: 'pass_low' },
      { label: 'G4_392Hz', hz: 392.0, tolHz: 6, kind: 'pass_mid' },
      { label: 'B4_494Hz', hz: 493.9, tolHz: 6, kind: 'pass_mid' },
      { label: 'D5_587Hz', hz: 587.3, tolHz: 8, kind: 'pass_mid' },
    ],
  },
  {
    id: 'steinway_single_c1_adversarial',
    file: '15_steinway_single_c1_adversarial.wav',
    windowEndSec: 0.50,
    expectedChord: null,
    expectedTarget: null,
    isSingleNoteControl: true,
    expectedBassPc: 0,
    expectedBassMidi: 24,
    expectedChordPcs: [0],
    isNoise: false,
    coreMidis: [24],
    minCoreStrong: 1,
    probes: [
      { label: 'C1_H2_65Hz', hz: 65.4, tolHz: 4, kind: 'pass_low' },
      { label: 'C1_H3_98Hz', hz: 98.0, tolHz: 4, kind: 'pass_mid' },
    ],
  },
];

// ===========================================================================
// CACHED WAV / FILTERED CLIP LOADER
// ===========================================================================
const _wavCache = new Map();

export function getClip(filename) {
  if (_wavCache.has(filename)) return _wavCache.get(filename);
  const { ChordDSP } = loadProductionModules();
  const wav = readWavMono(path.join(SAMPLES_DIR, filename));
  const { stages, hpHz, lpHz } = buildMicFilterStages(
    ChordDSP.MIC_FILTER_SPEC,
    wav.sampleRate,
    ChordDSP.getMicFilterStages
  );
  const filtered = applyBiquadCascade(wav.samples, stages);
  const entry = { ...wav, stages, hpHz, lpHz, filtered };
  _wavCache.set(filename, entry);
  return entry;
}

// ===========================================================================
// STAGE 5 TOP-N CATALOG SCORER WITH PRODUCTION PARITY CHECK
// ===========================================================================
export function computeTopCandidates(ChordDSP, chromaRes, profileId, topN = 3) {
  const det = ChordDSP.detectChordFromChroma(chromaRes, profileId);
  if (!det || !det.best) {
    return { det, top3: [] };
  }
  const p = ChordDSP.PIANO_PROFILES[profileId] || ChordDSP.PIANO_PROFILES.default;
  const { chroma, chromaL2, lowestBassPc } = chromaRes;
  const avgW = 1 - p.completenessMinW;
  const scored = [];

  for (const chord of ChordDSP.CATALOG) {
    let cos = 0;
    for (let pc = 0; pc < 12; pc++) cos += chromaL2[pc] * chord.template[pc];

    let minTone = 1.0;
    let sumTone = 0;
    for (const pc of chord.pitchClasses) {
      const v = chroma[pc];
      sumTone += v;
      if (v < minTone) minTone = v;
    }
    const avgTone = sumTone / chord.pitchClasses.length;
    const completeness = p.completenessMinW * minTone + avgW * avgTone;

    let outSq = 0;
    let totalE = 0;
    for (let pc = 0; pc < 12; pc++) {
      totalE += chroma[pc];
      if (!chord.pcSet.has(pc)) {
        const excess = Math.max(0, chroma[pc] - p.outExcessFloor);
        outSq += excess * excess;
      }
    }
    const outPenalty = Math.sqrt(outSq) / Math.max(0.8, totalE * 0.40);

    let bassBonus = 0;
    if (lowestBassPc === chord.root) bassBonus = 0.085;
    else if (lowestBassPc !== -1 && chord.pcSet.has(lowestBassPc)) bassBonus = 0.025;
    else if (lowestBassPc !== -1) bassBonus = -0.09;

    let powerPenalty = 0;
    if (chord.typeId === '5') {
      const has3 = Math.max(chroma[(chord.root + 3) % 12], chroma[(chord.root + 4) % 12]);
      if (has3 > 0.22) powerPenalty = 0.25;
    }

    const parsimony = chord.parsimony + (
      p.overtoneParsimonyBoost > 0 && (chord.typeId === 'maj7' || chord.typeId === 'add9')
        ? p.overtoneParsimonyBoost
        : 0
    );

    const score =
      0.54 * cos +
      0.34 * completeness -
      p.outPenaltyW * outPenalty +
      bassBonus -
      parsimony -
      powerPenalty;

    scored.push({
      name: PC_NAMES[chord.root] + chord.label,
      key: chord.key,
      score,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const top3 = scored.slice(0, topN).map(e => ({
    name: e.name,
    score: roundNum(e.score, 4),
  }));

  const prodBestName = PC_NAMES[det.best.chord.root] + det.best.chord.label;
  if (top3[0].name !== prodBestName || Math.abs(scored[0].score - det.best.score) > 1e-4) {
    throw new Error(
      `Stage 5 top3 parity mismatch (${profileId}): catalog=${top3[0].name}(${scored[0].score.toFixed(4)}) vs prod=${prodBestName}(${det.best.score.toFixed(4)})`
    );
  }
  return { det, top3 };
}

// ===========================================================================
// CACHED PER-STAGE EVALUATORS (Stage 0 -> Stage 6)
// ===========================================================================
const _stageEvalCache = {};

export function evaluateStage0() {
  if (_stageEvalCache.stage0) return _stageEvalCache.stage0;
  const data = { fftSize: FFT_SIZE, clips: {} };
  const rawByClip = {};

  for (const sc of SNAPSHOT_CASES) {
    const clip = getClip(sc.file);
    const endIdx = Math.round(sc.windowEndSec * clip.sampleRate);
    const winStart = Math.max(0, endIdx - FFT_SIZE);
    const rawRms = computeRms(clip.samples, winStart, endIdx);
    const rawMag = computeBlackmanFftMag(clip.samples, endIdx, FFT_SIZE);
    const rawDb = magToDb(rawMag);

    const bands = {
      sub48Hz: roundNum(bandEnergyDb(rawMag, clip.sampleRate, FFT_SIZE, 15, 48), 2),
      pass48to4500Hz: roundNum(bandEnergyDb(rawMag, clip.sampleRate, FFT_SIZE, 48, 4500), 2),
      above4500Hz: roundNum(bandEnergyDb(rawMag, clip.sampleRate, FFT_SIZE, 4500, 12000), 2),
    };
    const probesDb = {};
    for (const pr of sc.probes) {
      probesDb[pr.label] = roundNum(probePeakDb(rawDb, clip.sampleRate, FFT_SIZE, pr.hz, pr.tolHz).peakDb, 2);
    }
    const peaks = topSpectralPeaks(rawDb, clip.sampleRate, FFT_SIZE, 8, 15, 8000, 12).map(p => ({
      freqHz: roundNum(p.freqHz, 1),
      db: roundNum(p.db, 2),
    }));

    data.clips[sc.id] = {
      file: sc.file,
      sampleRate: clip.sampleRate,
      windowEndSec: sc.windowEndSec,
      rms: roundNum(rawRms, 5),
      bandEnergyDb: bands,
      probesDb,
      topPeaks: peaks,
    };
    rawByClip[sc.id] = { rawRms, rawMag, rawDb, bands, probesDb };
  }

  _stageEvalCache.stage0 = { data, rawByClip };
  return _stageEvalCache.stage0;
}

export function evaluateStage1() {
  if (_stageEvalCache.stage1) return _stageEvalCache.stage1;
  const { ChordDSP } = loadProductionModules();
  const micSpec = ChordDSP.MIC_FILTER_SPEC;
  const { rawByClip } = evaluateStage0();

  const { stages: refStages, hpHz, lpHz } = buildMicFilterStages(micSpec, 48000, ChordDSP.getMicFilterStages);
  const transferResponseDb = {};
  for (const f of [20, 25, 30, 38, 40, 48, 55, 65.4, 87.3, 261.6, 440, 1318.5, 2600, 3000, 4186, 4500, 5500, 6000, 6800, 8000]) {
    transferResponseDb[`${f}Hz`] = roundNum(evalCascadeMagDb(refStages, f, 48000), 2);
  }

  const filterSpecSummary = {
    highpassHz: hpHz,
    lowpassHz: lpHz,
    stageCount: refStages.length,
  };
  if (Array.isArray(micSpec.highpassQDb) && Array.isArray(micSpec.lowpassQDb)) {
    filterSpecSummary.highpassQDb = micSpec.highpassQDb.map(q => roundNum(q, 5));
    filterSpecSummary.lowpassQDb = micSpec.lowpassQDb.map(q => roundNum(q, 5));
  } else if (Array.isArray(micSpec.butterworthQDb)) {
    filterSpecSummary.butterworthQDb = micSpec.butterworthQDb.map(q => roundNum(q, 5));
  }

  const data = {
    filterSpec: filterSpecSummary,
    transferResponseDb,
    clips: {},
  };
  const filteredByClip = {};

  for (const sc of SNAPSHOT_CASES) {
    const clip = getClip(sc.file);
    const endIdx = Math.round(sc.windowEndSec * clip.sampleRate);
    const winStart = Math.max(0, endIdx - FFT_SIZE);
    const raw = rawByClip[sc.id];

    const filtRms = computeRms(clip.filtered, winStart, endIdx);
    const filtMag = computeBlackmanFftMag(clip.filtered, endIdx, FFT_SIZE);
    const filtDb = magToDb(filtMag);
    const filtTimeBuf = new Float32Array(FFT_SIZE);
    const tStart = endIdx - FFT_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = tStart + i;
      filtTimeBuf[i] = idx >= 0 && idx < clip.filtered.length ? clip.filtered[idx] : 0;
    }

    const bandsAfter = {
      sub48Hz: roundNum(bandEnergyDb(filtMag, clip.sampleRate, FFT_SIZE, 15, 48), 2),
      pass48to4500Hz: roundNum(bandEnergyDb(filtMag, clip.sampleRate, FFT_SIZE, 48, 4500), 2),
      above4500Hz: roundNum(bandEnergyDb(filtMag, clip.sampleRate, FFT_SIZE, 4500, 12000), 2),
    };
    const bandDeltaDb = {
      sub48Hz: roundNum(bandsAfter.sub48Hz - raw.bands.sub48Hz, 2),
      pass48to4500Hz: roundNum(bandsAfter.pass48to4500Hz - raw.bands.pass48to4500Hz, 2),
      above4500Hz: roundNum(bandsAfter.above4500Hz - raw.bands.above4500Hz, 2),
    };
    const probeDeltasDb = {};
    for (const pr of sc.probes) {
      const afterDb = roundNum(probePeakDb(filtDb, clip.sampleRate, FFT_SIZE, pr.hz, pr.tolHz).peakDb, 2);
      const delta = roundNum(afterDb - raw.probesDb[pr.label], 2);
      probeDeltasDb[pr.label] = { beforeDb: raw.probesDb[pr.label], afterDb, deltaDb: delta };
    }

    const topPeaksAfter = topSpectralPeaks(filtDb, clip.sampleRate, FFT_SIZE, 8, 15, 8000, 12).map(p => ({
      freqHz: roundNum(p.freqHz, 1),
      db: roundNum(p.db, 2),
    }));

    data.clips[sc.id] = {
      rmsBefore: roundNum(raw.rawRms, 5),
      rmsAfter: roundNum(filtRms, 5),
      rmsDropDb: roundNum(20 * Math.log10(Math.max(1e-9, filtRms) / Math.max(1e-9, raw.rawRms)), 2),
      bandEnergyDb: bandsAfter,
      bandDeltaDb,
      probeDeltasDb,
      topPeaksAfter,
    };
    filteredByClip[sc.id] = { filtRms, filtMag, filtDb, filtTimeBuf, sampleRate: clip.sampleRate, bandDeltaDb, probeDeltasDb };
  }

  _stageEvalCache.stage1 = { data, filteredByClip, transferResponseDb };
  return _stageEvalCache.stage1;
}

export function evaluateStage2() {
  if (_stageEvalCache.stage2) return _stageEvalCache.stage2;
  const { ChordDSP } = loadProductionModules();
  const { filteredByClip } = evaluateStage1();

  const data = { clips: {} };
  const peaksByClip = {};

  for (const sc of SNAPSHOT_CASES) {
    const s1 = filteredByClip[sc.id];
    data.clips[sc.id] = {};
    peaksByClip[sc.id] = {};

    for (const profileId of PROFILES) {
      const res = ChordDSP.computeSpectralPeaks(s1.filtDb, s1.sampleRate, FFT_SIZE, A4_HZ, profileId, { timeBuf: s1.filtTimeBuf });
      peaksByClip[sc.id][profileId] = res;

      const entry = {
        maxDb: roundNum(res.maxDb, 2),
        meanDb: roundNum(res.meanDb, 2),
        crestDb: roundNum(res.crestDb, 2),
        isNoise: Boolean(res.isNoise),
        topRawNotePeaks: extractTopNoteAmps(res.noteAmp, 12),
      };
      if (typeof res.localCrestDb === 'number') {
        entry.localCrestDb = roundNum(res.localCrestDb, 2);
      }
      if (sc.overtoneMidi) {
        entry.overtoneProbe = {
          label: sc.overtoneLabel,
          midi: sc.overtoneMidi,
          rawAmp: roundNum(res.noteAmp[sc.overtoneMidi], 4),
        };
      }
      data.clips[sc.id][profileId] = entry;
    }
  }

  _stageEvalCache.stage2 = { data, peaksByClip };
  return _stageEvalCache.stage2;
}

export function evaluateStage3() {
  if (_stageEvalCache.stage3) return _stageEvalCache.stage3;
  const { ChordDSP } = loadProductionModules();
  const { peaksByClip } = evaluateStage2();

  const data = { clips: {} };
  const cleanByClip = {};
  const metricsByClip = {};

  for (const sc of SNAPSHOT_CASES) {
    if (sc.isNoise) continue;
    data.clips[sc.id] = {};
    cleanByClip[sc.id] = {};
    metricsByClip[sc.id] = {};

    for (const profileId of PROFILES) {
      const s2 = peaksByClip[sc.id][profileId];
      const cleanAmp = ChordDSP.attenuateHarmonics(s2.noteAmp, profileId, s2);
      cleanByClip[sc.id][profileId] = cleanAmp;

      const entry = {
        topCleanNotePeaks: extractTopNoteAmps(cleanAmp, 12),
      };
      const m = {};

      if (sc.overtoneMidi) {
        const before = s2.noteAmp[sc.overtoneMidi];
        const after = cleanAmp[sc.overtoneMidi];
        const dropPct = before > 1e-6 ? ((before - after) / before) * 100 : 0;
        entry.overtoneAttenuation = {
          label: sc.overtoneLabel,
          midi: sc.overtoneMidi,
          beforeAmp: roundNum(before, 4),
          afterAmp: roundNum(after, 4),
          dropPct: roundNum(dropPct, 1),
        };
        m.overtone = { before, after, dropPct };
      }

      if (sc.coreMidis) {
        const retention = {};
        let strongChordTones = 0;
        for (const midi of sc.coreMidis) {
          const b = s2.noteAmp[midi];
          const a = cleanAmp[midi];
          const ratio = b > 1e-6 ? a / b : 1;
          retention[midiToName(midi)] = { before: roundNum(b, 4), after: roundNum(a, 4), retainRatio: roundNum(ratio, 3) };
          if (a >= 0.05) strongChordTones++;
        }
        entry.coreToneRetention = retention;
        m.strongChordTones = strongChordTones;
      }

      data.clips[sc.id][profileId] = entry;
      metricsByClip[sc.id][profileId] = m;
    }
  }

  _stageEvalCache.stage3 = { data, cleanByClip, metricsByClip };
  return _stageEvalCache.stage3;
}

export function evaluateStage4() {
  if (_stageEvalCache.stage4) return _stageEvalCache.stage4;
  const { ChordDSP } = loadProductionModules();
  const { peaksByClip } = evaluateStage2();
  const { cleanByClip } = evaluateStage3();

  const data = { clips: {} };
  const foldedByClip = {};
  const metricsByClip = {};

  for (const sc of SNAPSHOT_CASES) {
    if (sc.isNoise) continue;
    data.clips[sc.id] = {};
    foldedByClip[sc.id] = {};
    metricsByClip[sc.id] = {};

    for (const profileId of PROFILES) {
      const s2 = peaksByClip[sc.id][profileId];
      const cleanAmp = cleanByClip[sc.id][profileId];
      const folded = ChordDSP.foldChromaAndBass(cleanAmp, s2.maxDb, profileId, s2);
      foldedByClip[sc.id][profileId] = folded;

      const chromaMap = {};
      const rawEnergyMap = {};
      for (let pc = 0; pc < 12; pc++) {
        chromaMap[PC_NAMES[pc]] = roundNum(folded.chroma[pc], 4);
        rawEnergyMap[PC_NAMES[pc]] = roundNum(folded.rawPcEnergy[pc], 6);
      }

      const chordSet = new Set(sc.expectedChordPcs || []);
      let chordToneMin = 1;
      let chordToneSum = 0;
      let nonChordToneMax = 0;
      let worstNonChordPc = -1;
      for (let pc = 0; pc < 12; pc++) {
        const v = folded.chroma[pc];
        if (chordSet.has(pc)) {
          if (v < chordToneMin) chordToneMin = v;
          chordToneSum += v;
        } else if (v > nonChordToneMax) {
          nonChordToneMax = v;
          worstNonChordPc = pc;
        }
      }
      const chordToneAvg = chordSet.size > 0 ? chordToneSum / chordSet.size : 0;
      const separationRatio = chordToneMin / Math.max(0.01, nonChordToneMax);

      data.clips[sc.id][profileId] = {
        chroma: chromaMap,
        chordToneMin: roundNum(chordToneMin, 4),
        chordToneAvg: roundNum(chordToneAvg, 4),
        nonChordToneMax: roundNum(nonChordToneMax, 4),
        worstNonChordNote: worstNonChordPc >= 0 ? PC_NAMES[worstNonChordPc] : 'none',
        separationRatio: roundNum(separationRatio, 2),
        rawPcEnergy: rawEnergyMap,
        lowestBassPc: folded.lowestBassPc,
        lowestBassNote: folded.lowestBassPc >= 0 ? PC_NAMES[folded.lowestBassPc] : 'none',
        lowestBassMidi: folded.lowestBassMidi,
        activeMidis: Array.from(folded.activeMidis).sort((a, b) => a - b),
      };
      metricsByClip[sc.id][profileId] = {
        chordToneMin,
        chordToneAvg,
        nonChordToneMax,
        worstNonChordPc,
        separationRatio,
      };
    }
  }

  _stageEvalCache.stage4 = { data, foldedByClip, metricsByClip };
  return _stageEvalCache.stage4;
}

export function evaluateStage5() {
  if (_stageEvalCache.stage5) return _stageEvalCache.stage5;
  const { ChordDSP } = loadProductionModules();
  const { filteredByClip } = evaluateStage1();
  const { foldedByClip } = evaluateStage4();

  const data = { clips: {} };
  const scoredByClip = {};

  for (const sc of SNAPSHOT_CASES) {
    data.clips[sc.id] = {};
    scoredByClip[sc.id] = {};

    for (const profileId of PROFILES) {
      let chromaRes;
      if (sc.isNoise) {
        const s1 = filteredByClip[sc.id];
        chromaRes = ChordDSP.extractChroma(s1.filtDb, s1.sampleRate, FFT_SIZE, A4_HZ, profileId, { timeBuf: s1.filtTimeBuf });
      } else {
        chromaRes = foldedByClip[sc.id][profileId];
      }

      const { det, top3 } = computeTopCandidates(ChordDSP, chromaRes, profileId, 3);
      const margin = det.best && det.second ? roundNum(det.best.score - det.second.score, 4) : 0;

      let targetMatch = null;
      if (sc.expectedTarget) {
        const target = ChordDSP.parseChordToken(sc.expectedTarget);
        targetMatch = ChordDSP.chordMatchesTarget(det, target, chromaRes.lowestBassPc, 'exact', true);
      }

      data.clips[sc.id][profileId] = {
        top3,
        margin,
        confidence: roundNum(det.confidence, 4),
        isSingleNote: Boolean(det.isSingleNote),
        isNoise: Boolean(det.isNoise),
        targetMatch,
      };
      scoredByClip[sc.id][profileId] = { det, top3, margin, targetMatch };
    }
  }

  _stageEvalCache.stage5 = { data, scoredByClip };
  return _stageEvalCache.stage5;
}

export function simulateTimeline(filename, { profileId, playStyle = 'block', targetSeq = 'C G Am F' }) {
  const { ChordDSP, PracticeSession } = loadProductionModules();
  const FPS = 60;
  const DT_MS = 1000 / FPS;
  const MIC_GATE = 0.014;
  const HOLD_TIME_MS = 300;

  const clip = getClip(filename);
  const analyser = new OfflineAnalyser(FFT_SIZE, 0.25);
  const session = new PracticeSession();
  session.loadSequence(ChordDSP.parseSequenceString(targetSeq).chords, true, 0);

  const totalFrames = Math.floor(clip.durationSec * FPS);
  const frames = [];
  const confirmedEvents = [];
  let lastConfirmedKey = null;

  for (let f = 0; f < totalFrames; f++) {
    const nowMs = f * DT_MS;
    const endIdx = Math.round((nowMs / 1000) * clip.sampleRate);
    const { freqDb, timeBuf } = analyser.analyzeAt(clip.filtered, endIdx);
    const rms = ChordDSP.computeWindowRms(timeBuf, clip.sampleRate);

    const snap = session.processFrame(
      {
        freqBuf: freqDb,
        timeBuf,
        rms,
        sampleRate: clip.sampleRate,
        fftSize: FFT_SIZE,
        nowMs,
        dtMs: DT_MS,
        activeGate: MIC_GATE,
      },
      {
        pianoProfile: profileId,
        playStyle,
        holdTimeMs: HOLD_TIME_MS,
        a4Hz: A4_HZ,
        strictness: 'exact',
        enforceSlash: true,
      }
    );

    const isConfirmedLive = Boolean(snap.isConfirmedLive && snap.confirmed);
    const confirmedChord = isConfirmedLive ? snap.confirmed.chord : null;
    const confirmedName = confirmedChord ? PC_NAMES[confirmedChord.root] + confirmedChord.label : null;
    const stickyName = snap.lastRecognized && snap.lastRecognized.chord
      ? PC_NAMES[snap.lastRecognized.chord.root] + snap.lastRecognized.chord.label
      : null;
    const blockOk = snap.blockSyncState === 'ok';

    if (isConfirmedLive && blockOk) {
      if (confirmedChord.key !== lastConfirmedKey) {
        confirmedEvents.push({ timeMs: roundNum(nowMs, 1), chord: confirmedName });
        lastConfirmedKey = confirmedChord.key;
      }
    } else if (!isConfirmedLive) {
      lastConfirmedKey = null;
    }

    const litKeyCount = isConfirmedLive ? (snap.confirmed.activeMidis ? snap.confirmed.activeMidis.size : 0) : 0;
    const litPillCount = isConfirmedLive ? confirmedChord.pitchClasses.length : 0;

    frames.push({
      tSec: nowMs / 1000,
      nowMs,
      rms,
      hasLiveAudio: snap.hasLiveAudio,
      isConfirmedLive,
      confirmedName,
      blockOk,
      blockSyncState: snap.blockSyncState,
      holdPct: snap.holdPct,
      stickyChordName: stickyName,
      litKeyCount,
      litPillCount,
      advanceEvent: snap.advanceEvent,
    });
  }

  return { frames, confirmedEvents, session };
}

export function evaluateStage6() {
  if (_stageEvalCache.stage6) return _stageEvalCache.stage6;
  const { ChordDSP } = loadProductionModules();
  const timing = ChordDSP.TIMING_DEFAULTS || {
    CHORD_CONFIRM_MS: 220,
    CONFIRM_MIN_CONFIDENCE: 0.50,
    SUSTAIN_MIN_CONFIDENCE: 0.42,
    LIVE_GLITCH_GRACE_MS: 80,
    BLOCK_WINDOW_MS: 165,
  };
  const BLOCK_WINDOW_MS = timing.BLOCK_WINDOW_MS || 165;
  const CONFIRM_T_MS = timing.CHORD_CONFIRM_MS || 220;

  const data = {
    timingSpec: {
      confirmMs: CONFIRM_T_MS,
      confirmMinConfidence: timing.CONFIRM_MIN_CONFIDENCE,
      sustainMinConfidence: timing.SUSTAIN_MIN_CONFIDENCE,
      liveGlitchGraceMs: timing.LIVE_GLITCH_GRACE_MS,
      candidateGlitchGraceMs: timing.CANDIDATE_GLITCH_GRACE_MS ?? 0,
      blockWindowMs: BLOCK_WINDOW_MS,
    },
    scenarios: {
      temporal_blip_and_sticky: {},
      pure_room_noise: {},
      arpeggio_block_vs_broken: {},
      yamaha_c5_progression: {},
      full_range_88key_chords: {},
      single_c1_overtone_reject: {},
    },
  };
  const details = {
    temporal_blip_and_sticky: {},
    pure_room_noise: {},
    arpeggio_block_vs_broken: {},
    yamaha_c5_progression: {},
    full_range_88key_chords: {},
    single_c1_overtone_reject: {},
  };

  // Scenario A: Temporal Blip + Room Noise + Stray Single Note + Sticky Hysteresis
  for (const profileId of PROFILES) {
    const sim = simulateTimeline('06_yamaha_c5_temporal_blip_and_sticky.wav', {
      profileId,
      playStyle: 'block',
      targetSeq: 'C G',
    });

    const firstC = sim.confirmedEvents.find(e => e.chord === 'C' && e.timeMs >= 200 && e.timeMs < 1400);
    const firstG = sim.confirmedEvents.find(e => e.chord === 'G' && e.timeMs >= 3500 && e.timeMs < 4800);

    const windowStats = (tStart, tEnd) => {
      const slice = sim.frames.filter(fr => fr.tSec >= tStart && fr.tSec <= tEnd);
      return {
        liveConfirmedFrames: slice.filter(fr => fr.isConfirmedLive).length,
        pillFlickerFrames: slice.filter(fr => fr.litPillCount > 0).length,
        keyFlickerFrames: slice.filter(fr => fr.litKeyCount > 0).length,
        holdCreepFrames: slice.filter(fr => fr.holdPct > 0).length,
        stickyChordsSeen: Array.from(new Set(slice.map(fr => fr.stickyChordName).filter(Boolean))),
      };
    };

    const silenceWin = windowStats(1.48, 1.88);
    const noiseWin = windowStats(1.92, 2.42);
    const blipFWin = windowStats(2.48, 2.95);
    const strayFs4Win = windowStats(2.98, 3.45);

    const cLatencyMs = firstC ? roundNum(firstC.timeMs - 200, 1) : -1;
    const gLatencyMs = firstG ? roundNum(firstG.timeMs - 3500, 1) : -1;
    const unexpectedChords = sim.confirmedEvents.filter(e => e.chord !== 'C' && e.chord !== 'G').map(e => e.chord);

    data.scenarios.temporal_blip_and_sticky[profileId] = {
      cConfirmLatencyMs: cLatencyMs,
      gConfirmLatencyMs: gLatencyMs,
      unexpectedChords,
      silenceWindow: silenceWin,
      noiseWindow: noiseWin,
      brief110msFBlipWindow: blipFWin,
      stray110msFs4Window: strayFs4Win,
      confirmedSequence: sim.confirmedEvents.map(e => e.chord),
      sessionCompleted: Boolean(sim.session.completed),
      sessionMisplays: sim.session.wrongChordEvents,
    };
    details.temporal_blip_and_sticky[profileId] = {
      sim,
      firstC,
      firstG,
      cLatencyMs,
      gLatencyMs,
      unexpectedChords,
      silenceWin,
      noiseWin,
      blipFWin,
      strayFs4Win,
    };
  }

  // Scenario B: Pure Room Noise (moderate + quiet -67dB loophole)
  for (const profileId of PROFILES) {
    const sim = simulateTimeline('05_room_noise_and_hiss.wav', {
      profileId,
      playStyle: 'block',
      targetSeq: 'C',
    });
    const liveFrames = sim.frames.filter(fr => fr.isConfirmedLive).length;
    const pillFrames = sim.frames.filter(fr => fr.litPillCount > 0).length;
    const keyFrames = sim.frames.filter(fr => fr.litKeyCount > 0).length;

    data.scenarios.pure_room_noise[profileId] = {
      liveConfirmedFrames: liveFrames,
      pillFlickerFrames: pillFrames,
      keyFlickerFrames: keyFrames,
      confirmedEventsCount: sim.confirmedEvents.length,
    };
    details.pure_room_noise[profileId] = { sim, liveFrames, pillFrames, keyFrames };
  }

  // Scenario C: Arpeggio Block Reject vs Broken Accept
  for (const profileId of PROFILES) {
    const simBlock = simulateTimeline('07_yamaha_c5_arpeggio_c.wav', { profileId, playStyle: 'block', targetSeq: 'C' });
    const simBroken = simulateTimeline('07_yamaha_c5_arpeggio_c.wav', { profileId, playStyle: 'broken', targetSeq: 'C' });

    const blockAcceptedFrames = simBlock.frames.filter(fr => fr.isConfirmedLive && fr.blockOk && fr.confirmedName === 'C').length;
    const blockRejectedFrames = simBlock.frames.filter(fr => fr.blockSyncState === 'rejected').length;
    const blockMaxHoldPct = Math.max(0, ...simBlock.frames.map(fr => fr.holdPct));
    const brokenFirstC = simBroken.confirmedEvents.find(e => e.chord === 'C');

    data.scenarios.arpeggio_block_vs_broken[profileId] = {
      blockAcceptedFrames,
      blockRejectedFrames,
      blockMaxHoldPct: roundNum(blockMaxHoldPct, 2),
      blockCompleted: Boolean(simBlock.session.completed),
      brokenConfirmed: Boolean(brokenFirstC),
      brokenCompleted: Boolean(simBroken.session.completed),
      brokenFirstConfirmedMs: brokenFirstC ? brokenFirstC.timeMs : -1,
    };
    details.arpeggio_block_vs_broken[profileId] = {
      simBlock,
      simBroken,
      blockAcceptedFrames,
      blockRejectedFrames,
      blockMaxHoldPct,
      brokenFirstC,
    };
  }

  // Scenario D: Full Real Yamaha C5 C -> G -> Am -> F Progression
  for (const profileId of PROFILES) {
    const sim = simulateTimeline('08_yamaha_c5_clp845_progression.wav', {
      profileId,
      playStyle: 'block',
      targetSeq: 'C G Am F',
    });
    const rawSeqNames = sim.confirmedEvents.map(e => e.chord);
    const seqNames = rawSeqNames.filter((c, i) => i === 0 || c !== rawSeqNames[i - 1]);
    const expected = ['C', 'G', 'Am', 'F'];
    const ghostChords = rawSeqNames.filter(c => !expected.includes(c));
    const advances = sim.frames
      .filter(fr => fr.advanceEvent)
      .map(fr => ({ timeMs: roundNum(fr.nowMs, 1), type: fr.advanceEvent.type, completed: fr.advanceEvent.type === 'complete' }));

    data.scenarios.yamaha_c5_progression[profileId] = {
      confirmedSequence: seqNames,
      confirmedTimesMs: sim.confirmedEvents.map(e => ({ chord: e.chord, timeMs: e.timeMs })),
      advances,
      ghostChords,
      sessionCompleted: Boolean(sim.session.completed),
      sessionMisplays: sim.session.wrongChordEvents,
    };
    details.yamaha_c5_progression[profileId] = { sim, seqNames, expected, ghostChords, advances };
  }

  // Scenario E: Full-88-Key Real-Piano Chords (A0 bass, HP85 sub-bass, C6, F7-C8, 5-oct G, G/B1)
  const FULL_RANGE_STAGE6_CLIPS = [
    { id: 'low_a0_major', file: '09_yamaha_c5_low_a0_major.wav', expectedChord: 'A', targetSeq: 'A', attackMs: 150 },
    { id: 'low_c1_phonemic_hp85', file: '10_steinway_low_c1_phonemic_hp85.wav', expectedChord: 'C', targetSeq: 'C', attackMs: 150 },
    { id: 'high_c6_triad', file: '11_steinway_high_c6_triad.wav', expectedChord: 'C', targetSeq: 'C', attackMs: 150 },
    { id: 'high_f7_c8_triad', file: '12_steinway_high_f7_c8_triad.wav', expectedChord: 'F', targetSeq: 'F', attackMs: 150 },
    { id: 'wide_5oct_g', file: '13_yamaha_c5_wide_5oct_g.wav', expectedChord: 'G', targetSeq: 'G', attackMs: 150 },
    { id: 'wide_slash_g_b1', file: '14_steinway_wide_slash_g_b1.wav', expectedChord: 'G', targetSeq: 'G/B', attackMs: 150 },
  ];
  for (const clipSpec of FULL_RANGE_STAGE6_CLIPS) {
    data.scenarios.full_range_88key_chords[clipSpec.id] = {};
    details.full_range_88key_chords[clipSpec.id] = {};
    for (const profileId of PROFILES) {
      const sim = simulateTimeline(clipSpec.file, {
        profileId,
        playStyle: 'block',
        targetSeq: clipSpec.targetSeq,
      });
      const firstMatch = sim.confirmedEvents.find(e => e.chord === clipSpec.expectedChord);
      const confirmLatencyMs = firstMatch ? roundNum(firstMatch.timeMs - clipSpec.attackMs, 1) : -1;
      const unexpectedChords = sim.confirmedEvents.filter(e => e.chord !== clipSpec.expectedChord).map(e => e.chord);

      data.scenarios.full_range_88key_chords[clipSpec.id][profileId] = {
        expectedChord: clipSpec.expectedChord,
        targetSeq: clipSpec.targetSeq,
        confirmLatencyMs,
        confirmedSequence: sim.confirmedEvents.map(e => e.chord),
        unexpectedChords,
        sessionCompleted: Boolean(sim.session.completed),
        sessionMisplays: sim.session.wrongChordEvents,
      };
      details.full_range_88key_chords[clipSpec.id][profileId] = {
        sim,
        clipSpec,
        firstMatch,
        confirmLatencyMs,
        unexpectedChords,
      };
    }
  }

  // Scenario F: Adversarial Isolated Single Note C1 (sub-C2 overtones must NOT confirm any chord)
  for (const profileId of PROFILES) {
    const sim = simulateTimeline('15_steinway_single_c1_adversarial.wav', {
      profileId,
      playStyle: 'block',
      targetSeq: 'C',
    });
    const liveFrames = sim.frames.filter(fr => fr.isConfirmedLive).length;
    const pillFrames = sim.frames.filter(fr => fr.litPillCount > 0).length;
    const keyFrames = sim.frames.filter(fr => fr.litKeyCount > 0).length;

    data.scenarios.single_c1_overtone_reject[profileId] = {
      liveConfirmedFrames: liveFrames,
      pillFlickerFrames: pillFrames,
      keyFlickerFrames: keyFrames,
      confirmedEventsCount: sim.confirmedEvents.length,
    };
    details.single_c1_overtone_reject[profileId] = { sim, liveFrames, pillFrames, keyFrames };
  }

  _stageEvalCache.stage6 = { data, details, timing, confirmMs: CONFIRM_T_MS, blockWindowMs: BLOCK_WINDOW_MS };
  return _stageEvalCache.stage6;
}

// ===========================================================================
// STRICT LOCKED GOLDEN COMPARATOR (exact tolerances from run_pipeline_tests.mjs)
// ===========================================================================
export const GOLDEN_TOLERANCES = [
  [/LatencyMs$|FirstConfirmedMs$|ConfirmMs$|AdvanceMs$|SpreadMs$/i, 18],
  [/FreqHz$|freqHz$/i, 3.5],
  [/Db$|db$/i, 0.25],
  [/dropPct$/i, 1.0],
  [/ratio$|Ratio$/i, 0.25],
  [/Rms$|rms$/i, 0.002],
  [/score$|margin$|confidence$/i, 0.008],
  [/chroma|rawPcEnergy|amp|Amp/i, 0.008],
  [/Frames$|Flickers$|Creep|Misplays|Count$|Midi$|Pc$/i, 0],
];

function resolveTol(fieldPath, tolMap) {
  for (const [pattern, tol] of tolMap) {
    if (pattern.test(fieldPath)) return tol;
  }
  return 0.01;
}

function collectGoldenDiffs(actual, golden, tolMap, prefix, failures) {
  if (golden === null || typeof golden !== 'object') {
    if (typeof golden === 'number' && typeof actual === 'number') {
      const tol = resolveTol(prefix, tolMap);
      if (Math.abs(actual - golden) > tol) {
        failures.push(`golden.${prefix}: actual=${actual}, expected=${golden} (±${tol})`);
      }
    } else if (actual !== golden) {
      failures.push(`golden.${prefix}: actual=${JSON.stringify(actual)}, expected=${JSON.stringify(golden)}`);
    }
    return;
  }
  if (Array.isArray(golden)) {
    if (!Array.isArray(actual) || actual.length !== golden.length) {
      failures.push(`golden.${prefix}.length: actual=${actual?.length}, expected=${golden.length}`);
      if (!Array.isArray(actual)) return;
    }
    const n = Math.min(actual.length, golden.length);
    for (let i = 0; i < n; i++) {
      collectGoldenDiffs(actual[i], golden[i], tolMap, `${prefix}[${i}]`, failures);
    }
    return;
  }
  if (actual === null || typeof actual !== 'object') {
    failures.push(`golden.${prefix}: actual=${JSON.stringify(actual)}, expected object`);
    return;
  }
  for (const key of Object.keys(golden)) {
    const nextPath = prefix ? `${prefix}.${key}` : key;
    collectGoldenDiffs(actual[key], golden[key], tolMap, nextPath, failures);
  }
}

export function assertMatchesGolden(stageName, actualData, tolMap = GOLDEN_TOLERANCES) {
  const updateGoldens = process.env.UPDATE_GOLDENS === '1' || process.argv.includes('--update-goldens');
  const goldenPath = path.join(GOLDENS_DIR, `${stageName}.json`);

  if (updateGoldens) {
    fs.mkdirSync(GOLDENS_DIR, { recursive: true });
    fs.writeFileSync(goldenPath, JSON.stringify(actualData, null, 2) + '\n', 'utf8');
    return;
  }

  assert.ok(
    fs.existsSync(goldenPath),
    `Missing golden file: ${goldenPath} (run with UPDATE_GOLDENS=1 or --update-goldens after verifying invariants)`
  );
  const locked = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));
  const failures = [];
  collectGoldenDiffs(actualData, locked, tolMap, '', failures);
  assert.equal(
    failures.length,
    0,
    `${stageName} golden mismatch (${failures.length} diffs):\n  - ${failures.slice(0, 20).join('\n  - ')}`
  );
}
