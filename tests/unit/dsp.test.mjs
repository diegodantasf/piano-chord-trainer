import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ChordTheory = require('../../src/theory.js');
globalThis.ChordTheory = ChordTheory;
const ChordDSP = require('../../src/dsp.js');

const {
  PIANO_PROFILES,
  MIC_FILTER_SPEC,
  TIMING_DEFAULTS,
  getMicFilterStages,
  chooseFftSize,
  computeWindowRms,
  computeSpectralPeaks,
  attenuateHarmonics,
  foldChromaAndBass,
  extractChroma,
  detectChordFromChroma,
  chordMatchesTarget,
  createOnsetTracker,
  resetOnsetTracker,
  updateOnsetTracker,
  checkBlockSynchrony,
  parseChordToken,
} = ChordDSP;

// Helper: build a synthetic dB spectrum with Blackman-like narrow lobes around target frequencies
function makeSyntheticSpectrum(tones, { sampleRate = 48000, fftSize = 16384, floorDb = -105 } = {}) {
  const bins = fftSize >> 1;
  const freqDb = new Float32Array(bins).fill(floorDb);
  const binHz = sampleRate / fftSize;

  for (const { freqHz, peakDb } of tones) {
    const exactBin = freqHz / binHz;
    const center = Math.round(exactBin);
    // Approximate main-lobe shape around exactBin so parabolic interpolation recovers exactBin accurately
    for (let k = Math.max(1, center - 3); k <= Math.min(bins - 2, center + 3); k++) {
      const d = k - exactBin;
      const db = peakDb - 5.2 * d * d;
      if (db > freqDb[k]) freqDb[k] = db;
    }
  }
  return freqDb;
}

function midiToHz(midi, a4Hz = 440) {
  return a4Hz * Math.pow(2, (midi - 69) / 12);
}

function makeChromaResult(activePcs, { lowestBassPc = -1, lowestBassMidi = -1, isNoise = false } = {}) {
  const chroma = new Float32Array(12);
  let maxV = 0;
  for (const [pc, val] of Object.entries(activePcs)) {
    chroma[Number(pc)] = val;
    if (val > maxV) maxV = val;
  }
  const chromaNorm = new Float32Array(12);
  const chromaL2 = new Float32Array(12);
  if (maxV > 0) {
    let l2 = 0;
    for (let pc = 0; pc < 12; pc++) {
      chromaNorm[pc] = chroma[pc] / maxV;
      l2 += chroma[pc] * chroma[pc];
    }
    l2 = Math.sqrt(l2);
    for (let pc = 0; pc < 12; pc++) chromaL2[pc] = chroma[pc] / l2;
  }
  return {
    chroma: chromaNorm,
    chromaL2,
    rawPcEnergy: new Float32Array(12),
    lowestBassPc,
    lowestBassMidi,
    activeMidis: new Set(),
    maxDb: -30,
    isNoise,
  };
}

