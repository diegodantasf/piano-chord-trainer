import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Frontend = require('../../src/dsp-frontend.js');

const {
  MIN_MIDI,
  MAX_MIDI,
  MIC_FILTER_SPEC,
  getMicFilterStages,
  formatMicFilterLabel,
  chooseShortFftSize,
  computeShortFftDb,
  railsbackOffsetSemitones,
  nominalInharmonicityB,
  inharmonicPartialFreqHz,
  computeSpectralPeaks,
} = Frontend;

const SR = 48000;
const FFT_SIZE = 16384;
const BIN_HZ = SR / FFT_SIZE;

function makeSpectrumWithPeaks(peaks, floorDb = -100) {
  const freqDb = new Float32Array(FFT_SIZE / 2).fill(floorDb);
  for (const { hz, db } of peaks) {
    const exactBin = hz / BIN_HZ;
    const center = Math.round(exactBin);
    for (let k = Math.max(2, center - 3); k <= Math.min(freqDb.length - 2, center + 3); k++) {
      const d = k - exactBin;
      const val = db - 16 * d * d;
      if (val > freqDb[k]) freqDb[k] = val;
    }
  }
  return freqDb;
}

describe('ChordDSPFrontend: Full-88-key Bounds, Bandpass & Short Real FFT', () => {
  it('covers full 88-key compass A0 (21) through C8 (108) and formats dynamic filter label', () => {
    assert.equal(MIN_MIDI, 21);
    assert.equal(MAX_MIDI, 108);
    assert.equal(formatMicFilterLabel(48000), '48–4.5kHz BP');
    assert.equal(formatMicFilterLabel(8000), '48–3.6kHz BP');
    assert.equal(getMicFilterStages(48000).length, 7);
    assert.equal(chooseShortFftSize(48000), 2048);
    assert.equal(chooseShortFftSize(44100), 2048);
    assert.equal(chooseShortFftSize(24000), 1024);
    assert.equal(chooseShortFftSize(16000), 1024);
  });

  it('computes matched-dBFS 2048-pt Hann real FFT peaking accurately on F7 (2794 Hz) and C8 (4186 Hz)', () => {
    const N = 16384;
    const buf = new Float32Array(N);
    const f1 = 2793.83;
    const f2 = 4186.01;
    // Place tone only in trailing 40 ms to verify fast attack sensitivity
    const start = N - Math.round(0.040 * SR);
    for (let i = start; i < N; i++) {
      const t = i / SR;
      buf[i] = 0.5 * Math.sin(2 * Math.PI * f1 * t) + 0.25 * Math.sin(2 * Math.PI * f2 * t);
    }

    const res = computeShortFftDb(buf, SR);
    assert.ok(res);
    assert.equal(res.fftSize, 2048);
    const sBinHz = SR / res.fftSize;

    const k1 = Math.round(f1 / sBinHz);
    const k2 = Math.round(f2 / sBinHz);
    let pk1 = -160;
    let pk2 = -160;
    for (let k = k1 - 2; k <= k1 + 2; k++) if (res.freqDb[k] > pk1) pk1 = res.freqDb[k];
    for (let k = k2 - 2; k <= k2 + 2; k++) if (res.freqDb[k] > pk2) pk2 = res.freqDb[k];

    // Exact Blackman amplitude for 0.5 sine is 20*log10(0.5 * 0.42 / 2) = -19.58 dBFS
    assert.ok(pk1 > -24 && pk1 < -16, `F7 short-FFT peak (${pk1.toFixed(1)} dB) should match Blackman dBFS scale`);
    assert.ok(Math.abs((pk1 - pk2) - 6.02) < 1.0, `F7/C8 relative level should be ~6 dB (got ${(pk1 - pk2).toFixed(2)} dB)`);
    assert.equal(computeShortFftDb(new Float32Array(256), SR), null);
  });
});

