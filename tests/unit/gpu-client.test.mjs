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

  it('builds tuned WS URL params and sends generic lifecycle events', () => {
    const client = new GpuChordClient();
    const built = new URL(client._buildWsUrl('wss://192.168.18.5:8765/ws/stream', 'tok'));
    assert.equal(built.searchParams.get('sr'), '16000');
    assert.equal(built.searchParams.get('format'), 'int16');
    assert.equal(built.searchParams.get('hop_ms'), '100');
    assert.equal(built.searchParams.get('tail_ms'), '80');
    assert.equal(built.searchParams.get('smooth'), 'false');
    assert.equal(built.searchParams.get('token'), 'tok');

    const sent = [];
    const origWs = globalThis.WebSocket;
    globalThis.WebSocket = { OPEN: 1 };
    try {
      client.ws = { readyState: 1, send: (msg) => sent.push(JSON.parse(msg)) };
      assert.equal(client.sendEvent('chord_confirmed', { target_chord: 'Cmaj7' }), true);
      assert.deepEqual(sent[0], { target_chord: 'Cmaj7', type: 'chord_confirmed' });
    } finally {
      globalThis.WebSocket = origWs;
    }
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
});