describe('ChordDSP: PIANO_PROFILES, MIC_FILTER_SPEC & helpers', () => {
  it('defines default and clp845 piano profiles with expected acoustic tuning differences', () => {
    assert.ok(PIANO_PROFILES.default);
    assert.ok(PIANO_PROFILES.clp845);
    assert.equal(PIANO_PROFILES.default.id, 'default');
    assert.equal(PIANO_PROFILES.clp845.id, 'clp845');

    // CLP-845 should suppress H2/H3/H4/H5/H6/H7 more aggressively and support deeper bass
    assert.ok(PIANO_PROFILES.clp845.h3SubUpper > PIANO_PROFILES.default.h3SubUpper);
    assert.ok(PIANO_PROFILES.clp845.h2Sub > PIANO_PROFILES.default.h2Sub);
    assert.ok(PIANO_PROFILES.clp845.h4Sub > PIANO_PROFILES.default.h4Sub);
    assert.ok(PIANO_PROFILES.clp845.overtoneParsimonyBoost > 0);
    assert.ok(PIANO_PROFILES.clp845.lowBassThreshRatio < PIANO_PROFILES.default.lowBassThreshRatio);
  });

  it('exposes consistent 6th-order HPF / 8th-order LPF Butterworth MIC_FILTER_SPEC and Nyquist-clamped getMicFilterStages', () => {
    assert.equal(MIC_FILTER_SPEC.highpassHz, 48);
    assert.equal(MIC_FILTER_SPEC.lowpassHz, 4500);
    assert.equal(MIC_FILTER_SPEC.highpassOrder, 6);
    assert.equal(MIC_FILTER_SPEC.lowpassOrder, 8);
    assert.equal(MIC_FILTER_SPEC.lowpassNyquistRatio, 0.45);
    assert.equal(MIC_FILTER_SPEC.highpassQDb.length, 3);
    assert.equal(MIC_FILTER_SPEC.highpassQLin.length, 3);
    assert.equal(MIC_FILTER_SPEC.lowpassQDb.length, 4);
    assert.equal(MIC_FILTER_SPEC.lowpassQLin.length, 4);

    // Check Q_dB = 20 * log10(Q_lin) for all HPF & LPF biquad pairs
    for (let i = 0; i < 3; i++) {
      const computedDb = 20 * Math.log10(MIC_FILTER_SPEC.highpassQLin[i]);
      assert.ok(Math.abs(computedDb - MIC_FILTER_SPEC.highpassQDb[i]) < 1e-4);
    }
    for (let i = 0; i < 4; i++) {
      const computedDb = 20 * Math.log10(MIC_FILTER_SPEC.lowpassQLin[i]);
      assert.ok(Math.abs(computedDb - MIC_FILTER_SPEC.lowpassQDb[i]) < 1e-4);
    }

    // 48 kHz & 16 kHz (0.45 * 16000 = 7200 > 4500 -> stays at 4500 Hz)
    for (const sr of [48000, 16000]) {
      const stages = getMicFilterStages(sr);
      assert.equal(stages.length, 7);
      assert.deepEqual(stages.map(s => s.type), [
        'highpass', 'highpass', 'highpass',
        'lowpass', 'lowpass', 'lowpass', 'lowpass',
      ]);
      for (let i = 0; i < 3; i++) assert.equal(stages[i].frequencyHz, 48);
      for (let i = 3; i < 7; i++) assert.equal(stages[i].frequencyHz, 4500);
    }

    // 8 kHz & sub-10 kHz sample rates clamp lowpass safely below Nyquist (sr * 0.45)
    const stages8k = getMicFilterStages(8000);
    assert.equal(stages8k.length, 7);
    assert.equal(stages8k[3].frequencyHz, 3600);
    assert.equal(stages8k[6].frequencyHz, 3600);

    const stages6k = getMicFilterStages(6000);
    assert.equal(stages6k[3].frequencyHz, 2700);
    assert.equal(stages6k[6].frequencyHz, 2700);

    const stages4k = getMicFilterStages(4000);
    assert.equal(stages4k[3].frequencyHz, 1800);

    // Default / falsy sampleRate falls back to 48000
    assert.deepEqual(getMicFilterStages(), getMicFilterStages(48000));
    assert.deepEqual(getMicFilterStages(0), getMicFilterStages(48000));
  });

  it('selects FFT size 8192 for <=24 kHz and 16384 for higher or missing sample rates', () => {
    assert.equal(chooseFftSize(8000), 8192);
    assert.equal(chooseFftSize(16000), 8192);
    assert.equal(chooseFftSize(22050), 8192);
    assert.equal(chooseFftSize(24000), 8192);
    assert.equal(chooseFftSize(44100), 16384);
    assert.equal(chooseFftSize(48000), 16384);
    assert.equal(chooseFftSize(96000), 16384);
    assert.equal(chooseFftSize(0), 16384);
    assert.equal(chooseFftSize(undefined), 16384);
  });

  it('computes trailing 45 ms window RMS accurately', () => {
    const sr = 48000;
    const silent = new Float32Array(4096);
    assert.equal(computeWindowRms(silent, sr), 0);

    const constant = new Float32Array(4096).fill(0.25);
    assert.ok(Math.abs(computeWindowRms(constant, sr) - 0.25) < 1e-6);

    // Full-cycle sine wave in trailing 45ms -> RMS = amp / sqrt(2)
    const sine = new Float32Array(4096);
    for (let i = 0; i < sine.length; i++) {
      sine[i] = 0.5 * Math.sin((2 * Math.PI * 400 * i) / sr);
    }
    assert.ok(Math.abs(computeWindowRms(sine, sr) - 0.5 / Math.SQRT2) < 0.005);

    // Loud transient earlier in buffer followed by >45ms silence (winLen = 2160 at 48kHz)
    const frontBurst = new Float32Array(8192);
    frontBurst.fill(0.9, 0, 4000);
    assert.equal(computeWindowRms(frontBurst, sr), 0);

    // Short buffer (< 512 samples) uses available samples without error
    const tiny = new Float32Array(64).fill(0.4);
    assert.ok(Math.abs(computeWindowRms(tiny, sr) - 0.4) < 1e-6);
  });
});