describe('ChordDSPFrontend: Railsback Stretch & Tukey Tuning Windows', () => {
  it('models Railsback bass flatness, mid neutrality, treble sharpness, and stiff-string inharmonicity', () => {
    assert.ok(railsbackOffsetSemitones(21) < -0.10, 'A0 offset should be flat');
    assert.equal(railsbackOffsetSemitones(60), 0, 'C4 mid-register offset must be 0');
    assert.ok(railsbackOffsetSemitones(108) > 0.20, 'C8 offset should be sharp');

    const bA0 = nominalInharmonicityB(21);
    const bG2 = nominalInharmonicityB(43);
    const bC8 = nominalInharmonicityB(108);
    assert.ok(bA0 > bG2, 'wound A0 should have higher inharmonicity than G2');
    assert.ok(bC8 > bG2, 'short high-treble wire should have higher inharmonicity than G2');

    // Inharmonic partial H5 must sit sharper than pure 5 * f0
    const f1 = inharmonicPartialFreqHz(24, 1, 440);
    const f5 = inharmonicPartialFreqHz(24, 5, 440);
    assert.ok(f5 > 5 * f1);
  });

  it('captures +45c Railsback-stretched Steinway A7/C8 at full weight while rejecting mid quarter-tones', () => {
    // Steinway F7 (+24c), A7 (+46c), C8 (+45c)
    const fF7 = 440 * Math.pow(2, (101 + 0.24 - 69) / 12);
    const fA7 = 440 * Math.pow(2, (105 + 0.46 - 69) / 12);
    const fC8 = 440 * Math.pow(2, (108 + 0.45 - 69) / 12);
    const freqDb = makeSpectrumWithPeaks([
      { hz: fF7, db: -24 },
      { hz: fA7, db: -24 },
      { hz: fC8, db: -26 },
    ]);

    const res = computeSpectralPeaks(freqDb, SR, FFT_SIZE, 440);
    assert.equal(res.isNoise, false);
    assert.ok(res.noteAmp[101] > 0.85, `F7 (+24c) should survive at high amplitude (got ${res.noteAmp[101]})`);
    assert.ok(res.noteAmp[105] > 0.85, `A7 (+46c) should survive via Railsback+Tukey (got ${res.noteAmp[105]})`);
    assert.ok(res.noteAmp[108] > 0.65, `C8 (+45c) should survive via Railsback+Tukey (got ${res.noteAmp[108]})`);

    // Mid-register quarter-tone (+50c above C4) must still be completely rejected
    const quarterToneHz = 440 * Math.pow(2, (60.5 - 69) / 12);
    const midDb = makeSpectrumWithPeaks([
      { hz: 261.63, db: -24 },
      { hz: quarterToneHz, db: -24 },
    ]);
    const midRes = computeSpectralPeaks(midDb, SR, FFT_SIZE, 440);
    assert.ok(midRes.noteAmp[60] > 0.90);
    assert.equal(midRes.noteAmp[61], 0, 'mid-register +50c tone must not leak into C#4');
  });
});

