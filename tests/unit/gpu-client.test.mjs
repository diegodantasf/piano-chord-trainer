import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ChordTheory = require('../../src/theory.js');
globalThis.ChordTheory = ChordTheory;
const ChordDSP = require('../../src/dsp.js');
globalThis.ChordDSP = ChordDSP;
const GpuChordClient = require('../../src/gpu-client.js');
const PracticeSession = require('../../src/session.js');

const { CATALOG, parseSequenceString } = ChordTheory;
const {
  DEFAULT_GPU_WS_URL,
  getDefaultGpuServerUrl,
  deriveHttpUrls,
  downsampleFloatToInt16,
  adaptGpuMessageToSessionFrame,
} = GpuChordClient;

describe('GpuChordClient helpers', () => {
  it('derives HTTP health, UI, and hooks URLs from WS/WSS URLs', () => {
    assert.deepEqual(deriveHttpUrls('wss://192.168.18.5:8765/ws/stream'), {
      healthUrl: 'https://192.168.18.5:8765/health',
      uiUrl: 'https://192.168.18.5:8765/',
      hooksBaseUrl: 'https://192.168.18.5:8765/hooks',
    });
    assert.deepEqual(deriveHttpUrls('ws://127.0.0.1:8765/ws/stream?sr=16000'), {
      healthUrl: 'http://127.0.0.1:8765/health',
      uiUrl: 'http://127.0.0.1:8765/',
      hooksBaseUrl: 'http://127.0.0.1:8765/hooks',
    });
  });

  it('derives default GPU WebSocket URL from LAN origin or falls back to default', () => {
    assert.equal(
      getDefaultGpuServerUrl({ hostname: 'diegodantasf.github.io', port: '', protocol: 'https:', host: 'diegodantasf.github.io' }),
      DEFAULT_GPU_WS_URL
    );
    assert.equal(
      getDefaultGpuServerUrl({ hostname: '192.168.18.5', port: '8765', protocol: 'https:', host: '192.168.18.5:8765' }),
      'wss://192.168.18.5:8765/ws/stream'
    );
    assert.equal(
      getDefaultGpuServerUrl({ hostname: '127.0.0.1', port: '8765', protocol: 'http:', host: '127.0.0.1:8765' }),
      'ws://127.0.0.1:8765/ws/stream'
    );
  });

  it('downsamples 48 kHz Float32 audio to 16 kHz Int16 PCM with anti-aliasing', () => {
    const input = new Float32Array(4800); // 100 ms @ 48 kHz
    input.fill(0.5);
    const out = downsampleFloatToInt16(input, 48000, 16000);
    assert.equal(out.length, 1600);
    assert.ok(out[0] > 16000 && out[0] <= 16400);
    assert.ok(out[1599] > 16000 && out[1599] <= 16400);

    // 14 kHz tone at 48 kHz would alias to 2 kHz without low-pass filtering;
    // verify the 7-tap Hann FIR attenuates 14 kHz strongly relative to 1 kHz.
    const tone1k = new Float32Array(4800);
    const tone14k = new Float32Array(4800);
    for (let i = 0; i < 4800; i++) {
      tone1k[i] = 0.8 * Math.sin((2 * Math.PI * 1000 * i) / 48000);
      tone14k[i] = 0.8 * Math.sin((2 * Math.PI * 14000 * i) / 48000);
    }
    const out1k = downsampleFloatToInt16(tone1k, 48000, 16000);
    const out14k = downsampleFloatToInt16(tone14k, 48000, 16000);
    const peak = (arr) => {
      let m = 0;
      for (let i = 10; i < arr.length - 10; i++) m = Math.max(m, Math.abs(arr[i]));
      return m;
    };
    assert.ok(peak(out1k) > 22000, `Expected strong 1 kHz passband peak, got ${peak(out1k)}`);
    assert.ok(peak(out14k) < peak(out1k) * 0.25, `Expected 14 kHz attenuated, got ${peak(out14k)} vs ${peak(out1k)}`);
  });

  it('builds tuned WS URL params and sends generic lifecycle and config events', () => {
    const client = new GpuChordClient();
    const built = new URL(client._buildWsUrl('wss://192.168.18.5:8765/ws/stream', 'tok'));
    assert.equal(built.searchParams.get('sr'), '16000');
    assert.equal(built.searchParams.get('format'), 'int16');
    assert.equal(built.searchParams.get('window_s'), '1.2');
    assert.equal(built.searchParams.get('hop_ms'), '80');
    assert.equal(built.searchParams.get('tail_ms'), '100');
    assert.equal(built.searchParams.get('edge_skip_ms'), '20');
    assert.equal(built.searchParams.get('min_midi'), '48');
    assert.equal(built.searchParams.get('max_midi'), '76');
    assert.equal(built.searchParams.get('smooth'), 'false');
    assert.equal(built.searchParams.get('token'), 'tok');

    const fullBuilt = new URL(client._buildWsUrl('wss://192.168.18.5:8765/ws/stream', '', 21, 108));
    assert.equal(fullBuilt.searchParams.get('min_midi'), '21');
    assert.equal(fullBuilt.searchParams.get('max_midi'), '108');

    const sent = [];
    const origWs = globalThis.WebSocket;
    globalThis.WebSocket = { OPEN: 1 };
    try {
      client.ws = { readyState: 1, send: (msg) => sent.push(JSON.parse(msg)) };
      assert.equal(client.sendEvent('chord_confirmed', { target_chord: 'Cmaj7' }), true);
      assert.deepEqual(sent[0], { target_chord: 'Cmaj7', type: 'chord_confirmed' });
      assert.equal(client.sendConfig({ min_midi: 21, max_midi: 108 }), true);
      assert.deepEqual(sent[1], { min_midi: 21, max_midi: 108, type: 'config' });
      assert.equal(client.minMidi, 21);
      assert.equal(client.maxMidi, 108);
    } finally {
      globalThis.WebSocket = origWs;
    }
  });

  it('preserves sample count, pitch accuracy, continuity, and chunk invariance in 128-sample StreamingDownsampler', () => {
    const { StreamingDownsampler } = GpuChordClient;
    assert.equal(typeof StreamingDownsampler, 'function');

    const concatChunks = (chunks) => {
      let total = 0;
      for (const c of chunks) total += c.length;
      const out = new Int16Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.length;
      }
      return out;
    };

    const goertzelMag = (samples, startIdx, endIdx, targetHz, sr) => {
      const omega = (2 * Math.PI * targetHz) / sr;
      const coeff = 2 * Math.cos(omega);
      let q1 = 0;
      let q2 = 0;
      for (let i = startIdx; i < endIdx; i++) {
        const q0 = coeff * q1 - q2 + samples[i];
        q2 = q1;
        q1 = q0;
      }
      return Math.sqrt(Math.max(0, q1 * q1 + q2 * q2 - q1 * q2 * coeff));
    };

    for (const inSr of [48000, 44100]) {
      const signal = new Float32Array(inSr);
      for (let i = 0; i < inSr; i++) {
        signal[i] = 0.6 * Math.sin((2 * Math.PI * 440.0 * i) / inSr);
      }

      const streamRs = new StreamingDownsampler(inSr, 16000);
      const chunks = [];
      for (let off = 0; off < inSr; off += 128) {
        chunks.push(streamRs.process(signal.subarray(off, Math.min(inSr, off + 128))));
      }
      const streamed = concatChunks(chunks);

      // Zero dropped cycles across 1.0s (only small FIR lookahead tail buffered)
      assert.ok(
        Math.abs(streamed.length - 16000) <= 4,
        `[${inSr}] Expected ~16000 samples, got ${streamed.length}`
      );

      // Bit-for-bit chunk invariance vs contiguous processing
      const batchRs = new StreamingDownsampler(inSr, 16000);
      const batched = batchRs.process(signal);
      assert.deepEqual(streamed, batched, `[${inSr}] 128-sample chunks diverged from batch output`);

      // DFT/Goertzel peak must sit at 440.0 Hz (+-1 Hz), not pitch-shifted to ~447 Hz
      let bestHz = 0;
      let bestMag = -1;
      for (let f = 430.0; f <= 455.0; f += 0.25) {
        const mag = goertzelMag(streamed, 200, streamed.length, f, 16000);
        if (mag > bestMag) {
          bestMag = mag;
          bestHz = f;
        }
      }
      assert.ok(
        Math.abs(bestHz - 440.0) <= 1.0,
        `[${inSr}] Expected 440 Hz peak, got ${bestHz} Hz`
      );
      const mag447 = goertzelMag(streamed, 200, streamed.length, 447.0, 16000);
      assert.ok(
        bestMag > mag447 * 4,
        `[${inSr}] Expected strong peak at 440 Hz vs 447 Hz (${bestMag} vs ${mag447})`
      );

      // Zero 381 Hz chunk-boundary click spike (check |diff| by index mod 42)
      const diffs = [];
      for (let i = 200; i < streamed.length - 1; i++) {
        diffs.push(Math.abs(streamed[i + 1] - streamed[i]));
      }
      const modMeans = [];
      for (let phase = 0; phase < 42; phase++) {
        let sum = 0;
        let cnt = 0;
        for (let i = phase; i < diffs.length; i += 42) {
          sum += diffs[i];
          cnt++;
        }
        modMeans.push(sum / cnt);
      }
      const sorted = [...modMeans].sort((a, b) => a - b);
      const medianDiff = sorted[Math.floor(sorted.length / 2)];
      const maxDiff = sorted[sorted.length - 1];
      assert.ok(
        maxDiff <= medianDiff * 1.05,
        `[${inSr}] Chunk boundary spike detected: max=${maxDiff.toFixed(1)} vs median=${medianDiff.toFixed(1)}`
      );
    }

    // Verify 14 kHz anti-aliasing in 128-sample streaming chunks
    const s1k = new Float32Array(4800);
    const s14k = new Float32Array(4800);
    for (let i = 0; i < 4800; i++) {
      s1k[i] = 0.8 * Math.sin((2 * Math.PI * 1000 * i) / 48000);
      s14k[i] = 0.8 * Math.sin((2 * Math.PI * 14000 * i) / 48000);
    }
    const rs1 = new StreamingDownsampler(48000, 16000);
    const rs14 = new StreamingDownsampler(48000, 16000);
    const o1 = [];
    const o14 = [];
    for (let off = 0; off < 4800; off += 128) {
      o1.push(rs1.process(s1k.subarray(off, Math.min(4800, off + 128))));
      o14.push(rs14.process(s14k.subarray(off, Math.min(4800, off + 128))));
    }
    const out1k = concatChunks(o1);
    const out14k = concatChunks(o14);
    const peak = (arr) => {
      let m = 0;
      for (let i = 20; i < arr.length - 20; i++) m = Math.max(m, Math.abs(arr[i]));
      return m;
    };
    assert.ok(peak(out1k) > 22000);
    assert.ok(peak(out14k) < peak(out1k) * 0.25);
  });

  it('adapts Cmaj7, G/B, Fmaj9->Fmaj7, N, and single-note messages for PracticeSession', () => {
    const cmaj7 = adaptGpuMessageToSessionFrame({
      chord: 'Cmaj7',
      raw_chord: 'Cmaj7',
      root_pc: 0,
      quality: 'maj7',
      bass_pc: 0,
      bass_midi: 48,
      active_midis: [48, 60, 64, 67, 71],
      active_notes: [
        { midi: 48, pitch_class: 0, frame_prob: 0.7 },
        { midi: 64, pitch_class: 4, frame_prob: 0.65 },
        { midi: 67, pitch_class: 7, frame_prob: 0.65 },
        { midi: 71, pitch_class: 11, frame_prob: 0.6 },
      ],
      confidence: 0.92,
      onset_spread_ms: 15,
      rms_db: -22,
    }, 0.08, CATALOG);

    assert.equal(cmaj7.detection.best.chord.key, '0:maj7');
    assert.equal(cmaj7.chromaRes.lowestBassPc, 0);
    assert.equal(cmaj7.gpuOnsetSpreadMs, 15);

    const gb = adaptGpuMessageToSessionFrame({
      chord: 'G/B',
      raw_chord: 'G/B',
      root_pc: 7,
      quality: '',
      bass_pc: 11,
      bass_midi: 47,
      active_midis: [47, 55, 59, 62],
      confidence: 0.9,
      onset_spread_ms: 10,
      rms_db: -24,
    }, 0.07, CATALOG);
    assert.equal(gb.detection.best.chord.key, '7:');
    assert.equal(gb.chromaRes.lowestBassPc, 11);

    const fmaj9 = adaptGpuMessageToSessionFrame({
      chord: 'Fmaj9',
      raw_chord: 'Fmaj9',
      root_pc: 5,
      quality: 'maj9',
      bass_pc: 5,
      bass_midi: 53,
      active_midis: [53, 57, 60, 64, 67],
      confidence: 0.88,
      onset_spread_ms: 20,
      rms_db: -24,
    }, 0.07, CATALOG);
    assert.equal(fmaj9.detection.best.chord.key, '5:maj7');

    const single = adaptGpuMessageToSessionFrame({
      chord: 'N',
      raw_chord: 'N',
      active_midis: [60],
      confidence: 0,
      rms_db: -30,
    }, 0.04, CATALOG);
    assert.equal(single.detection.best, null);
    assert.equal(single.detection.isSingleNote, true);

    const silence = adaptGpuMessageToSessionFrame({
      chord: 'N',
      raw_chord: 'N',
      active_midis: [],
      confidence: 0,
      rms_db: -80,
    }, 0.001, CATALOG);
    assert.equal(silence.detection.best, null);
    assert.equal(silence.detection.isSingleNote, false);
  });
});