describe('ChordDSP: Stage 2 computeSpectralPeaks', () => {
  it('rejects flat white noise via global crest gate', () => {
    const freqDb = new Float32Array(8192);
    // Mild deterministic ripples (+/- 4 dB) around -55 dB -> crest ~ 4 dB << 17.5 dB
    for (let k = 0; k < freqDb.length; k++) {
      freqDb[k] = -55 + 4 * Math.sin(k * 0.73);
    }
    const res = computeSpectralPeaks(freqDb, 48000, 16384, 440, 'default');
    assert.equal(res.isNoise, true);
    assert.ok(res.crestDb < 17.5);
    assert.equal(res.noteAmp.reduce((a, b) => a + b, 0), 0);
  });

  it('rejects 1/f pink/HVAC sloped noise via local crest gate even when global crest >= 17.5 dB', () => {
    const freqDb = new Float32Array(8192);
    const binHz = 48000 / 16384;
    // Smooth 1/f slope: high around 60-150 Hz (-40 dB), rolling off steeply to -90 dB at 2.6 kHz
    // Global crest is ~35 dB, but locally around the low-frequency plateau there is no sharp tonal peak
    for (let k = 1; k < freqDb.length; k++) {
      const f = k * binHz;
      freqDb[k] = -40 - 30 * Math.log10(Math.max(1, f / 70));
    }
    const res = computeSpectralPeaks(freqDb, 48000, 16384, 440, 'default');
    assert.ok(res.crestDb >= 17.5, `expected high global crest, got ${res.crestDb}`);
    assert.ok(res.localCrestDb < 15.0, `expected low local crest, got ${res.localCrestDb}`);
    assert.equal(res.isNoise, true);
  });

  it('rejects ultra-quiet tonal signals below -88 dB maxDb floor', () => {
    const freqDb = makeSyntheticSpectrum([
      { freqHz: midiToHz(60), peakDb: -90 },
      { freqHz: midiToHz(64), peakDb: -91 },
      { freqHz: midiToHz(67), peakDb: -90 },
    ], { floorDb: -120 });
    const res = computeSpectralPeaks(freqDb, 48000, 16384, 440, 'default');
    assert.equal(res.isNoise, true);
  });

  it('accepts tonal chords and recovers accurate MIDI pitches via parabolic interpolation', () => {
    // C major triad (C4=60, E4=64, G4=67), none landing exactly on an integer FFT bin
    const freqDb = makeSyntheticSpectrum([
      { freqHz: midiToHz(60), peakDb: -24 },
      { freqHz: midiToHz(64), peakDb: -26 },
      { freqHz: midiToHz(67), peakDb: -25 },
    ]);
    const res = computeSpectralPeaks(freqDb, 48000, 16384, 440, 'default');
    assert.equal(res.isNoise, false);
    assert.ok(res.crestDb >= 20);
    assert.ok(res.localCrestDb >= 15);
    assert.ok(res.noteAmp[60] > 0.95, `C4 amp=${res.noteAmp[60]}`);
    assert.ok(res.noteAmp[64] > 0.70, `E4 amp=${res.noteAmp[64]}`);
    assert.ok(res.noteAmp[67] > 0.80, `G4 amp=${res.noteAmp[67]}`);
    assert.equal(res.noteAmp[61], 0);
    assert.equal(res.noteAmp[66], 0);

    // Quarter-tone (0.5 semitone > maxDevSemitones=0.42) is rejected as out-of-tune
    const quarterToneDb = makeSyntheticSpectrum([
      { freqHz: midiToHz(69.5), peakDb: -24 },
    ]);
    const qtRes = computeSpectralPeaks(quarterToneDb, 48000, 16384, 440, 'default');
    assert.equal(qtRes.isNoise, false);
    assert.equal(qtRes.noteAmp[69], 0);
    assert.equal(qtRes.noteAmp[70], 0);

    // Custom A4=442 Hz calibration matches a 442 Hz tone to MIDI 69 near unity
    const a442Db = makeSyntheticSpectrum([{ freqHz: 442, peakDb: -24 }]);
    const res442 = computeSpectralPeaks(a442Db, 48000, 16384, 442, 'default');
    assert.ok(res442.noteAmp[69] > 0.99);
  });
});

