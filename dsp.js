(function (rootScope) {
  'use strict';

  const Theory = (rootScope && rootScope.ChordTheory)
    || (typeof require === 'function' ? require('./theory.js') : null);
  if (!Theory) {
    throw new Error('ChordTheory module must be loaded before dsp.js.');
  }

  const { CATALOG } = Theory;

  const MIN_MIDI = 36; // C2
  const MAX_MIDI = 96; // C7

  // ===========================================================================
  // 1. MIC BANDPASS FILTER SPEC, PIANO PROFILES & TIMING CONSTANTS
  // ===========================================================================
  // W3C Web Audio BiquadFilterNode uses dB for highpass/lowpass Q:
  // Q_dB = 20 * log10(Q_lin). 4th-order Butterworth pairs:
  //   Stage 1: Q_lin = 0.54119610 -> -5.33290 dB
  //   Stage 2: Q_lin = 1.30656296 -> +2.32260 dB
  const MIC_FILTER_SPEC = {
    highpassHz: 52,
    lowpassHz: 3000,
    lowpassNyquistRatio: 0.45,
    butterworthQDb: [-5.33290, 2.32260],
    butterworthQLin: [0.54119610, 1.30656296],
  };

  function getMicFilterStages(sampleRate = 48000) {
    const sr = sampleRate || 48000;
    const hpHz = MIC_FILTER_SPEC.highpassHz;
    const lpHz = Math.min(MIC_FILTER_SPEC.lowpassHz, Math.floor(sr * MIC_FILTER_SPEC.lowpassNyquistRatio));
    const [qDb1, qDb2] = MIC_FILTER_SPEC.butterworthQDb;
    const [qLin1, qLin2] = MIC_FILTER_SPEC.butterworthQLin;
    return [
      { type: 'highpass', frequencyHz: hpHz, qDb: qDb1, qLin: qLin1 },
      { type: 'highpass', frequencyHz: hpHz, qDb: qDb2, qLin: qLin2 },
      { type: 'lowpass',  frequencyHz: lpHz, qDb: qDb1, qLin: qLin1 },
      { type: 'lowpass',  frequencyHz: lpHz, qDb: qDb2, qLin: qLin2 },
    ];
  }

  const TIMING_DEFAULTS = {
    CHORD_CONFIRM_MS: 220,
    CONFIRM_MIN_CONFIDENCE: 0.50,
    SUSTAIN_MIN_CONFIDENCE: 0.42,
    LIVE_GLITCH_GRACE_MS: 80,
    BLOCK_WINDOW_MS: 165,
    MISPLAY_HOLD_MS: 120,
  };

  const PIANO_PROFILES = {
    default: {
      id: 'default',
      label: 'Default Piano',
      shortLabel: 'Default',
      minFreqHz: 60,
      maxFreqHz: 2600,
      dynamicRangeDb: 40,
      maxDevSemitones: 0.42,
      harmGate: 0.04,
      h2Assist: 0.85,
      h2AssistCap: 0.68,
      h2Sub: 0,
      h3SubMid: 0.48,
      h3SubUpper: 0.78,
      h3UpperMidi: 72,
      h4Sub: 0,
      h5Sub: 0.22,
      h6Sub: 0.16,
      h7Sub: 0.12,
      minNoteAmp: 0.025,
      compressExp: 0.72,
      bassWeight: 1.0,
      rolloffStartMidi: 79,
      rolloffSlope: 0.08,
      rolloffFloor: 0.30,
      foldMaxMidi: 88,
      octaveRestWeight: 0.25,
      lowBassThreshRatio: 0.35,
      completenessMinW: 0.62,
      outPenaltyW: 0.34,
      outExcessFloor: 0.12,
      overtoneParsimonyBoost: 0,
    },
    clp845: {
      id: 'clp845',
      label: 'Yamaha CLP-845',
      shortLabel: 'CLP-845',
      minFreqHz: 55,
      maxFreqHz: 2800,
      dynamicRangeDb: 44,
      maxDevSemitones: 0.38,
      harmGate: 0.04,
      h2Assist: 1.25,
      h2AssistCap: 0.78,
      h2Sub: 0.16,
      h3SubMid: 0.56,
      h3SubUpper: 0.94,
      h3UpperMidi: 72,
      h4Sub: 0.18,
      h5Sub: 0.38,
      h6Sub: 0.30,
      h7Sub: 0.28,
      minNoteAmp: 0.020,
      compressExp: 0.56,
      bassWeight: 0.82,
      rolloffStartMidi: 74,
      rolloffSlope: 0.075,
      rolloffFloor: 0.28,
      foldMaxMidi: 91,
      octaveRestWeight: 0.12,
      lowBassThreshRatio: 0.22,
      completenessMinW: 0.52,
      outPenaltyW: 0.36,
      outExcessFloor: 0.14,
      overtoneParsimonyBoost: 0.015,
    },
  };

  function chooseFftSize(sampleRate) {
    return sampleRate && sampleRate <= 24000 ? 8192 : 16384;
  }

  function computeWindowRms(timeBuf, sampleRate) {
    const N = timeBuf.length;
    const winLen = Math.min(N, Math.max(512, Math.round((sampleRate || 48000) * 0.045)));
    const start = Math.max(0, N - winLen);
    let sumSq = 0;
    for (let i = start; i < N; i++) sumSq += timeBuf[i] * timeBuf[i];
    return Math.sqrt(sumSq / Math.max(1, N - start));
  }

  // ===========================================================================
  // 2. STAGE 2: SPECTRAL CREST NOISE GATE & PARABOLIC FFT PEAK PICKING
  // ===========================================================================
  function computeSpectralPeaks(freqDb, sampleRate, fftSize, a4Hz, profileId = 'default') {
    const p = PIANO_PROFILES[profileId] || PIANO_PROFILES.default;
    const binHz = sampleRate / fftSize;
    const minBin = Math.max(2, Math.floor(p.minFreqHz / binHz));
    const maxBin = Math.min(freqDb.length - 2, Math.ceil(p.maxFreqHz / binHz));

    let maxDb = -120;
    let peakK = minBin;
    let sumDb = 0;
    let binCount = 0;
    for (let k = minBin; k <= maxBin; k++) {
      const v = freqDb[k];
      if (Number.isFinite(v) && v > maxDb) {
        maxDb = v;
        peakK = k;
      }
      sumDb += Math.max(-115, Number.isFinite(v) ? v : -115);
      binCount++;
    }

    // Global crest + local spectral prominence gate rejects both white and 1/f pink/HVAC noise
    const meanDb = binCount > 0 ? sumDb / binCount : -115;
    const crestDb = binCount > 0 ? maxDb - meanDb : 0;

    const locLo = Math.max(minBin, peakK - 36);
    const locHi = Math.min(maxBin, peakK + 36);
    let localSum = 0;
    let localCount = 0;
    for (let k = locLo; k <= locHi; k++) {
      if (Math.abs(k - peakK) <= 4) continue;
      const v = freqDb[k];
      localSum += Math.max(-115, Number.isFinite(v) ? v : -115);
      localCount++;
    }
    const localMeanDb = localCount > 0 ? localSum / localCount : meanDb;
    const localCrestDb = binCount > 0 ? maxDb - localMeanDb : 0;

    const isNoise = (maxDb < -88) || (crestDb < 17.5) || (localCrestDb < 15.0);
    const noteAmp = new Float32Array(MAX_MIDI + 1);
    if (isNoise) {
      return { noteAmp, maxDb, meanDb, crestDb, localCrestDb, isNoise: true };
    }

    const floorDb = Math.max(-92, maxDb - p.dynamicRangeDb);
    const devScale = 2 * p.maxDevSemitones;

    for (let k = minBin; k <= maxBin; k++) {
      const beta = freqDb[k];
      if (beta <= floorDb) continue;
      const alpha = freqDb[k - 1];
      const gamma = freqDb[k + 1];
      if (beta > alpha && beta >= gamma) {
        const denom = alpha - 2 * beta + gamma;
        let offset = denom !== 0 ? (0.5 * (alpha - gamma)) / denom : 0;
        if (offset < -0.5) offset = -0.5;
        if (offset > 0.5) offset = 0.5;

        const exactFreq = (k + offset) * binHz;
        const peakDb = beta - 0.25 * (alpha - gamma) * offset;
        const midiFloat = 69 + 12 * Math.log2(exactFreq / a4Hz);
        const midi = Math.round(midiFloat);
        if (midi < MIN_MIDI || midi > MAX_MIDI) continue;

        const dev = Math.abs(midiFloat - midi);
        if (dev > p.maxDevSemitones) continue;

        const tuneW = Math.cos((Math.PI * dev) / devScale);
        const relLinear = Math.pow(10, (peakDb - maxDb) / 20);
        const val = relLinear * tuneW * tuneW;
        if (val > noteAmp[midi]) noteAmp[midi] = val;
      }
    }

    return { noteAmp, maxDb, meanDb, crestDb, localCrestDb, isNoise: false };
  }

  // ===========================================================================
  // 3. STAGE 3: MIDI-LEVEL HARMONIC & VRM SYMPATHETIC RESONANCE DE-EMPHASIS
  // ===========================================================================
  function attenuateHarmonics(noteAmp, profileId = 'default') {
    const p = PIANO_PROFILES[profileId] || PIANO_PROFILES.default;
    const cleanAmp = new Float32Array(noteAmp);
    const assistCap = p.h2AssistCap || 0.72;

    for (let m = MIN_MIDI; m <= 76; m++) {
      const f0 = cleanAmp[m];
      const rawF0 = noteAmp[m];
      const h2 = m + 12 <= MAX_MIDI ? noteAmp[m + 12] : 0;
      const h2Assisted = p.h2Assist > 0 && m <= 59 && rawF0 >= 0.015 && h2 >= 0.35;
      if (f0 < p.harmGate && !h2Assisted) continue;

      const effF0 = Math.max(f0, h2Assisted ? rawF0 : 0);
      const src = (p.h2Assist > 0 && h2 > effF0)
        ? Math.min(Math.max(effF0, h2 * p.h2Assist), Math.max(effF0, assistCap))
        : effF0;

      if (p.h2Sub > 0 && m + 12 <= MAX_MIDI) {
        cleanAmp[m + 12] = Math.max(0, cleanAmp[m + 12] - f0 * p.h2Sub);
      }
      if (m + 19 <= MAX_MIDI) {
        const isUpper = (m + 19) >= p.h3UpperMidi;
        let sub = src * (isUpper ? p.h3SubUpper : p.h3SubMid);
        // Protect genuine mid-register played 5ths over low bass (C2..E3 -> G3..B4)
        // when the 5th shows its own H3 (m+38), which is negligible for an unplayed overtone
        if (!isUpper && p.h2Assist > 0 && m <= 52) {
          const tgt = cleanAmp[m + 19];
          const tgtH3 = m + 38 <= MAX_MIDI ? noteAmp[m + 38] : 0;
          if (tgt > 0.03 && tgtH3 > Math.max(0.035, tgt * 0.28)) {
            sub = Math.min(sub * 0.25, tgt * 0.50);
          }
        } else if (isUpper && p.h2Assist > 0 && m + 26 <= MAX_MIDI) {
          // If a played 5th at m+7 is present, its H2 sits at m+19 and its H3 sits at m+26
          // (4.5*f0 of m — non-harmonic of m, zero when the 5th is not played)
          const tgt = cleanAmp[m + 19];
          const fifthH3 = noteAmp[m + 26];
          if (tgt > 0.08 && fifthH3 > Math.max(0.06, tgt * 0.22)) {
            sub = Math.min(sub * 0.35, tgt * 0.55);
          }
        }
        cleanAmp[m + 19] = Math.max(0, cleanAmp[m + 19] - sub);
      }
      if (p.h4Sub > 0 && m + 24 <= MAX_MIDI) {
        cleanAmp[m + 24] = Math.max(0, cleanAmp[m + 24] - src * p.h4Sub);
      }
      if (m + 28 <= MAX_MIDI) {
        cleanAmp[m + 28] = Math.max(0, cleanAmp[m + 28] - src * p.h5Sub);
      }
      if (m + 31 <= MAX_MIDI) {
        cleanAmp[m + 31] = Math.max(0, cleanAmp[m + 31] - src * p.h6Sub);
      }
      if (m + 34 <= MAX_MIDI) {
        cleanAmp[m + 34] = Math.max(0, cleanAmp[m + 34] - src * p.h7Sub);
      }
    }

    return cleanAmp;
  }

  // ===========================================================================
  // 4. STAGE 4: OCTAVE FOLDING, CHROMA NORMALIZATION & BASS DETECTION
  // ===========================================================================
  function foldChromaAndBass(cleanAmp, maxDb, profileId = 'default') {
    const p = PIANO_PROFILES[profileId] || PIANO_PROFILES.default;
    const absScale = Math.pow(10, maxDb / 20);
    const noteEnergy = new Float32Array(MAX_MIDI + 1);
    const rawPcEnergy = new Float32Array(12);

    for (let m = MIN_MIDI; m <= p.foldMaxMidi; m++) {
      const a = cleanAmp[m];
      if (a > p.minNoteAmp) {
        let regW = 1.0;
        if (m < 48) {
          regW = p.bassWeight;
        } else if (m > p.rolloffStartMidi) {
          regW = Math.max(p.rolloffFloor, 1.0 - (m - p.rolloffStartMidi) * p.rolloffSlope);
        }
        noteEnergy[m] = Math.pow(a, p.compressExp) * regW;
        const rawVal = a * absScale * regW;
        const pc = m % 12;
        if (rawVal > rawPcEnergy[pc]) rawPcEnergy[pc] = rawVal;
      }
    }

    const pcMax = new Float32Array(12);
    const pcSum = new Float32Array(12);
    for (let m = MIN_MIDI; m <= p.foldMaxMidi; m++) {
      const e = noteEnergy[m];
      if (e <= 0) continue;
      const pc = m % 12;
      pcSum[pc] += e;
      if (e > pcMax[pc]) pcMax[pc] = e;
    }

    const chroma = new Float32Array(12);
    let maxChroma = 0;
    for (let pc = 0; pc < 12; pc++) {
      chroma[pc] = pcMax[pc] + p.octaveRestWeight * (pcSum[pc] - pcMax[pc]);
      if (chroma[pc] > maxChroma) maxChroma = chroma[pc];
    }

    const chromaNorm = new Float32Array(12);
    const chromaL2 = new Float32Array(12);
    if (maxChroma > 1e-6) {
      let l2 = 0;
      for (let pc = 0; pc < 12; pc++) {
        chromaNorm[pc] = chroma[pc] / maxChroma;
        l2 += chroma[pc] * chroma[pc];
      }
      l2 = Math.sqrt(l2);
      for (let pc = 0; pc < 12; pc++) chromaL2[pc] = chroma[pc] / l2;
    }

    // Lowest genuine bass fundamental (C2..G4), with H2-confirmed acoustic bass support <= C3
    let bassPeak = 0;
    for (let m = MIN_MIDI; m <= 67; m++) {
      if (noteEnergy[m] > bassPeak) bassPeak = noteEnergy[m];
    }
    let lowestBassPc = -1;
    let lowestBassMidi = -1;
    if (bassPeak > 0.1) {
      for (let m = MIN_MIDI; m <= 67; m++) {
        const threshRatio = m <= 44 ? p.lowBassThreshRatio : 0.35;
        const h2Confirmed = m <= 48
          && cleanAmp[m] >= 0.035
          && noteEnergy[m] >= bassPeak * 0.09
          && noteEnergy[m + 12] >= bassPeak * 0.35;
        if (noteEnergy[m] >= bassPeak * threshRatio || h2Confirmed) {
          lowestBassPc = m % 12;
          lowestBassMidi = m;
          break;
        }
      }
    }

    // Active MIDI notes for confirmed piano keyboard highlight
    const activeMidis = new Set();
    let maxNoteE = 0;
    for (let m = MIN_MIDI; m <= 84; m++) if (noteEnergy[m] > maxNoteE) maxNoteE = noteEnergy[m];
    if (maxNoteE > 0.1) {
      for (let m = MIN_MIDI; m <= 84; m++) {
        if (noteEnergy[m] >= maxNoteE * 0.32) activeMidis.add(m);
      }
    }

    return {
      chroma: chromaNorm,
      chromaL2,
      rawPcEnergy,
      lowestBassPc,
      lowestBassMidi,
      activeMidis,
      maxDb,
      isNoise: false,
    };
  }

  // Composed Stages 2 -> 3 -> 4 entry point
  function extractChroma(freqDb, sampleRate, fftSize, a4Hz, profileId = 'default') {
    const peaks = computeSpectralPeaks(freqDb, sampleRate, fftSize, a4Hz, profileId);
    if (peaks.isNoise) {
      return {
        chroma: new Float32Array(12),
        chromaL2: new Float32Array(12),
        rawPcEnergy: new Float32Array(12),
        lowestBassPc: -1,
        lowestBassMidi: -1,
        activeMidis: new Set(),
        maxDb: peaks.maxDb,
        meanDb: peaks.meanDb,
        crestDb: peaks.crestDb,
        localCrestDb: peaks.localCrestDb,
        isNoise: true,
      };
    }

    const cleanAmp = attenuateHarmonics(peaks.noteAmp, profileId);
    const folded = foldChromaAndBass(cleanAmp, peaks.maxDb, profileId);
    folded.meanDb = peaks.meanDb;
    folded.crestDb = peaks.crestDb;
    folded.localCrestDb = peaks.localCrestDb;
    return folded;
  }

  // ===========================================================================
  // 5. STAGE 5: CHORD TEMPLATE SCORING & TARGET MATCHING
  // ===========================================================================
  function detectChordFromChroma(chromaRes, profileId = 'default') {
    if (!chromaRes || chromaRes.isNoise) {
      return { best: null, second: null, confidence: 0, isSingleNote: false, isNoise: true };
    }
    const p = PIANO_PROFILES[profileId] || PIANO_PROFILES.default;
    const { chroma, chromaL2, lowestBassPc } = chromaRes;

    let activeCount = 0;
    for (let pc = 0; pc < 12; pc++) if (chroma[pc] >= 0.22) activeCount++;
    if (activeCount < 2) {
      return { best: null, second: null, confidence: 0, isSingleNote: activeCount === 1, isNoise: false };
    }

    let best = null;
    let second = null;
    const avgW = 1 - p.completenessMinW;

    for (const chord of CATALOG) {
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

      const entry = { chord, score };
      if (!best || score > best.score) {
        second = best;
        best = entry;
      } else if (!second || score > second.score) {
        second = entry;
      }
    }

    const margin = best && second ? best.score - second.score : 0;
    const confidence = best
      ? Math.max(0, Math.min(1, (best.score - 0.35) * 1.45 + Math.min(0.12, margin * 1.5)))
      : 0;

    return { best, second, confidence, isSingleNote: false, isNoise: false };
  }

  function chordMatchesTarget(detected, target, lowestBassPc, strictness, enforceSlash) {
    if (!detected || !detected.best || detected.confidence < TIMING_DEFAULTS.SUSTAIN_MIN_CONFIDENCE) {
      return { match: false, reason: 'low_conf' };
    }
    const det = detected.best.chord;

    let qualityMatch = false;
    if (det.root === target.root && det.typeId === target.typeId) {
      qualityMatch = true;
    } else if (
      (target.typeId === 'aug' || target.typeId === 'dim7') &&
      det.pitchClasses.length === target.pitchClasses.length &&
      det.pitchClasses.every(pc => target.pcSet.has(pc))
    ) {
      // Symmetric chords (aug and dim7 share identical pitch-class sets across roots)
      qualityMatch = true;
    } else if (strictness === 'relaxed') {
      if (det.root === target.root && target.typeId === '' && (det.typeId === '7' || det.typeId === 'maj7' || det.typeId === 'add9' || det.typeId === '6')) {
        qualityMatch = true;
      } else if (det.root === target.root && target.typeId === 'm' && (det.typeId === 'm7' || det.typeId === 'm6')) {
        qualityMatch = true;
      }
    }

    if (!qualityMatch) return { match: false, reason: 'wrong_chord' };

    if (target.slashBassPc !== null && enforceSlash) {
      if (lowestBassPc !== -1 && lowestBassPc !== target.slashBassPc) {
        return { match: false, reason: 'wrong_bass' };
      }
    }

    return { match: true, reason: 'ok' };
  }

  // ===========================================================================
  // 6. STAGE 6: BLOCK-CHORD ONSET TRACKER & SCHMITT-TRIGGER STABILITY GATE
  // ===========================================================================
  function createOnsetTracker() {
    const tr = {
      lastAttackMs: new Float64Array(12),
      attackLockUntilMs: new Float64Array(12),
      active: new Uint8Array(12),
      baseline: new Float32Array(12),
      trough: new Float32Array(12),
      lastRaw: new Float32Array(12),
      releaseMs: new Float32Array(12),
      silentMs: 0,
    };
    tr.lastAttackMs.fill(-1);
    return tr;
  }

  function resetOnsetTracker(tr) {
    if (!tr) return;
    tr.lastAttackMs.fill(-1);
    tr.attackLockUntilMs.fill(0);
    tr.active.fill(0);
    tr.baseline.fill(0);
    tr.trough.fill(0);
    tr.lastRaw.fill(0);
    tr.releaseMs.fill(0);
    tr.silentMs = 0;
  }

  function updateOnsetTracker(tr, rawPcEnergy, chromaNorm, rms, activeGate, nowMs, dtMs) {
    if (!tr) return;
    if (rms < activeGate || !rawPcEnergy || !chromaNorm) {
      tr.silentMs += dtMs;
      for (let pc = 0; pc < 12; pc++) {
        tr.baseline[pc] *= 0.72;
        tr.trough[pc] *= 0.72;
        tr.lastRaw[pc] = 0;
        if (tr.silentMs >= 65) {
          tr.active[pc] = 0;
          tr.releaseMs[pc] = 0;
        }
      }
      return;
    }

    tr.silentMs = 0;
    let maxRaw = 0;
    for (let pc = 0; pc < 12; pc++) {
      if (rawPcEnergy[pc] > maxRaw) maxRaw = rawPcEnergy[pc];
    }
    const absOnsetFloor = Math.max(1e-4, activeGate * 0.045);
    const absReleaseFloor = absOnsetFloor * 0.45;
    const slopeMin = 1 + 0.08 * Math.min(2.0, Math.max(0.5, dtMs / 16.67));

    for (let pc = 0; pc < 12; pc++) {
      const e = rawPcEnergy[pc];
      const rel = maxRaw > 1e-9 ? e / maxRaw : 0;
      const strong = e >= absOnsetFloor && (chromaNorm[pc] >= 0.16 || rel >= 0.10);

      if (!tr.active[pc]) {
        tr.releaseMs[pc] = 0;
        if (strong) {
          tr.active[pc] = 1;
          tr.lastAttackMs[pc] = nowMs;
          tr.attackLockUntilMs[pc] = nowMs + 340;
          tr.baseline[pc] = e;
          tr.trough[pc] = e;
        } else {
          tr.baseline[pc] = tr.baseline[pc] * 0.75 + e * 0.25;
          tr.trough[pc] = tr.baseline[pc];
        }
      } else if (e < absReleaseFloor && chromaNorm[pc] < 0.08) {
        tr.releaseMs[pc] += dtMs;
        if (tr.releaseMs[pc] >= 65) {
          tr.active[pc] = 0;
          tr.releaseMs[pc] = 0;
          tr.baseline[pc] = e;
          tr.trough[pc] = e;
        }
      } else {
        tr.releaseMs[pc] = 0;
        if (nowMs < tr.attackLockUntilMs[pc]) {
          // Track rising ramp peak over 16384-pt Blackman window without re-stamping
          if (e > tr.baseline[pc]) tr.baseline[pc] = e;
          tr.trough[pc] = tr.baseline[pc];
        } else {
          if (e < tr.trough[pc]) tr.trough[pc] = e;
          const prevE = tr.lastRaw[pc];
          const steepRise = prevE <= 0 || e >= prevE * slopeMin;
          const jumpedFromTrough =
            steepRise &&
            e >= tr.trough[pc] * 1.48 &&
            (e - tr.trough[pc]) >= absOnsetFloor * 0.85 &&
            e > prevE;
          const jumpedFromBase =
            steepRise &&
            e >= tr.baseline[pc] * 1.55 &&
            (e - tr.baseline[pc]) >= absOnsetFloor * 0.85;
          if (jumpedFromTrough || jumpedFromBase) {
            tr.lastAttackMs[pc] = nowMs;
            tr.attackLockUntilMs[pc] = nowMs + 340;
            tr.baseline[pc] = e;
            tr.trough[pc] = e;
          } else {
            tr.baseline[pc] = tr.baseline[pc] * 0.88 + e * 0.12;
            if (tr.trough[pc] < tr.baseline[pc] * 0.88 && e <= prevE * slopeMin) {
              tr.trough[pc] = tr.trough[pc] * 0.92 + e * 0.08;
            }
          }
        }
      }
      tr.lastRaw[pc] = e;
    }
  }

  function checkBlockSynchrony(tr, pitchClasses, blockWindowMs = TIMING_DEFAULTS.BLOCK_WINDOW_MS, prevBlockChord = null) {
    if (!tr || !pitchClasses || pitchClasses.length === 0) {
      return { isBlock: false, spreadMs: Infinity, missingOnset: true };
    }
    let minT = Infinity;
    let maxT = -Infinity;
    for (const pc of pitchClasses) {
      const t = tr.lastAttackMs[pc];
      if (t < 0) {
        return { isBlock: false, spreadMs: Infinity, missingOnset: true };
      }
      if (t < minT) minT = t;
      if (t > maxT) maxT = t;
    }
    const spreadMs = maxT - minT;
    if (spreadMs <= blockWindowMs) {
      return { isBlock: true, spreadMs, missingOnset: false };
    }

    // Legato / fast shared-tone chord change from a still-ringing valid block chord:
    // Only applies when prevBlockChord has at least one tone outside target (genuine chord
    // change, never rolling a late 7th/3rd onto a subset chord), and all newly introduced
    // tones arrived together within blockWindowMs.
    if (prevBlockChord && prevBlockChord.pcSet) {
      const targetSet = new Set(pitchClasses);
      const isGenuineChange = prevBlockChord.pitchClasses.some(pc => !targetSet.has(pc));
      if (isGenuineChange) {
        const newPcs = pitchClasses.filter(pc => !prevBlockChord.pcSet.has(pc));
        if (newPcs.length > 0) {
          let newMin = Infinity;
          let newMax = -Infinity;
          for (const pc of newPcs) {
            const t = tr.lastAttackMs[pc];
            if (t < newMin) newMin = t;
            if (t > newMax) newMax = t;
          }
          if ((newMax - newMin) <= blockWindowMs) {
            return { isBlock: true, spreadMs: newMax - newMin, missingOnset: false };
          }
        }
      }
    }

    return { isBlock: false, spreadMs, missingOnset: false };
  }

  class ChordStabilityGate {
    constructor(config = {}) {
      this.confirmMs = config.confirmMs ?? TIMING_DEFAULTS.CHORD_CONFIRM_MS;
      this.confirmMinConfidence = config.confirmMinConfidence ?? TIMING_DEFAULTS.CONFIRM_MIN_CONFIDENCE;
      this.sustainMinConfidence = config.sustainMinConfidence ?? TIMING_DEFAULTS.SUSTAIN_MIN_CONFIDENCE;
      this.liveGlitchGraceMs = config.liveGlitchGraceMs ?? TIMING_DEFAULTS.LIVE_GLITCH_GRACE_MS;
      this.reset({ clearSticky: true });
    }

    reset({ clearSticky = false } = {}) {
      this.candidateKey = null;
      this.candidateMs = 0;
      this.confirmed = null;
      this.glitchMs = 0;
      this.singleNoteMs = 0;
      if (clearSticky) this.lastRecognized = null;
    }

    _trackCandidate(key, dtMs) {
      if (this.candidateKey === key) this.candidateMs += dtMs;
      else { this.candidateKey = key; this.candidateMs = dtMs; }
    }

    _promote(key, chord, confidence, chromaRes, detection) {
      const bassPc = chromaRes ? chromaRes.lowestBassPc : -1;
      const bassMidi = chromaRes ? chromaRes.lowestBassMidi : -1;
      const activeMidis = chromaRes && chromaRes.activeMidis ? new Set(chromaRes.activeMidis) : new Set();
      this.confirmed = { key, chord, confidence, bassPc, bassMidi, activeMidis, detection };
      this.lastRecognized = { key, chord, confidence, bassPc, bassMidi };
      this.glitchMs = 0;
    }

    _snapshot(inGlitchGrace, justConfirmed, effectiveConfirmMs) {
      return {
        isConfirmedLive: Boolean(this.confirmed),
        inGlitchGrace,
        justConfirmed,
        confirmed: this.confirmed,
        candidateMs: this.candidateMs,
        effectiveConfirmMs,
        lastRecognized: this.lastRecognized,
        isConfirmedSingleNote: !this.confirmed && this.singleNoteMs >= effectiveConfirmMs,
      };
    }

    update(detection, chromaRes, { hasLiveAudio, dtMs = 16.67, holdTimeMs = 300 } = {}) {
      const effectiveConfirmMs = Math.min(this.confirmMs, holdTimeMs);

      // Silence / below RMS gate immediately drops live confirmation so sticky mode
      // stays calm with zero phantom live keys or note pills.
      if (!hasLiveAudio) {
        this.reset({ clearSticky: false });
        return this._snapshot(false, false, effectiveConfirmMs);
      }

      this.singleNoteMs = (detection && detection.isSingleNote) ? this.singleNoteMs + dtMs : 0;

      const rawChord = (detection && !detection.isSingleNote && !detection.isNoise && detection.best)
        ? detection.best.chord
        : null;
      const rawKey = rawChord ? rawChord.key : null;
      const rawConf = detection ? detection.confidence : 0;

      let justConfirmed = false;
      let inGlitchGrace = false;

      if (this.confirmed) {
        if (rawKey === this.confirmed.key && rawConf >= this.sustainMinConfidence) {
          this._trackCandidate(rawKey, dtMs);
          this._promote(rawKey, rawChord, rawConf, chromaRes, detection);
        } else {
          if (rawKey && rawConf >= this.confirmMinConfidence) {
            this._trackCandidate(rawKey, dtMs);
          } else {
            this.candidateKey = null;
            this.candidateMs = 0;
          }
          this.glitchMs += dtMs;
          if (rawKey && rawConf >= this.confirmMinConfidence && this.candidateMs >= effectiveConfirmMs) {
            this._promote(rawKey, rawChord, rawConf, chromaRes, detection);
            justConfirmed = true;
          } else if (this.glitchMs > this.liveGlitchGraceMs) {
            this.confirmed = null;
            this.glitchMs = 0;
          } else {
            inGlitchGrace = true;
          }
        }
      } else {
        this.glitchMs = 0;
        if (rawKey && rawConf >= this.confirmMinConfidence) {
          this._trackCandidate(rawKey, dtMs);
          if (this.candidateMs >= effectiveConfirmMs) {
            this._promote(rawKey, rawChord, rawConf, chromaRes, detection);
            justConfirmed = true;
          }
        } else {
          this.candidateKey = null;
          this.candidateMs = 0;
        }
      }

      return this._snapshot(inGlitchGrace, justConfirmed, effectiveConfirmMs);
    }
  }

  const ChordDSP = Object.assign({}, Theory, {
    MIC_FILTER_SPEC,
    getMicFilterStages,
    TIMING_DEFAULTS,
    PIANO_PROFILES,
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
    ChordStabilityGate,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ChordDSP;
  }
  if (rootScope) {
    rootScope.ChordDSP = ChordDSP;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