describe('PracticeSession driven by adapted GPU frames', () => {
  it('advances C -> G/B and enforces block-chord synchrony via gpuOnsetSpreadMs', () => {
    const settings = { playStyle: 'block', holdTimeMs: 300, strictness: 'exact', enforceSlash: true };

    // 1) Arpeggiated spread (> 165ms) must be rejected in block mode
    const sReject = new PracticeSession();
    sReject.loadSequence(parseSequenceString('C').chords, true, 0);
    let t = 0;
    let lastSnap = null;
    for (let i = 0; i < 20; i++) {
      const adapted = adaptGpuMessageToSessionFrame({
        chord: 'C',
        raw_chord: 'C',
        root_pc: 0,
        quality: '',
        bass_pc: 0,
        bass_midi: 48,
        active_midis: [48, 60, 64, 67],
        confidence: 0.9,
        onset_spread_ms: 240,
        rms_db: -20,
      }, 0.09, CATALOG);
      lastSnap = sReject.processFrame({
        freqBuf: null,
        ...adapted,
        rms: 0.09,
        sampleRate: 48000,
        fftSize: 16384,
        nowMs: t,
        dtMs: 25,
        activeGate: 0.014,
      }, settings);
      t += 25;
    }
    assert.equal(sReject.completed, false);
    assert.equal(lastSnap.blockSyncState, 'rejected');

    // 2) Synchronous C -> G/B progression advances and completes
    const sOk = new PracticeSession();
    sOk.loadSequence(parseSequenceString('C G/B').chords, true, 0);
    t = 0;
    for (let i = 0; i < 20; i++) {
      const adapted = adaptGpuMessageToSessionFrame({
        chord: 'C',
        raw_chord: 'C',
        root_pc: 0,
        quality: '',
        bass_pc: 0,
        bass_midi: 48,
        active_midis: [48, 60, 64, 67],
        confidence: 0.92,
        onset_spread_ms: 15,
        rms_db: -20,
      }, 0.09, CATALOG);
      sOk.processFrame({
        freqBuf: null,
        ...adapted,
        rms: 0.09,
        sampleRate: 48000,
        fftSize: 16384,
        nowMs: t,
        dtMs: 25,
        activeGate: 0.014,
      }, settings);
      t += 25;
      if (sOk.stepIndex === 1) break;
    }
    assert.equal(sOk.stepIndex, 1);

    for (let i = 0; i < 20; i++) {
      const adapted = adaptGpuMessageToSessionFrame({
        chord: 'G/B',
        raw_chord: 'G/B',
        root_pc: 7,
        quality: '',
        bass_pc: 11,
        bass_midi: 47,
        active_midis: [47, 55, 59, 62],
        confidence: 0.91,
        onset_spread_ms: 12,
        rms_db: -20,
      }, 0.09, CATALOG);
      sOk.processFrame({
        freqBuf: null,
        ...adapted,
        rms: 0.09,
        sampleRate: 48000,
        fftSize: 16384,
        nowMs: t,
        dtMs: 25,
        activeGate: 0.014,
      }, settings);
      t += 25;
      if (sOk.completed) break;
    }
    assert.equal(sOk.completed, true);
  });

  it('fuses GPU predictions with 48 kHz high-register FFT rescue and corroboration', () => {
    const { fuseGpuAndLocalFrame } = GpuChordClient;
    const cChord = CATALOG.find(c => c.key === '0:');
    const gChord = CATALOG.find(c => c.key === '7:');
    assert.ok(cChord && gChord);

    const makeDet = (chord, conf) => ({
      best: chord ? { chord, score: 0.85 } : null,
      second: null,
      confidence: conf,
      isSingleNote: false,
      isNoise: false,
    });

    // 1) Confident GPU (>= 0.50) always wins over FFT
    const gpuStrong = {
      chromaRes: { lowestBassMidi: 48 },
      detection: makeDet(gChord, 0.85),
      gpuOnsetSpreadMs: 12,
    };
    const r1 = fuseGpuAndLocalFrame(gpuStrong, { lowestBassMidi: 72 }, makeDet(cChord, 0.90));
    assert.equal(r1.source, 'gpu');
    assert.equal(r1.detection.best.chord.key, '7:');
    assert.equal(r1.confirmMsOverride, 100);
    assert.equal(r1.isGpuConfident, true);

    // 2a) Weak/empty GPU + high-register FFT in FULL mode (maxMidi=108) -> fft_high_rescue
    const gpuEmpty = {
      chromaRes: { lowestBassMidi: -1 },
      detection: makeDet(null, 0),
      gpuOnsetSpreadMs: null,
    };
    const r2Full = fuseGpuAndLocalFrame(
      gpuEmpty,
      { lowestBassMidi: 72 },
      makeDet(cChord, 0.78),
      { minMidi: 21, maxMidi: 108 }
    );
    assert.equal(r2Full.source, 'fft_high_rescue');
    assert.equal(r2Full.detection.best.chord.key, '0:');
    assert.equal(r2Full.gpuOnsetSpreadMs, null);
    assert.equal(r2Full.confirmMsOverride, null);
    assert.equal(r2Full.isGpuConfident, false);

    // 2b) Weak/empty GPU + high-register FFT in CENTER mode (maxMidi=76) -> excluded (stays GPU empty)
    const r2Center = fuseGpuAndLocalFrame(
      gpuEmpty,
      { lowestBassMidi: 72 },
      makeDet(cChord, 0.78),
      { minMidi: 48, maxMidi: 76 }
    );
    assert.equal(r2Center.source, 'gpu');
    assert.equal(r2Center.detection.best, null);

    // 3) Weak/empty GPU + low-register FFT (MIDI 48 < 72) does NOT override GPU
    const r3 = fuseGpuAndLocalFrame(gpuEmpty, { lowestBassMidi: 48 }, makeDet(cChord, 0.90));
    assert.equal(r3.source, 'gpu');
    assert.equal(r3.detection.best, null);
    assert.equal(r3.isGpuConfident, false);

    // 4a) Partial GPU (conf 0.34, G) + matching FFT (conf 0.80, G) -> gpu_fft_corroborated
    const gpuWeakG = {
      chromaRes: { lowestBassMidi: 55 },
      detection: makeDet(gChord, 0.34),
      gpuOnsetSpreadMs: 18,
    };
    const r4a = fuseGpuAndLocalFrame(gpuWeakG, { lowestBassMidi: 55 }, makeDet(gChord, 0.80));
    assert.equal(r4a.source, 'gpu_fft_corroborated');
    assert.equal(r4a.detection.best.chord.key, '7:');
    assert.equal(r4a.confirmMsOverride, 120);
    assert.equal(r4a.isGpuConfident, true);

    // 4b) Partial GPU (G) + mismatched FFT (C, low octave) -> does NOT corroborate
    const r4b = fuseGpuAndLocalFrame(gpuWeakG, { lowestBassMidi: 48 }, makeDet(cChord, 0.80));
    assert.equal(r4b.source, 'gpu');
    assert.equal(r4b.detection.best.chord.key, '7:');
    assert.equal(r4b.isGpuConfident, false);
  });

  it('honors GPU confirmMsOverride (100 ms) and 0.30x soft RMS gate sustain in PracticeSession', () => {
    const settings = { playStyle: 'block', holdTimeMs: 300, strictness: 'exact', enforceSlash: true };
    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('C').chords, true, 0);

    const adapted = adaptGpuMessageToSessionFrame({
      chord: 'C',
      raw_chord: 'C',
      root_pc: 0,
      quality: '',
      bass_pc: 0,
      bass_midi: 60,
      active_midis: [60, 64, 67],
      confidence: 0.90,
      onset_spread_ms: 10,
      rms_db: -38,
    }, 0.005, CATALOG);

    // Feed frames at rms = 0.005 vs activeGate = 0.014 (~0.36x activeGate, below 0.55x FFT sustain floor)
    // Confirm happens at 100ms instead of 220ms when confirmMsOverride=100 & isGpuConfident=true.
    let snapAt100 = null;
    for (let i = 0; i < 4; i++) {
      snapAt100 = session.processFrame({
        freqBuf: null,
        ...adapted,
        rms: 0.005,
        sampleRate: 48000,
        fftSize: 16384,
        nowMs: (i + 1) * 25,
        dtMs: 25,
        activeGate: 0.014,
        confirmMsOverride: 100,
        isGpuConfident: true,
      }, settings);
    }
    assert.equal(snapAt100.isConfirmedLive, true, 'Expected confirmation by 100 ms under confirmMsOverride=100');
  });

  it('excludes sub-C3 and above-E5 notes in ChordDSP.foldChromaAndBass when center range [48, 76] is set', () => {
    const cleanAmp = new Float32Array(109);
    // Out-of-range low D2 (38) + high A5 (81) + center C4-E4-G4 (60, 64, 67)
    cleanAmp[38] = 0.90;
    cleanAmp[60] = 0.80;
    cleanAmp[64] = 0.75;
    cleanAmp[67] = 0.78;
    cleanAmp[81] = 0.85;

    const centered = ChordDSP.foldChromaAndBass(cleanAmp, -18, 'default', null, { minMidi: 48, maxMidi: 76 });
    assert.equal(centered.lowestBassMidi, 60);
    assert.equal(centered.lowestBassPc, 0);
    assert.deepEqual([...centered.activeMidis], [60, 64, 67]);
    const centerDet = ChordDSP.detectChordFromChroma(centered, 'default');
    assert.equal(centerDet.best.chord.key, '0:');

    // Pure out-of-range notes produce zero chroma energy inside center range [48, 76]
    const outsideOnly = new Float32Array(109);
    outsideOnly[36] = 0.90; // C2
    outsideOnly[40] = 0.85; // E2
    outsideOnly[84] = 0.90; // C6
    const emptyCenter = ChordDSP.foldChromaAndBass(outsideOnly, -18, 'default', null, { minMidi: 48, maxMidi: 76 });
    assert.equal(emptyCenter.lowestBassMidi, -1);
    assert.equal(emptyCenter.activeMidis.size, 0);
  });
});