describe('ChordDSP: Stage 3 attenuateHarmonics', () => {
  it('attenuates H3/H5/H6/H7 overtones and applies stronger H2/H3/H4/H5 cleanup on clp845', () => {
    const raw = new Float32Array(97);
    raw[60] = 0.50; // C4 fundamental
    raw[72] = 0.20; // C5 (H2)
    raw[79] = 0.55; // G5 (H3, >= h3UpperMidi=72)
    raw[84] = 0.30; // C6 (H4)
    raw[88] = 0.30; // E6 (H5)
    raw[91] = 0.40; // G6 (H6)
    raw[94] = 0.30; // Bb6 (H7)

    const defClean = attenuateHarmonics(raw, 'default');
    const clpClean = attenuateHarmonics(raw, 'clp845');

    // Fundamental untouched
    assert.equal(defClean[60], raw[60]);
    assert.equal(clpClean[60], raw[60]);

    // Default does not subtract H2/H4, clp845 does
    assert.equal(defClean[72], raw[72]);
    assert.ok(clpClean[72] < defClean[72]);
    assert.equal(defClean[84], raw[84]);
    assert.ok(clpClean[84] < defClean[84]);

    // Both attenuate H3/H5/H6/H7, clp845 more strongly
    assert.ok(defClean[79] < raw[79]);
    assert.ok(clpClean[79] < defClean[79]);
    assert.ok(defClean[88] < raw[88]);
    assert.ok(clpClean[88] < defClean[88]);
    assert.ok(defClean[91] < raw[91]);
    assert.ok(clpClean[91] < defClean[91]);
    assert.ok(defClean[94] < raw[94]);
    assert.ok(clpClean[94] < defClean[94]);
  });

  it('protects genuine mid-register played 5ths over low bass when H3 of the 5th (m+38) is present', () => {
    // Low bass C3 (48) + strong H2 at C4 (60) + genuine played G4 (67 = 48+19)
    const unplayedFifth = new Float32Array(97);
    unplayedFifth[48] = 0.50;
    unplayedFifth[60] = 0.70;
    unplayedFifth[67] = 0.35; // G4 as pure overtone (no G4 H3 at MIDI 86)

    const playedFifth = new Float32Array(97);
    playedFifth.set(unplayedFifth);
    playedFifth[86] = 0.20; // D6 = H3 of G4 (48+38=86), proves G4 was genuinely struck

    for (const profileId of ['default', 'clp845']) {
      const cleanUnplayed = attenuateHarmonics(unplayedFifth, profileId);
      const cleanPlayed = attenuateHarmonics(playedFifth, profileId);
      assert.ok(
        cleanPlayed[67] > cleanUnplayed[67] + 0.10,
        `${profileId}: genuine mid-register 5th (${cleanPlayed[67]}) should be protected vs unplayed (${cleanUnplayed[67]})`
      );
    }
  });

  it('protects genuine upper-register played 5ths when fifth H3 (m+26) is present', () => {
    // C4 (60) + G5 (79 = 60+19 >= 72); if G4 (67) was played, its H3 sits at D6 (86 = 60+26)
    const unplayedUpper = new Float32Array(97);
    unplayedUpper[60] = 0.70;
    unplayedUpper[79] = 0.40;

    const playedUpper = new Float32Array(97);
    playedUpper.set(unplayedUpper);
    playedUpper[86] = 0.25; // m + 26 = 86 (4.5 * f0 of C4, non-harmonic of C4)

    for (const profileId of ['default', 'clp845']) {
      const cleanUnplayed = attenuateHarmonics(unplayedUpper, profileId);
      const cleanPlayed = attenuateHarmonics(playedUpper, profileId);
      assert.ok(
        cleanPlayed[79] > cleanUnplayed[79] + 0.10,
        `${profileId}: genuine upper 5th (${cleanPlayed[79]}) should be protected vs unplayed (${cleanUnplayed[79]})`
      );
    }
  });

  it('triggers h2Assist for weak low-register fundamentals (<= B3) supported by strong H2', () => {
    // B2 (47) fundamental at 0.02 (< harmGate=0.04, >= 0.015) with strong H2 B3 (59) = 0.60
    const raw = new Float32Array(97);
    raw[47] = 0.02;
    raw[59] = 0.60;
    raw[66] = 0.40; // F#4 = H3 of B2 (47 + 19)

    for (const profileId of ['default', 'clp845']) {
      const clean = attenuateHarmonics(raw, profileId);
      assert.ok(
        clean[66] < raw[66] - 0.15,
        `${profileId}: h2Assist should attenuate F#4 overtone of weak B2 (${raw[66]} -> ${clean[66]})`
      );
    }
  });
});

