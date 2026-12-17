(function (rootScope) {
  'use strict';

  const Theory = (rootScope && rootScope.ChordTheory)
    || (typeof require === 'function' ? require('./theory.js') : null);
  if (!Theory) {
    throw new Error('ChordTheory module must be loaded before dsp.js.');
  }

  const Frontend = (rootScope && rootScope.ChordDSPFrontend)
    || (typeof require === 'function' ? require('./dsp-frontend.js') : null);
  if (!Frontend) {
    throw new Error('ChordDSPFrontend module must be loaded before dsp.js.');
  }

  const { CATALOG } = Theory;
  const {
    MIN_MIDI,
    nominalInharmonicityB,
    inharmonicPartialFreqHz,
  } = Frontend;

  // ===========================================================================
  // 1. PIANO PROFILES & TIMING CONSTANTS
  // ===========================================================================
  const TIMING_DEFAULTS = {
    CHORD_CONFIRM_MS: 220,
    CONFIRM_MIN_CONFIDENCE: 0.50,
    SUSTAIN_MIN_CONFIDENCE: 0.42,
    LIVE_GLITCH_GRACE_MS: 80,
    CANDIDATE_GLITCH_GRACE_MS: 55,
    BLOCK_WINDOW_MS: 165,
    MISPLAY_HOLD_MS: 120,
  };

  const PIANO_PROFILES = {
    default: {
      id: 'default',
      label: 'Default Piano',
      shortLabel: 'Default',
      minFreqHz: 48,
      maxFreqHz: 4450,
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
      h5Sub: 0.32,
      h6Sub: 0.22,
      h7Sub: 0.34,
      h9Sub: 0.14,
      // Copper-wound bass strings (A0..E2): strong soundboard-peak upper partials
      h3SubBass: 0.96,
      h5SubBass: 0.90,
      h6SubBass: 0.88,
      h7SubBass: 0.82,
      h9SubBass: 0.48,
      h10SubBass: 0.72,
      h12SubBass: 0.62,
      h14SubBass: 0.66,
      minNoteAmp: 0.025,
      compressExp: 0.72,
      bassWeight: 1.0,
      rolloffStartMidi: 79,
      rolloffSlope: 0.08,
      rolloffFloor: 0.30,
      foldMaxMidi: 108,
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
      minFreqHz: 48,
      maxFreqHz: 4450,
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
      h7Sub: 0.42,
      h9Sub: 0.20,
      h3SubBass: 0.98,
      h5SubBass: 0.94,
      h6SubBass: 0.92,
      h7SubBass: 0.86,
      h9SubBass: 0.54,
      h10SubBass: 0.78,
      h12SubBass: 0.68,
      h14SubBass: 0.72,
      minNoteAmp: 0.020,
      compressExp: 0.56,
      bassWeight: 0.82,
      rolloffStartMidi: 74,
      rolloffSlope: 0.075,
      rolloffFloor: 0.28,
      foldMaxMidi: 108,
      octaveRestWeight: 0.12,
      lowBassThreshRatio: 0.22,
      completenessMinW: 0.52,
      outPenaltyW: 0.36,
      outExcessFloor: 0.14,
      overtoneParsimonyBoost: 0.015,
    },
  };

  function resolveProfile(profileId) {
    if (profileId && typeof profileId === 'object') return profileId;
    return PIANO_PROFILES[profileId] || PIANO_PROFILES.default;
  }

  // Stage 2 wrapper resolving profileId before delegating to ChordDSPFrontend
  function computeSpectralPeaks(freqDb, sampleRate, fftSize, a4Hz, profileId = 'default', opts = null) {
    return Frontend.computeSpectralPeaks(freqDb, sampleRate, fftSize, a4Hz, resolveProfile(profileId), opts);
  }

  // ===========================================================================
  // 3. STAGE 3: NON-CASCADING, INHARMONIC-AWARE HARMONIC DE-EMPHASIS
  // ===========================================================================
  function expectedPartialHz(m, n, noteFreqHz, combFlags, a4Hz) {
    const useMeasuredF0 = noteFreqHz && m >= 36 && noteFreqHz[m] > 0 && !(combFlags && combFlags[m]);
    if (useMeasuredF0) {
      const B = nominalInharmonicityB(m);
      return n * noteFreqHz[m] * Math.sqrt((1 + B * n * n) / (1 + B));
    }
    return inharmonicPartialFreqHz(m, n, a4Hz);
  }

  // Two-signal protection for genuinely played RH chord tones colliding with LH harmonics:
  //   Signal A: own upper harmonics (H2/H3 of target u) that are negligible for m's overtone
  //   Signal B: exact parabolic pitch offset (12-TET / Railsback-stretched note sits sharp of pure H5/H7/H14)
  function computeRhProtection(m, n, u, tgtAmp, noteAmp, noteFreqHz, combFlags, a4Hz, maxM) {
    let scale = 1.0;
    let capFrac = 1.0;

    if (tgtAmp <= 0.02) return { scale, capFrac };

    // Signal B first: exact parabolic pitch offset (when Stage 2 frequencies are available).
    // For bass strings (m <= 40), if a peak sits squarely ON m's inharmonic partial H5/H7/H10/H14
    // (centsDelta < 7c for H5/H10 or < 12c for H7/H14), it is mathematically m's own overtone —
    // do not allow Signal A (which can see m's own H15/H21) to falsely protect it!
    let provenBassOvertone = false;
    if (noteFreqHz && noteFreqHz[u] > 0) {
      const fPart = expectedPartialHz(m, n, noteFreqHz, combFlags, a4Hz);
      if (fPart > 0) {
        const centsDelta = 1200 * Math.log2(noteFreqHz[u] / fPart);
        if (n === 5) {
          if (centsDelta >= 8.0) {
            scale = Math.min(scale, 0.20);
            capFrac = Math.min(capFrac, 0.45);
          } else if (m <= 40 && centsDelta < 7.0) {
            provenBassOvertone = true;
          }
        } else if (n === 10) {
          // At n=10, stiff-string inharmonicity (+100*B/2 ~ +14c) cancels -13.7c pure-5th offset,
          // so never override Signal A on H10 (allows played E5 with E6/B6 to stay protected over C2).
          if (centsDelta >= 8.0) {
            scale = Math.min(scale, 0.20);
            capFrac = Math.min(capFrac, 0.45);
          }
        } else if (n === 7 || n === 14) {
          if (centsDelta >= 14.0) {
            scale = Math.min(scale, 0.15);
            capFrac = Math.min(capFrac, 0.40);
          } else if (m <= 40 && centsDelta < 12.0) {
            provenBassOvertone = true;
          }
        } else if ((n === 3 || n === 6) && u >= 84 && centsDelta >= 10.0) {
          scale = Math.min(scale, 0.25);
          capFrac = Math.min(capFrac, 0.45);
        }
      }
    }

    if (provenBassOvertone) return { scale, capFrac };

    // Signal A: own-harmonic evidence
    if (n === 5 || n === 7) {
      const ownH3 = u + 19 <= maxM ? noteAmp[u + 19] : 0;
      const ownH2 = (u >= 72 && u + 12 <= maxM) ? noteAmp[u + 12] : 0;
      if (ownH3 > Math.max(0.025, tgtAmp * 0.18) || ownH2 > Math.max(0.025, tgtAmp * 0.25)) {
        scale = Math.min(scale, 0.25);
        capFrac = Math.min(capFrac, 0.45);
      }
    } else if (n === 6 && u >= 72) {
      // Restrict H6 own-harmonic protection to C5+ (u >= 72): below C5, bass H18/H12 sits at u+19/u+12
      const ownH3 = u + 19 <= maxM ? noteAmp[u + 19] : 0;
      const ownH2 = u + 12 <= maxM ? noteAmp[u + 12] : 0;
      if (ownH3 > Math.max(0.025, tgtAmp * 0.18) || ownH2 > Math.max(0.025, tgtAmp * 0.25)) {
        scale = Math.min(scale, 0.25);
        capFrac = Math.min(capFrac, 0.45);
      }
    } else if (n === 10 || n === 12 || n === 14 || n === 24) {
      const ownH2 = u + 12 <= maxM ? noteAmp[u + 12] : 0;
      const ownH3 = u + 19 <= maxM ? noteAmp[u + 19] : 0;
      if (ownH2 > Math.max(0.03, tgtAmp * 0.28) || ownH3 > Math.max(0.025, tgtAmp * 0.20)) {
        scale = Math.min(scale, 0.25);
        capFrac = Math.min(capFrac, 0.45);
      }
    } else if (n === 3 && m >= 40 && u >= 80) {
      // Restrict H3 own-harmonic protection to G#5+ (u >= 80): for mid G3->D5 (u=74), u+19=A6 is G3 H9
      const ownH3 = u + 19 <= maxM ? noteAmp[u + 19] : 0;
      const ownH2 = u + 12 <= maxM ? noteAmp[u + 12] : 0;
      if (ownH3 > Math.max(0.025, tgtAmp * 0.18) || ownH2 > Math.max(0.025, tgtAmp * 0.25)) {
        scale = Math.min(scale, 0.25);
        capFrac = Math.min(capFrac, 0.45);
      }
    }

    return { scale, capFrac };
  }

  function attenuateHarmonics(noteAmp, profileId = 'default', meta = null) {
    const p = resolveProfile(profileId);
    const maxM = noteAmp.length - 1;
    const cleanAmp = new Float32Array(noteAmp);
    // Non-cascading true-fundamental shadow prevents unplayed octave harmonics (C2->C3->C4->C5)
    // from firing phantom overtone subtractions onto genuine RH treble notes.
    const fundAmp = new Float32Array(noteAmp);
    const assistCap = p.h2AssistCap || 0.72;

    const combFlags = meta && meta.combFlags;
    const combPeakPartial = meta && meta.combPeakPartial;
    const noteFreqHz = meta && meta.noteFreqHz;
    const a4Hz = (meta && meta.a4Hz) || 440;

    // Guard helper: for extreme treble C7..C8 (u >= 96) where H2 > 4.2 kHz is above the LPF,
    // never let weak mid/upper thumps subtract from a stronger treble fundamental.
    const applySub = (u, sub, effSource) => {
      if (u > maxM || sub <= 0) return;
      const tgt = cleanAmp[u];
      if (tgt <= 0) return;
      if (u >= 96 && (effSource < 0.35 || effSource <= tgt)) return;
      cleanAmp[u] = Math.max(0, tgt - sub);
    };

    const loopMax = Math.min(76, maxM);
    for (let m = MIN_MIDI; m <= loopMax; m++) {
      const isCombBass = Boolean(combFlags && combFlags[m]);
      const f0 = fundAmp[m];
      const rawF0 = noteAmp[m];
      const h2 = m + 12 <= maxM ? noteAmp[m + 12] : 0;
      const h2Assisted = p.h2Assist > 0 && m <= 59 && rawF0 >= 0.015 && h2 >= 0.35;
      if (f0 < p.harmGate && !h2Assisted && !isCombBass) continue;

      const effF0 = Math.max(f0, h2Assisted ? rawF0 : 0, isCombBass ? rawF0 : 0);
      const src = (p.h2Assist > 0 && h2 > effF0)
        ? Math.min(Math.max(effF0, h2 * p.h2Assist), Math.max(effF0, assistCap))
        : effF0;

      // Reduce octave shadow in fundAmp without weakening genuinely struck mid-register octaves
      if (m + 12 <= maxM) {
        const octDrop = (m >= 36 && noteAmp[m + 12] >= 0.35) ? 0.35 : 0.72;
        fundAmp[m + 12] = Math.max(0, fundAmp[m + 12] - effF0 * octDrop);
      }
      if (m + 24 <= maxM) {
        // If m+12 is weak (< 0.20, e.g. Steinway C2+C3 with booming C4 = C2 H4 / C3 H2),
        // strongly shadow fundAmp[m+24] so unplayed C4 doesn't erase RH E6/G6.
        const twoOctDrop = (m <= 40 && h2 < 0.20) ? 0.75 : 0.30;
        fundAmp[m + 24] = Math.max(0, fundAmp[m + 24] - effF0 * twoOctDrop);
      }

      const isSubBass = m <= 35 || isCombBass; // A0..B1 or comb-confirmed sub-bass (C2..E2)
      const isWoundBass = m <= 40;             // A0..E2 copper-wound bass bridge (strong H5)
      const bassSrc = (isSubBass && isCombBass && combPeakPartial && combPeakPartial[m] > 0)
        ? Math.max(src, combPeakPartial[m])
        : src;

      // H2 (octave)
      if (p.h2Sub > 0 && m + 12 <= maxM) {
        applySub(m + 12, f0 * p.h2Sub, f0);
      }

      // H3 (octave + 5th = m + 19)
      if (m + 19 <= maxM) {
        const u = m + 19;
        const tgt = cleanAmp[u];
        const isUpper = u >= p.h3UpperMidi;
        let sub = isSubBass
          ? bassSrc * p.h3SubBass
          : src * (isUpper ? p.h3SubUpper : p.h3SubMid);

        // Protect genuine mid-register played 5ths over low bass (C2..E3 -> G3..B4)
        if (!isUpper && !isSubBass && p.h2Assist > 0 && m >= 36 && m <= 52) {
          const tgtH3 = u + 19 <= maxM ? noteAmp[u + 19] : 0;
          if (tgt > 0.03 && tgtH3 > Math.max(0.035, tgt * 0.28)) {
            sub = Math.min(sub * 0.25, tgt * 0.50);
          }
        } else if (isUpper && p.h2Assist > 0 && m + 26 <= maxM) {
          const fifthH3 = noteAmp[m + 26];
          if (tgt > 0.08 && fifthH3 > Math.max(0.06, tgt * 0.22)) {
            sub = Math.min(sub * 0.35, tgt * 0.55);
          }
        }

        const prot = computeRhProtection(m, 3, u, tgt, noteAmp, noteFreqHz, combFlags, a4Hz, maxM);
        if (prot.scale < 1.0) {
          sub = Math.min(sub * prot.scale, tgt * prot.capFrac);
        }
        applySub(u, sub, isSubBass ? bassSrc : src);
      }

      // H4 (2 octaves = m + 24): skip if m itself was already cleaned as an overtone
      // (e.g. G4 = C2 H6 must not fire phantom H4 onto genuinely played RH G6)
      if (p.h4Sub > 0 && m + 24 <= maxM && cleanAmp[m] >= rawF0 * 0.25) {
        applySub(m + 24, src * p.h4Sub, src);
      }

      // H5 (2 octaves + maj3 = m + 28): wound bass strings (A0..E2) radiate strong H5
      // (protected by Signal B whenever a real 12-TET major 3rd sits >= +8c sharp)
      if (m + 28 <= maxM) {
        const u = m + 28;
        const tgt = cleanAmp[u];
        const useBassH5 = isSubBass || isWoundBass;
        const h5Src = isSubBass ? bassSrc : src;
        let sub = useBassH5 ? h5Src * p.h5SubBass : src * p.h5Sub;
        // Avoid letting a shadowed octave harmonic (e.g. C4 = C2 H4) wipe out high RH 3rds (e.g. E6)
        if (!isSubBass && u >= 84 && fundAmp[m] < noteAmp[m] * 0.65) {
          sub *= 0.25;
        }
        const prot = computeRhProtection(m, 5, u, tgt, noteAmp, noteFreqHz, combFlags, a4Hz, maxM);
        if (prot.scale < 1.0) sub = Math.min(sub * prot.scale, tgt * prot.capFrac);
        applySub(u, sub, h5Src);
      }

      // H6 (2 octaves + 5th = m + 31)
      if (m + 31 <= maxM) {
        const u = m + 31;
        const tgt = cleanAmp[u];
        let sub = (isSubBass ? bassSrc * p.h6SubBass : src * p.h6Sub);
        // If m is an octave shadow of a lower active bass note (fundAmp[m] < noteAmp[m] * 0.65)
        // and target u >= 84 (C6+), avoid letting shadowed H6 wipe out high RH 5ths (e.g. G6 over C2+C3)
        if (!isSubBass && u >= 84 && fundAmp[m] < noteAmp[m] * 0.65) {
          sub *= 0.25;
        }
        const prot = computeRhProtection(m, 6, u, tgt, noteAmp, noteFreqHz, combFlags, a4Hz, maxM);
        if (prot.scale < 1.0) sub = Math.min(sub * prot.scale, tgt * prot.capFrac);
        applySub(u, sub, isSubBass ? bassSrc : src);
      }

      // H7 (2 octaves + min7 = m + 34)
      if (m + 34 <= maxM) {
        const u = m + 34;
        const tgt = cleanAmp[u];
        let sub = (isSubBass ? bassSrc * p.h7SubBass : src * p.h7Sub);
        const prot = computeRhProtection(m, 7, u, tgt, noteAmp, noteFreqHz, combFlags, a4Hz, maxM);
        if (prot.scale < 1.0) sub = Math.min(sub * prot.scale, tgt * prot.capFrac);
        applySub(u, sub, isSubBass ? bassSrc : src);
      }

      // H9 (3 octaves + maj2 = m + 38): cleans bass H9 & G3->A6 overtone when foldMaxMidi=108
      if (m <= 60 && m + 38 <= maxM) {
        const u = m + 38;
        const tgt = cleanAmp[u];
        const coeff = isSubBass ? p.h9SubBass : p.h9Sub;
        if (coeff > 0 && tgt > 0) {
          let sub = (isSubBass ? bassSrc : src) * coeff;
          const ownH2 = u + 12 <= maxM ? noteAmp[u + 12] : 0;
          if (ownH2 > Math.max(0.03, tgt * 0.25)) sub = Math.min(sub * 0.25, tgt * 0.45);
          applySub(u, sub, isSubBass ? bassSrc : src);
        }
      }

      // Sub-bass high partials inside the mid-piano passband:
      //   H10 (m + 40): full for A0..B1 (C1->E4); for comb-confirmed C2..E2 only when tgt < 0.35
      //     (cleans weak E2->G#5 overtone without touching strongly played RH E5 in wide voicings)
      //   H12 (m + 43) for A0..B1 (e.g. C1 H12 = G4)
      //   H14 (m + 46) for A0..C2 comb-confirmed (e.g. G1 H14 = F5, B1 H14 = A5, C2 H14 = A#5)
      //   H24 (m + 55) for A0..E1 (e.g. A0 H24 = E5 at 660 Hz — prevents single A0 -> A5 ghost)
      if (isSubBass && m <= 40 && m + 40 <= maxM) {
        const u = m + 40;
        const tgt = cleanAmp[u];
        const isLowerOctaveHarmonic = m > 35 && Boolean(combFlags && combFlags[m - 12]);
        if (m <= 35 || (!isLowerOctaveHarmonic && tgt < 0.35)) {
          let sub = bassSrc * p.h10SubBass;
          const prot = computeRhProtection(m, 10, u, tgt, noteAmp, noteFreqHz, combFlags, a4Hz, maxM);
          if (prot.scale < 1.0) sub = Math.min(sub * prot.scale, tgt * prot.capFrac);
          applySub(u, sub, bassSrc);
        }
      }
      if (m <= 35 && m + 43 <= maxM) {
        const u = m + 43;
        const tgt = cleanAmp[u];
        let sub = bassSrc * p.h12SubBass;
        const prot = computeRhProtection(m, 12, u, tgt, noteAmp, noteFreqHz, combFlags, a4Hz, maxM);
        if (prot.scale < 1.0) sub = Math.min(sub * prot.scale, tgt * prot.capFrac);
        applySub(u, sub, bassSrc);
      }
      if (isSubBass && m <= 36 && m + 46 <= maxM) {
        const u = m + 46;
        const tgt = cleanAmp[u];
        let sub = bassSrc * p.h14SubBass;
        const prot = computeRhProtection(m, 14, u, tgt, noteAmp, noteFreqHz, combFlags, a4Hz, maxM);
        if (prot.scale < 1.0) sub = Math.min(sub * prot.scale, tgt * prot.capFrac);
        applySub(u, sub, bassSrc);
      }
      if (m <= 28 && m + 55 <= maxM) {
        const u = m + 55;
        const tgt = cleanAmp[u];
        if (tgt > 0 && tgt < 0.14) {
          let sub = bassSrc * 0.25;
          const prot = computeRhProtection(m, 24, u, tgt, noteAmp, noteFreqHz, combFlags, a4Hz, maxM);
          if (prot.scale < 1.0) sub = Math.min(sub * prot.scale, tgt * prot.capFrac);
          applySub(u, sub, bassSrc);
        }
      }
    }

    return cleanAmp;
  }

  // ===========================================================================
  // 4. STAGE 4: REGISTER-BALANCED OCTAVE FOLDING, CHROMA & FULL-COMPASS BASS
  // ===========================================================================
  function foldChromaAndBass(cleanAmp, maxDb, profileId = 'default', meta = null, opts = null) {
    const p = resolveProfile(profileId);
    const maxM = cleanAmp.length - 1;
    const foldMax = Math.min(p.foldMaxMidi, maxM);
    const loMidi = (opts && typeof opts.minMidi === 'number')
      ? Math.max(MIN_MIDI, Math.min(foldMax, Math.round(opts.minMidi)))
      : MIN_MIDI;
    const hiMidi = (opts && typeof opts.maxMidi === 'number')
      ? Math.max(loMidi, Math.min(foldMax, Math.round(opts.maxMidi)))
      : foldMax;
    const absScale = Math.pow(10, maxDb / 20);
    const noteEnergy = new Float32Array(maxM + 1);
    const rawPcEnergy = new Float32Array(12);

    const combFlags = meta && meta.combFlags;
    const rawNoteAmp = meta && meta.noteAmp;
    const bandStats = meta && meta.bandStats;

    // Context-aware register regime detection (scan full compass with zero gap at MIDI 73-78)
    let lowMidMax = 0;
    for (let m = loMidi; m <= Math.min(78, hiMidi); m++) {
      if (cleanAmp[m] > lowMidMax) lowMidMax = cleanAmp[m];
    }
    let highMax = 0;
    if (hiMidi >= 79) {
      for (let m = Math.max(79, loMidi); m <= hiMidi; m++) {
        if (cleanAmp[m] > highMax) highMax = cleanAmp[m];
      }
    }
    const globalCleanMax = Math.max(lowMidMax, highMax);
    const midBandsNonTonal = Boolean(bandStats && !bandStats[1].tonal && !bandStats[2].tonal);
    const isPureHigh = hiMidi >= 79 && highMax >= 0.25 && (
      lowMidMax < highMax * 0.35 ||
      (midBandsNonTonal && lowMidMax < highMax * 0.45)
    );

    // Evaluate genuine upper-hand presence in wide two-hand voicings (B5..C8, MIDI 83..hiMidi).
    // Uses per-note Stage-3 survival and requires either:
    //   - >= 2 non-adjacent (>= 2 st apart) surviving notes >= 0.08 with maxClean >= 0.20, OR
    //   - >= 3 chord-spaced (>= 3 st apart) surviving notes >= 0.04 with maxClean >= 0.12 (RH triad tail)
    let genuineUpperHand = false;
    let upperHandGain = 1.0;
    if (!isPureHigh && meta && globalCleanMax > 0.05 && hiMidi >= 83) {
      let maxCleanUpper = 0;
      let nonAdjCount = 0;
      let lastSurvMidi = -10;
      let triadSpacedCount = 0;
      let lastTriadMidi = -10;
      for (let m = Math.max(83, loMidi); m <= hiMidi; m++) {
        const c = cleanAmp[m];
        const r = rawNoteAmp ? rawNoteAmp[m] : c;
        if (c > maxCleanUpper) maxCleanUpper = c;
        if (r > 1e-6 && c >= r * 0.55) {
          if (c >= 0.08 && m - lastSurvMidi >= 2) {
            nonAdjCount++;
            lastSurvMidi = m;
          }
          if (c >= 0.04 && m - lastTriadMidi >= 3) {
            triadSpacedCount++;
            lastTriadMidi = m;
          }
        }
      }
      const upperTonal = !bandStats || (bandStats[2] && bandStats[2].tonal) || (bandStats[3] && bandStats[3].tonal);
      if (upperTonal && (
        (nonAdjCount >= 2 && maxCleanUpper >= 0.20) ||
        (triadSpacedCount >= 3 && maxCleanUpper >= 0.12)
      )) {
        genuineUpperHand = true;
        upperHandGain = Math.min(2.8, Math.max(1.0, Math.pow(globalCleanMax / maxCleanUpper, 0.45)));
      }
    }

    for (let m = loMidi; m <= hiMidi; m++) {
      const a = cleanAmp[m];
      if (a <= p.minNoteAmp) continue;

      // Pure-treble hammer/keybed thump suppression: acoustic treble strikes excite weak
      // low/mid frame resonances (~100-330 Hz, <= E4) that must not pollute treble chroma or steal bass.
      const thumpRatio = midBandsNonTonal ? 0.44 : 0.32;
      if (isPureHigh && m <= 64 && a < highMax * thumpRatio && !(combFlags && combFlags[m])) {
        continue;
      }

      let regW = 1.0;
      let gain = 1.0;

      if (isPureHigh) {
        regW = 1.0;
      } else if (m < 48) {
        regW = p.bassWeight;
      } else if (m >= 83 && genuineUpperHand) {
        regW = 1.0;
        gain = upperHandGain;
      } else if (m > p.rolloffStartMidi) {
        regW = Math.max(p.rolloffFloor, 1.0 - (m - p.rolloffStartMidi) * p.rolloffSlope);
      }

      const aEff = Math.min(1.0, a * gain);
      noteEnergy[m] = Math.pow(aEff, p.compressExp) * regW;
      const rawVal = aEff * absScale * regW;
      const pc = m % 12;
      if (rawVal > rawPcEnergy[pc]) rawPcEnergy[pc] = rawVal;
    }

    const pcMax = new Float32Array(12);
    const pcSum = new Float32Array(12);
    for (let m = loMidi; m <= hiMidi; m++) {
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

    // Two-pass full-compass lowest bass detection (A0..G4 primary, G#4..C8 pure-treble fallback)
    let maxLowMidE = 0;
    const lowMidHi = Math.min(67, hiMidi);
    for (let m = loMidi; m <= lowMidHi; m++) {
      if (noteEnergy[m] > maxLowMidE) maxLowMidE = noteEnergy[m];
    }
    let maxAllE = maxLowMidE;
    for (let m = Math.max(lowMidHi + 1, loMidi); m <= hiMidi; m++) {
      if (noteEnergy[m] > maxAllE) maxAllE = noteEnergy[m];
    }

    let lowestBassPc = -1;
    let lowestBassMidi = -1;
    if (maxLowMidE >= maxAllE * 0.22 && maxLowMidE > 0.1) {
      const bassPeak = maxLowMidE;
      for (let m = loMidi; m <= lowMidHi; m++) {
        const threshRatio = m <= 44 ? p.lowBassThreshRatio : 0.35;
        const directOk = noteEnergy[m] >= bassPeak * threshRatio && (m > 44 || cleanAmp[m] >= 0.08);
        const combOk = Boolean(combFlags && combFlags[m] && noteEnergy[m] >= bassPeak * 0.18);
        const h2Confirmed = m <= 48
          && cleanAmp[m] >= 0.030
          && noteEnergy[m] >= bassPeak * 0.09
          && (m + 12 <= hiMidi)
          && noteEnergy[m + 12] >= bassPeak * 0.35;
        if (directOk || combOk || h2Confirmed) {
          lowestBassPc = m % 12;
          lowestBassMidi = m;
          break;
        }
      }
    } else if (maxAllE > 0.1) {
      for (let m = Math.max(lowMidHi + 1, loMidi); m <= hiMidi; m++) {
        if (noteEnergy[m] >= maxAllE * 0.35 && cleanAmp[m] >= highMax * 0.35) {
          lowestBassPc = m % 12;
          lowestBassMidi = m;
          break;
        }
      }
    }

    // Active MIDI notes within [loMidi, hiMidi] for confirmed piano keyboard highlight
    const activeMidis = new Set();
    if (maxAllE > 0.1) {
      for (let m = loMidi; m <= hiMidi; m++) {
        if (noteEnergy[m] >= maxAllE * 0.32) activeMidis.add(m);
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

  // Composed Stages 2 -> 3 -> 4 entry point (opts = { timeBuf } optional & backwards-compatible)
  function extractChroma(freqDb, sampleRate, fftSize, a4Hz, profileId = 'default', opts = null) {
    const peaks = computeSpectralPeaks(freqDb, sampleRate, fftSize, a4Hz, profileId, opts);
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

    const cleanAmp = attenuateHarmonics(peaks.noteAmp, profileId, peaks);
    const folded = foldChromaAndBass(cleanAmp, peaks.maxDb, profileId, peaks, opts);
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
    const p = resolveProfile(profileId);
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
      this.candidateGlitchGraceMs = config.candidateGlitchGraceMs ?? TIMING_DEFAULTS.CANDIDATE_GLITCH_GRACE_MS;
      this.reset({ clearSticky: true });
    }

    reset({ clearSticky = false } = {}) {
      this.candidateKey = null;
      this.candidateMs = 0;
      this.candidateGlitchMs = 0;
      this.altCandidateKey = null;
      this.altCandidateMs = 0;
      this.confirmed = null;
      this.sustainSupersetChord = null;
      this.glitchMs = 0;
      this.singleNoteMs = 0;
      if (clearSticky) this.lastRecognized = null;
    }

    _clearAltCandidate() {
      this.altCandidateKey = null;
      this.altCandidateMs = 0;
    }

    _clearCandidate() {
      this.candidateKey = null;
      this.candidateMs = 0;
      this.candidateGlitchMs = 0;
      this._clearAltCandidate();
    }

    _isSustainTailSubsetPowerChord(chord) {
      if (!chord || chord.typeId !== '5' || !this.sustainSupersetChord) return false;
      const superSet = this.sustainSupersetChord.pcSet;
      if (!superSet || superSet.size < 3) return false;
      return chord.pitchClasses.every(pc => superSet.has(pc));
    }

    // Track accumulating candidate with brief non-incrementing glitch grace (<= candidateGlitchGraceMs)
    // so 1-2 frame piano unison-string beating dips do not reset candidateMs while genuine transitions
    // switch seamlessly with zero added latency via altCandidate tracking.
    _updateCandidate(validKey, dtMs) {
      const confirmedKey = this.confirmed ? this.confirmed.key : null;

      if (validKey) {
        if (this.candidateKey === validKey) {
          this.candidateMs += dtMs;
          this.candidateGlitchMs = 0;
          this._clearAltCandidate();
          return;
        }
        // If no unconfirmed candidate is active (or candidate was just the currently confirmed chord),
        // begin tracking the new candidate immediately with zero delay.
        if (!this.candidateKey || this.candidateKey === confirmedKey) {
          this.candidateKey = validKey;
          this.candidateMs = dtMs;
          this.candidateGlitchMs = 0;
          this._clearAltCandidate();
          return;
        }
        // Hold existing unconfirmed candidate paused during a brief <= candidateGlitchGraceMs dip
        // while tracking the alternate chord in parallel so a real switch loses 0 ms.
        this.candidateGlitchMs += dtMs;
        if (this.altCandidateKey === validKey) {
          this.altCandidateMs += dtMs;
        } else {
          this.altCandidateKey = validKey;
          this.altCandidateMs = dtMs;
        }
        if (this.candidateGlitchMs > this.candidateGlitchGraceMs) {
          this.candidateKey = this.altCandidateKey;
          this.candidateMs = this.altCandidateMs;
          this.candidateGlitchMs = 0;
          this._clearAltCandidate();
        }
        return;
      }

      // No valid candidate on this frame (low-conf / noise / single-note / suppressed subset tail)
      if (!this.candidateKey || this.candidateKey === confirmedKey) {
        this._clearCandidate();
        return;
      }
      this._clearAltCandidate();
      this.candidateGlitchMs += dtMs;
      if (this.candidateGlitchMs > this.candidateGlitchGraceMs) {
        this._clearCandidate();
      }
    }

    _promote(key, chord, confidence, chromaRes, detection) {
      const bassPc = chromaRes ? chromaRes.lowestBassPc : -1;
      const bassMidi = chromaRes ? chromaRes.lowestBassMidi : -1;
      const activeMidis = chromaRes && chromaRes.activeMidis ? new Set(chromaRes.activeMidis) : new Set();
      this.confirmed = { key, chord, confidence, bassPc, bassMidi, activeMidis, detection };
      this.lastRecognized = { key, chord, confidence, bassPc, bassMidi };
      this.glitchMs = 0;
      if (chord && chord.pitchClasses && chord.pitchClasses.length >= 3) {
        this.sustainSupersetChord = chord;
      } else if (
        this.sustainSupersetChord &&
        chord &&
        chord.pitchClasses &&
        chord.pitchClasses.some(pc => !this.sustainSupersetChord.pcSet.has(pc))
      ) {
        this.sustainSupersetChord = null;
      }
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

    update(detection, chromaRes, { hasLiveAudio, dtMs = 16.67, holdTimeMs = 300, confirmMsOverride = null } = {}) {
      const baseConfirmMs = (typeof confirmMsOverride === 'number' && confirmMsOverride > 0)
        ? confirmMsOverride
        : this.confirmMs;
      const effectiveConfirmMs = Math.min(baseConfirmMs, holdTimeMs);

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

      // Same-strike sustain-tail guard: after a full triad/7th confirms on this strike,
      // prevent its faster-decaying upper 3rd from causing the remaining root+5th tail to
      // confirm as a phantom subset power chord (e.g. G -> G5, A -> A5).
      const suppressedSubsetPower = this._isSustainTailSubsetPowerChord(rawChord);
      const promotableKey = (!suppressedSubsetPower && rawKey && rawConf >= this.confirmMinConfidence)
        ? rawKey
        : null;

      let justConfirmed = false;
      let inGlitchGrace = false;

      if (this.confirmed) {
        if (rawKey === this.confirmed.key && rawConf >= this.sustainMinConfidence) {
          this.candidateKey = rawKey;
          this.candidateMs += dtMs;
          this.candidateGlitchMs = 0;
          this._clearAltCandidate();
          this._promote(rawKey, rawChord, rawConf, chromaRes, detection);
        } else {
          this._updateCandidate(promotableKey, dtMs);
          this.glitchMs += dtMs;
          if (promotableKey && this.candidateKey === promotableKey && this.candidateMs >= effectiveConfirmMs) {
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
        this._updateCandidate(promotableKey, dtMs);
        if (promotableKey && this.candidateKey === promotableKey && this.candidateMs >= effectiveConfirmMs) {
          this._promote(rawKey, rawChord, rawConf, chromaRes, detection);
          justConfirmed = true;
        }
      }

      return this._snapshot(inGlitchGrace, justConfirmed, effectiveConfirmMs);
    }
  }

  const ChordDSP = Object.assign({}, Theory, Frontend, {
    TIMING_DEFAULTS,
    PIANO_PROFILES,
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