describe('ChordDSPFrontend: Sub-Bass Harmonic-Comb Inference & Anti-Ghost Guards', () => {
  it('recovers missing-fundamental A0 (21) and phone-HPF C1 (24, missing H1 & H2) via stiff-string comb', () => {
    // A0 (21) with missing f0 (27.5 Hz rolled off by HPF), present H2..H7
    const a0Peaks = [];
    for (const [n, db] of [[2, -32], [3, -24], [4, -27], [5, -34], [6, -31], [7, -36]]) {
      a0Peaks.push({ hz: inharmonicPartialFreqHz(21, n, 440), db });
    }
    const resA0 = computeSpectralPeaks(makeSpectrumWithPeaks(a0Peaks), SR, FFT_SIZE, 440);
    assert.equal(resA0.isNoise, false);
    assert.equal(resA0.combFlags[21], 1, 'A0 should be recovered via sub-bass comb');
    assert.ok(resA0.noteAmp[21] > 0.40, `recovered A0 amplitude should be strong (got ${resA0.noteAmp[21]})`);

    // Phone-HPF C1 (24): both H1 (32.7 Hz) and H2 (65.4 Hz) missing, H3..H7 intact
    const c1PhonePeaks = [];
    for (const [n, db] of [[3, -26], [4, -30], [5, -27], [6, -24], [7, -34]]) {
      c1PhonePeaks.push({ hz: inharmonicPartialFreqHz(24, n, 440), db });
    }
    const resC1 = computeSpectralPeaks(makeSpectrumWithPeaks(c1PhonePeaks), SR, FFT_SIZE, 440);
    assert.equal(resC1.isNoise, false);
    assert.equal(resC1.combFlags[24], 1, 'phone-HPF C1 should be recovered via H3..H7 5-partial fallback');
    assert.ok(resC1.noteAmp[24] > 0.40);
  });

  it('rejects octave-below ghosts (C2 alone -> no C1) and fifth Tartini ghosts (A1+E2 -> no A0)', () => {
    // Pure C2 (36) harmonics -> even partials of C1 only (cntOdd = 0 for C1!)
    const c2Peaks = [];
    for (const [n, db] of [[1, -28], [2, -24], [3, -26], [4, -28], [5, -32], [6, -34]]) {
      c2Peaks.push({ hz: inharmonicPartialFreqHz(36, n, 440), db });
    }
    const resC2 = computeSpectralPeaks(makeSpectrumWithPeaks(c2Peaks), SR, FFT_SIZE, 440);
    assert.equal(resC2.combFlags[24], 0, 'C2 alone must never synthesize phantom C1 an octave below');

    // A1 (33) + E2 (40) played together -> populates A0 H2, H3, H4, H6, H8, H9 WITHOUT H5 (C#3) or H7 (G3)
    const a1e2Peaks = [
      { hz: inharmonicPartialFreqHz(33, 1, 440), db: -28 }, // A1 = A0 H2
      { hz: inharmonicPartialFreqHz(40, 1, 440), db: -26 }, // E2 = A0 H3
      { hz: inharmonicPartialFreqHz(33, 2, 440), db: -24 }, // A2 = A0 H4
      { hz: inharmonicPartialFreqHz(40, 2, 440), db: -26 }, // E3 = A0 H6
      { hz: inharmonicPartialFreqHz(33, 4, 440), db: -28 }, // A3 = A0 H8
      { hz: inharmonicPartialFreqHz(40, 3, 440), db: -30 }, // B3 = A0 H9
    ];
    const resA1E2 = computeSpectralPeaks(makeSpectrumWithPeaks(a1e2Peaks), SR, FFT_SIZE, 440);
    assert.equal(resA1E2.combFlags[21], 0, 'A1+E2 fifth must never synthesize phantom A0 without H5/H7');
  });

  it('rejects 12-TET sharp C-major chord (C3+G3+C4+E4+G4) from falsely inflating weak C2 via comb', () => {
    // Weak C2 + loud 12-TET C3/G3/C4/E4/G4 (E4 is +14..+23c sharp of C2 H5, no C2 H7)
    const peaks = [
      { hz: 65.41, db: -52 },  // weak C2
      { hz: 130.81, db: -26 }, // C3
      { hz: 196.00, db: -30 }, // G3
      { hz: 261.63, db: -22 }, // C4
      { hz: 329.63, db: -25 }, // 12-TET E4 (+14..+23c sharp of C2 H5)
      { hz: 392.00, db: -23 }, // G4
    ];
    const res = computeSpectralPeaks(makeSpectrumWithPeaks(peaks), SR, FFT_SIZE, 440);
    assert.equal(res.combFlags[36], 0, 'loud mid C-major chord must not falsely comb-inflate weak C2');
  });

  it('guards -Infinity/+Infinity/NaN FFT neighbors in Pass A without producing NaN in noteAmp or breaking comb search', () => {
    // Build C4 (60), E4 (64), G4 (67) plus A0 (21) comb partials, then inject Web Audio -Infinity neighbors
    const peaks = [
      { hz: 440 * Math.pow(2, (60 - 69) / 12), db: -24 },
      { hz: 440 * Math.pow(2, (64 - 69) / 12), db: -26 },
      { hz: 440 * Math.pow(2, (67 - 69) / 12), db: -25 },
    ];
    for (const [n, db] of [[2, -32], [3, -24], [4, -27], [5, -34], [6, -31], [7, -36]]) {
      peaks.push({ hz: inharmonicPartialFreqHz(21, n, 440), db });
    }
    const freqDb = makeSpectrumWithPeaks(peaks);

    // Set both neighbors of C4 peak bin to -Infinity, one neighbor of E4 to -Infinity,
    // one neighbor of A0 H3 to -Infinity, plus stray +Infinity and NaN bins elsewhere.
    const c4Bin = Math.round((440 * Math.pow(2, (60 - 69) / 12)) / BIN_HZ);
    const e4Bin = Math.round((440 * Math.pow(2, (64 - 69) / 12)) / BIN_HZ);
    const a0H3Bin = Math.round(inharmonicPartialFreqHz(21, 3, 440) / BIN_HZ);
    freqDb[c4Bin - 1] = -Infinity;
    freqDb[c4Bin + 1] = -Infinity;
    freqDb[e4Bin - 1] = -Infinity;
    freqDb[a0H3Bin + 1] = -Infinity;
    freqDb[300] = Infinity;
    freqDb[350] = Number.NaN;

    const res = computeSpectralPeaks(freqDb, SR, FFT_SIZE, 440, null, { timeBuf: new Float32Array(FFT_SIZE) });
    assert.equal(res.isNoise, false);

    // Zero NaN / Infinity anywhere in noteAmp or noteFreqHz
    for (let m = 0; m <= MAX_MIDI; m++) {
      assert.ok(Number.isFinite(res.noteAmp[m]), `noteAmp[${m}] must be finite (got ${res.noteAmp[m]})`);
      assert.ok(Number.isFinite(res.noteFreqHz[m]), `noteFreqHz[${m}] must be finite (got ${res.noteFreqHz[m]})`);
    }

    // Peaks adjacent to -Infinity neighbors must survive cleanly instead of collapsing to NaN/0
    assert.ok(res.noteAmp[60] > 0.75, `C4 with -Infinity neighbors should survive (got ${res.noteAmp[60]})`);
    assert.ok(res.noteAmp[64] > 0.65, `E4 with -Infinity neighbor should survive (got ${res.noteAmp[64]})`);
    assert.ok(res.noteAmp[67] > 0.70, `G4 should survive (got ${res.noteAmp[67]})`);
    assert.equal(res.combFlags[21], 1, 'A0 comb must still succeed when rawPeaks sees -Infinity neighbors');
    assert.ok(res.noteAmp[21] > 0.35, `A0 comb amp should be finite and strong (got ${res.noteAmp[21]})`);
  });
});