describe('ChordDSP: Stage 4 foldChromaAndBass', () => {
  it('folds octaves into normalized 12-bin chroma, detects lowest bass, and builds activeMidis', () => {
    const clean = new Float32Array(97);
    clean[47] = 0.45; // B2 (lowest bass -> pc 11)
    clean[55] = 0.80; // G3 (pc 7)
    clean[59] = 0.60; // B3 (pc 11, second octave of B)
    clean[62] = 0.75; // D4 (pc 2)
    clean[67] = 0.50; // G4 (pc 7, second octave of G)
    clean[74] = 0.01; // D5 below minNoteAmp (0.025) -> ignored

    const folded = foldChromaAndBass(clean, -24, 'default');
    assert.equal(folded.isNoise, false);
    assert.equal(folded.lowestBassMidi, 47);
    assert.equal(folded.lowestBassPc, 11);

    // Peak chroma bin is normalized to 1.0 and chromaL2 has unit L2 norm
    assert.equal(Math.max(...folded.chroma), 1.0);
    const l2 = Math.hypot(...folded.chromaL2);
    assert.ok(Math.abs(l2 - 1.0) < 1e-5);

    // G (7), B (11), D (2) are dominant; non-chord bins are 0
    assert.ok(folded.chroma[7] > 0.85);
    assert.ok(folded.chroma[11] > 0.70);
    assert.ok(folded.chroma[2] > 0.65);
    assert.equal(folded.chroma[0], 0);
    assert.equal(folded.chroma[6], 0);

    // activeMidis includes the played notes and excludes weak/absent ones
    assert.ok(folded.activeMidis.has(47));
    assert.ok(folded.activeMidis.has(55));
    assert.ok(folded.activeMidis.has(59));
    assert.ok(folded.activeMidis.has(62));
    assert.ok(folded.activeMidis.has(67));
    assert.ok(!folded.activeMidis.has(74));
  });

  it('supports H2-confirmed weak acoustic low bass fundamentals <= C3', () => {
    const clean = new Float32Array(97);
    clean[36] = 0.04; // Weak acoustic C2 fundamental (above 0.035)
    clean[48] = 0.65; // Strong C3 H2 octave confirmation
    clean[64] = 0.80; // E4
    clean[67] = 0.75; // G4

    const folded = foldChromaAndBass(clean, -28, 'default');
    assert.equal(folded.lowestBassMidi, 36);
    assert.equal(folded.lowestBassPc, 0);
  });

  it('does not treat octave-5 C5(-30dB)-E5(-20dB)-G5(-20dB) or Bb4-D5-G5 as pure-high hammer thump', () => {
    // C5 (72) at -30 dB, E5 (76) at -20 dB, G5 (79) at -20 dB -> E5 sits in MIDI 73-78
    const c5Spectrum = makeSyntheticSpectrum([
      { freqHz: midiToHz(72), peakDb: -30 },
      { freqHz: midiToHz(76), peakDb: -20 },
      { freqHz: midiToHz(79), peakDb: -20 },
    ]);
    // Bb4 (70) at -30 dB, D5 (74) at -20 dB, G5 (79) at -20 dB -> D5 sits in MIDI 73-78
    const gmSpectrum = makeSyntheticSpectrum([
      { freqHz: midiToHz(70), peakDb: -30 },
      { freqHz: midiToHz(74), peakDb: -20 },
      { freqHz: midiToHz(79), peakDb: -20 },
    ]);

    for (const profileId of ['default', 'clp845']) {
      const cChroma = extractChroma(c5Spectrum, 48000, 16384, 440, profileId);
      assert.equal(cChroma.isNoise, false);
      assert.ok(
        cChroma.chroma[0] >= 0.35,
        `${profileId}: C5 (-30dB) must not be suppressed as hammer thump (got chroma[C]=${cChroma.chroma[0]})`
      );
      const cDet = detectChordFromChroma(cChroma, profileId);
      assert.equal(cDet.best.chord.key, '0:', `${profileId}: C5-E5-G5 must detect C major, not Em`);
      assert.ok(cDet.confidence >= 0.65, `${profileId}: expected strong C major confidence, got ${cDet.confidence}`);

      const gmChroma = extractChroma(gmSpectrum, 48000, 16384, 440, profileId);
      assert.equal(gmChroma.isNoise, false);
      assert.ok(
        gmChroma.chroma[10] >= 0.35,
        `${profileId}: Bb4 (-30dB) must not be suppressed as hammer thump (got chroma[Bb]=${gmChroma.chroma[10]})`
      );
      const gmDet = detectChordFromChroma(gmChroma, profileId);
      assert.equal(gmDet.best.chord.key, '7:m', `${profileId}: Bb4-D5-G5 must detect Gm, not G5`);
    }
  });
});

describe('ChordDSP: Stage 5 detectChordFromChroma & chordMatchesTarget', () => {
  it('handles noise, silence, and single notes cleanly', () => {
    const noiseRes = detectChordFromChroma(makeChromaResult({ 0: 1, 4: 1, 7: 1 }, { isNoise: true }));
    assert.equal(noiseRes.best, null);
    assert.equal(noiseRes.isNoise, true);
    assert.equal(noiseRes.confidence, 0);

    const nullRes = detectChordFromChroma(null);
    assert.equal(nullRes.best, null);
    assert.equal(nullRes.isNoise, true);

    const singleRes = detectChordFromChroma(makeChromaResult({ 9: 1.0 }, { lowestBassPc: 9 }));
    assert.equal(singleRes.best, null);
    assert.equal(singleRes.isSingleNote, true);
    assert.equal(singleRes.isNoise, false);

    const emptyRes = detectChordFromChroma(makeChromaResult({}));
    assert.equal(emptyRes.best, null);
    assert.equal(emptyRes.isSingleNote, false);
  });

  it('scores triads, 7ths, bass-disambiguated chords (C6 vs Am7), and power-chord penalty accurately', () => {
    // C major
    const cDet = detectChordFromChroma(makeChromaResult({ 0: 1.0, 4: 0.9, 7: 0.92 }, { lowestBassPc: 0 }));
    assert.equal(cDet.best.chord.key, '0:');
    assert.ok(cDet.confidence > 0.8);

    // Bass disambiguation: identical pitch classes [0, 4, 7, 9] -> C6 with bass C, Am7 with bass A
    const c6Det = detectChordFromChroma(makeChromaResult({ 0: 0.95, 4: 0.9, 7: 0.9, 9: 0.9 }, { lowestBassPc: 0 }));
    const am7Det = detectChordFromChroma(makeChromaResult({ 0: 0.95, 4: 0.9, 7: 0.9, 9: 0.9 }, { lowestBassPc: 9 }));
    assert.equal(c6Det.best.chord.key, '0:6');
    assert.equal(am7Det.best.chord.key, '9:m7');

    // Power chord (root + 5th only) wins as C5 when 3rd is absent
    const c5Det = detectChordFromChroma(makeChromaResult({ 0: 1.0, 7: 0.95 }, { lowestBassPc: 0 }));
    assert.equal(c5Det.best.chord.key, '0:5');

    // When a clear 3rd is present (even modest 0.45), power-chord penalty keeps C major ahead of C5
    const cWith3rd = detectChordFromChroma(makeChromaResult({ 0: 1.0, 4: 0.45, 7: 0.95 }, { lowestBassPc: 0 }));
    assert.equal(cWith3rd.best.chord.key, '0:');
  });

  it('matches exact vs relaxed strictness, symmetric aug/dim7, and slash bass enforcement', () => {
    const cTarget = parseChordToken('C');
    const amTarget = parseChordToken('Am');
    const cAugTarget = parseChordToken('Caug');
    const cDim7Target = parseChordToken('Cdim7');
    const gOverBTarget = parseChordToken('G/B');

    const cMaj7Det = detectChordFromChroma(makeChromaResult({ 0: 1, 4: 0.9, 7: 0.9, 11: 0.85 }, { lowestBassPc: 0 }));
    const am7Det = detectChordFromChroma(makeChromaResult({ 9: 1, 0: 0.9, 4: 0.9, 7: 0.85 }, { lowestBassPc: 9 }));
    const eAugDet = detectChordFromChroma(makeChromaResult({ 4: 1, 8: 0.92, 0: 0.92 }, { lowestBassPc: 4 }));
    const fsDim7Det = detectChordFromChroma(makeChromaResult({ 6: 1, 9: 0.92, 0: 0.92, 3: 0.92 }, { lowestBassPc: 6 }));
    const gDet = detectChordFromChroma(makeChromaResult({ 7: 1, 11: 0.9, 2: 0.9 }, { lowestBassPc: 7 }));

    // Low confidence rejected
    assert.deepEqual(
      chordMatchesTarget({ best: cMaj7Det.best, confidence: TIMING_DEFAULTS.SUSTAIN_MIN_CONFIDENCE - 0.05 }, cTarget, 0, 'exact', true),
      { match: false, reason: 'low_conf' }
    );

    // Exact vs Relaxed
    assert.deepEqual(chordMatchesTarget(cMaj7Det, cTarget, 0, 'exact', true), { match: false, reason: 'wrong_chord' });
    assert.deepEqual(chordMatchesTarget(cMaj7Det, cTarget, 0, 'relaxed', true), { match: true, reason: 'ok' });
    assert.deepEqual(chordMatchesTarget(am7Det, amTarget, 9, 'exact', true), { match: false, reason: 'wrong_chord' });
    assert.deepEqual(chordMatchesTarget(am7Det, amTarget, 9, 'relaxed', true), { match: true, reason: 'ok' });
    // Relaxed must NOT accept minor for major target
    assert.deepEqual(chordMatchesTarget(am7Det, cTarget, 9, 'relaxed', true), { match: false, reason: 'wrong_chord' });

    // Symmetric chords (aug and dim7) match across enharmonic inversions
    assert.equal(eAugDet.best.chord.key, '4:aug');
    assert.deepEqual(chordMatchesTarget(eAugDet, cAugTarget, 4, 'exact', true), { match: true, reason: 'ok' });
    assert.equal(fsDim7Det.best.chord.key, '6:dim7');
    assert.deepEqual(chordMatchesTarget(fsDim7Det, cDim7Target, 6, 'exact', true), { match: true, reason: 'ok' });

    // Slash bass enforcement ON vs OFF
    assert.deepEqual(chordMatchesTarget(gDet, gOverBTarget, 11, 'exact', true), { match: true, reason: 'ok' });
    assert.deepEqual(chordMatchesTarget(gDet, gOverBTarget, 7, 'exact', true), { match: false, reason: 'wrong_bass' });
    assert.deepEqual(chordMatchesTarget(gDet, gOverBTarget, -1, 'exact', true), { match: true, reason: 'ok' });
    assert.deepEqual(chordMatchesTarget(gDet, gOverBTarget, 7, 'exact', false), { match: true, reason: 'ok' });
  });

  it('extractChroma composes Stages 2 -> 3 -> 4 end-to-end on synthetic spectra', () => {
    const freqDb = makeSyntheticSpectrum([
      { freqHz: midiToHz(48), peakDb: -22 }, // C3 bass
      { freqHz: midiToHz(60), peakDb: -20 }, // C4
      { freqHz: midiToHz(64), peakDb: -22 }, // E4
      { freqHz: midiToHz(67), peakDb: -21 }, // G4
      { freqHz: midiToHz(86), peakDb: -28 }, // D6 = G4 H3 (confirms G4 is played, not C3 overtone)
    ]);
    const res = extractChroma(freqDb, 48000, 16384, 440, 'default');
    assert.equal(res.isNoise, false);
    assert.equal(res.lowestBassPc, 0);
    const det = detectChordFromChroma(res, 'default');
    assert.equal(det.best.chord.key, '0:');
    assert.ok(det.confidence > 0.8, `expected confidence > 0.8, got ${det.confidence}`);
  });
});

describe('ChordDSP: Stage 6 Onset Tracker & Block Synchrony', () => {
  const GATE = 0.014;
  const DT = 20;

  function makeEnergy(pcs, level = 0.05) {
    const raw = new Float32Array(12);
    const chroma = new Float32Array(12);
    for (const pc of pcs) {
      raw[pc] = level;
      chroma[pc] = 1.0;
    }
    return { raw, chroma };
  }

  it('accepts simultaneous block chords within BLOCK_WINDOW_MS and rejects missing onsets', () => {
    const tr = createOnsetTracker();
    assert.deepEqual(checkBlockSynchrony(tr, [0, 4, 7]), {
      isBlock: false,
      spreadMs: Infinity,
      missingOnset: true,
    });

    // C arrives at t=100, E at t=120, G at t=160 -> spread = 60ms <= 165ms
    let e = makeEnergy([0]);
    updateOnsetTracker(tr, e.raw, e.chroma, 0.08, GATE, 100, DT);
    e = makeEnergy([0, 4]);
    updateOnsetTracker(tr, e.raw, e.chroma, 0.08, GATE, 120, DT);
    e = makeEnergy([0, 4, 7]);
    updateOnsetTracker(tr, e.raw, e.chroma, 0.08, GATE, 160, DT);

    const sync = checkBlockSynchrony(tr, [0, 4, 7], 165);
    assert.deepEqual(sync, { isBlock: true, spreadMs: 60, missingOnset: false });

    resetOnsetTracker(tr);
    assert.equal(tr.lastAttackMs[0], -1);
    assert.equal(tr.active[0], 0);
  });

  it('rejects rolled arpeggios whose note onsets exceed BLOCK_WINDOW_MS', () => {
    const tr = createOnsetTracker();
    // Staggered by 120ms each: C@100, E@220, G@340 -> spread = 240ms > 165ms
    let e = makeEnergy([0]);
    updateOnsetTracker(tr, e.raw, e.chroma, 0.08, GATE, 100, DT);
    e = makeEnergy([0, 4]);
    updateOnsetTracker(tr, e.raw, e.chroma, 0.08, GATE, 220, DT);
    e = makeEnergy([0, 4, 7]);
    updateOnsetTracker(tr, e.raw, e.chroma, 0.08, GATE, 340, DT);

    const sync = checkBlockSynchrony(tr, [0, 4, 7], 165);
    assert.deepEqual(sync, { isBlock: false, spreadMs: 240, missingOnset: false });
  });

  it('allows legato shared-tone chord transitions but rejects rolling an extension onto a subset chord', () => {
    const tr = createOnsetTracker();
    // Play block C major at t=100
    const cE = makeEnergy([0, 4, 7]);
    updateOnsetTracker(tr, cE.raw, cE.chroma, 0.08, GATE, 100, DT);
    assert.equal(checkBlockSynchrony(tr, [0, 4, 7], 165).isBlock, true);

    // At t=500, transition legato to Am ([9, 0, 4]): C & E remain ringing from t=100, A arrives at t=500
    const amE = makeEnergy([9, 0, 4]);
    updateOnsetTracker(tr, amE.raw, amE.chroma, 0.08, GATE, 500, DT);

    const prevC = parseChordToken('C');
    // Without prevBlockChord, raw spread is 400ms (> 165)
    assert.equal(checkBlockSynchrony(tr, [9, 0, 4], 165, null).isBlock, false);
    // With prevBlockChord = C, G is outside Am (genuine change) and newPcs=[9] arrived together (spread=0)
    const legatoSync = checkBlockSynchrony(tr, [9, 0, 4], 165, prevC);
    assert.deepEqual(legatoSync, { isBlock: true, spreadMs: 0, missingOnset: false });

    // Contrast: rolling a late B (pc 11) onto held C major to form Cmaj7 ([0,4,7,11]) is NOT a genuine change
    // because all tones of prevC are inside Cmaj7 -> must be rejected!
    const cmaj7E = makeEnergy([0, 4, 7, 11]);
    updateOnsetTracker(tr, cmaj7E.raw, cmaj7E.chroma, 0.08, GATE, 520, DT);
    const rolledExt = checkBlockSynchrony(tr, [0, 4, 7, 11], 165, prevC);
    assert.equal(rolledExt.isBlock, false);
    assert.equal(rolledExt.spreadMs, 420);
  });

  it('releases active flags after >=65 ms of silence so a re-struck chord gets fresh timestamps', () => {
    const tr = createOnsetTracker();
    const cE = makeEnergy([0, 4, 7]);
    updateOnsetTracker(tr, cE.raw, cE.chroma, 0.08, GATE, 100, DT);
    assert.equal(tr.active[0], 1);

    // 80ms of silence (>= 65ms) clears active flags
    for (let t = 120; t <= 200; t += 20) {
      updateOnsetTracker(tr, null, null, 0, GATE, t, 20);
    }
    assert.equal(tr.active[0], 0);

    // New strike at t=300 records fresh onset
    updateOnsetTracker(tr, cE.raw, cE.chroma, 0.08, GATE, 300, DT);
    assert.equal(tr.lastAttackMs[0], 300);
    assert.equal(tr.lastAttackMs[4], 300);
    assert.equal(tr.lastAttackMs[7], 300);
  });

  it('respects 340 ms attack lock and stamps fresh onset on steep post-lock re-attack from trough', () => {
    const tr = createOnsetTracker();
    // Initial onset at t=100
    let e = makeEnergy([0, 4, 7], 0.05);
    updateOnsetTracker(tr, e.raw, e.chroma, 0.08, GATE, 100, DT);
    assert.equal(tr.lastAttackMs[0], 100);

    // Rising ramp inside 340ms lock (t=200) must NOT re-stamp lastAttackMs
    e = makeEnergy([0, 4, 7], 0.10);
    updateOnsetTracker(tr, e.raw, e.chroma, 0.12, GATE, 200, DT);
    assert.equal(tr.lastAttackMs[0], 100);

    // After 340ms lock expires (t >= 440), let energy decay into a trough at 0.02
    e = makeEnergy([0, 4, 7], 0.02);
    updateOnsetTracker(tr, e.raw, e.chroma, 0.04, GATE, 460, DT);
    assert.equal(tr.lastAttackMs[0], 100);

    // Steep re-attack jump to 0.08 (> 1.48x trough) stamps fresh onset at t=480
    e = makeEnergy([0, 4, 7], 0.08);
    updateOnsetTracker(tr, e.raw, e.chroma, 0.10, GATE, 480, DT);
    assert.equal(tr.lastAttackMs[0], 480);
    assert.equal(tr.lastAttackMs[4], 480);
    assert.equal(tr.lastAttackMs[7], 480);
  });
});
