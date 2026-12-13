(function (rootScope) {
  'use strict';

  // ===========================================================================
  // 1. MUSIC THEORY, CHORD PARSER & CATALOG
  // ===========================================================================
  const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FLAT_NAMES  = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

  const NOTE_TO_PC = {
    'C': 0, 'B#': 0,
    'C#': 1, 'DB': 1,
    'D': 2,
    'D#': 3, 'EB': 3,
    'E': 4, 'FB': 4,
    'F': 5, 'E#': 5,
    'F#': 6, 'GB': 6,
    'G': 7,
    'G#': 8, 'AB': 8,
    'A': 9,
    'A#': 10, 'BB': 10,
    'B': 11, 'CB': 11
  };

  const CHORD_TYPES = [
    { id: '',     label: '',     desc: 'Major',            intervals: [0, 4, 7],     parsimony: 0.000 },
    { id: 'm',    label: 'm',    desc: 'Minor',            intervals: [0, 3, 7],     parsimony: 0.000 },
    { id: '7',    label: '7',    desc: 'Dominant 7th',     intervals: [0, 4, 7, 10], parsimony: 0.012 },
    { id: 'maj7', label: 'maj7', desc: 'Major 7th',        intervals: [0, 4, 7, 11], parsimony: 0.012 },
    { id: 'm7',   label: 'm7',   desc: 'Minor 7th',        intervals: [0, 3, 7, 10], parsimony: 0.012 },
    { id: 'sus4', label: 'sus4', desc: 'Suspended 4th',    intervals: [0, 5, 7],     parsimony: 0.018 },
    { id: 'sus2', label: 'sus2', desc: 'Suspended 2nd',    intervals: [0, 2, 7],     parsimony: 0.018 },
    { id: 'dim',  label: 'dim',  desc: 'Diminished',       intervals: [0, 3, 6],     parsimony: 0.018 },
    { id: 'aug',  label: 'aug',  desc: 'Augmented',        intervals: [0, 4, 8],     parsimony: 0.022 },
    { id: 'dim7', label: 'dim7', desc: 'Diminished 7th',   intervals: [0, 3, 6, 9],  parsimony: 0.022 },
    { id: 'm7b5', label: 'm7b5', desc: 'Half-Diminished',  intervals: [0, 3, 6, 10], parsimony: 0.022 },
    { id: 'add9', label: 'add9', desc: 'Major Add 9',      intervals: [0, 4, 7, 2],  parsimony: 0.028 },
    { id: '6',    label: '6',    desc: 'Major 6th',        intervals: [0, 4, 7, 9],  parsimony: 0.032 },
    { id: 'm6',   label: 'm6',   desc: 'Minor 6th',        intervals: [0, 3, 7, 9],  parsimony: 0.032 },
    { id: '5',    label: '5',    desc: 'Power Chord',      intervals: [0, 7],        parsimony: 0.045 },
  ];

  const QUALITY_ALIASES = {
    '': '', 'maj': '', 'major': '', 'M': '',
    'm': 'm', 'min': 'm', 'minor': 'm', '-': 'm',
    '7': '7', 'dom7': '7',
    'maj7': 'maj7', 'M7': 'maj7', 'Δ7': 'maj7', 'Δ': 'maj7',
    'm7': 'm7', 'min7': 'm7', '-7': 'm7',
    'sus4': 'sus4', 'sus': 'sus4',
    'sus2': 'sus2',
    'dim': 'dim', '°': 'dim', 'o': 'dim',
    'dim7': 'dim7', '°7': 'dim7', 'o7': 'dim7',
    'm7b5': 'm7b5', 'ø': 'm7b5', 'ø7': 'm7b5', 'min7b5': 'm7b5',
    'aug': 'aug', '+': 'aug',
    'add9': 'add9', 'add2': 'add9',
    '6': '6', 'maj6': '6',
    'm6': 'm6', 'min6': 'm6',
    '5': '5',
  };

  const CHORD_TYPE_MAP = new Map(CHORD_TYPES.map(t => [t.id, t]));

  const CATALOG = [];
  for (let root = 0; root < 12; root++) {
    for (const type of CHORD_TYPES) {
      const pitchClasses = type.intervals.map(i => (root + i) % 12);
      const pcSet = new Set(pitchClasses);
      const template = new Float32Array(12);
      for (let idx = 0; idx < pitchClasses.length; idx++) {
        template[pitchClasses[idx]] = idx === 0 ? 1.08 : 1.0;
      }
      let norm = 0;
      for (let i = 0; i < 12; i++) norm += template[i] * template[i];
      norm = Math.sqrt(norm);
      for (let i = 0; i < 12; i++) template[i] /= norm;

      CATALOG.push({
        key: `${root}:${type.id}`,
        root,
        typeId: type.id,
        label: type.label,
        desc: type.desc,
        intervals: type.intervals,
        pitchClasses,
        pcSet,
        template,
        parsimony: type.parsimony,
      });
    }
  }

  const PRESETS = [
    { id: 'pop-c',    name: 'Pop (I–V–vi–IV)',   seq: 'C G Am F' },
    { id: 'canon-c',  name: 'Canon in C (8)',    seq: 'C G Am Em F C F G' },
    { id: 'doowop',   name: '50s Doo-Wop',       seq: 'C Am F G' },
    { id: 'jazz-c',   name: 'Jazz ii–V–I (C)',   seq: 'Dm7 G7 Cmaj7' },
    { id: 'jazz-bb',  name: 'Jazz ii–V–I (Bb)',  seq: 'Cm7 F7 Bbmaj7' },
    { id: 'minor-a',  name: 'Minor Ballad (Am)', seq: 'Am F C G' },
    { id: 'circle',   name: 'Circle of 5ths',    seq: 'C F Bdim Em Am Dm G C' },
    { id: 'blues-c',  name: 'Piano Blues (C)',   seq: 'C7 F7 C7 G7 F7 C7' },
    { id: 'slash',    name: 'Slash Bass Walk',   seq: 'C G/B Am G F C/E Dm7 G7' },
    { id: 'pop-g',    name: 'Pop (Key of G)',    seq: 'G D Em C' },
    { id: 'sus-res',  name: 'Sus Resolutions',   seq: 'Csus4 C Gsus4 G Dsus2 D Am' },
  ];

  // ===========================================================================
  // 2. PIANO ACOUSTIC PROFILES (Default & Yamaha Clavinova CLP-845)
  // ===========================================================================
  const PIANO_PROFILES = {
    default: {
      id: 'default',
      label: 'Default Piano',
      shortLabel: 'Default',
      minFreqHz: 60,
      maxFreqHz: 2600,
      dynamicRangeDb: 40,
      maxDevSemitones: 0.42,
      harmGate: 0.06,
      h2Assist: 0,
      h2Sub: 0,
      h3SubMid: 0.48,
      h3SubUpper: 0.48,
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
      maxDevSemitones: 0.33,
      harmGate: 0.04,
      h2Assist: 1.25,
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

  function formatPc(pc, preferFlats) {
    return preferFlats ? FLAT_NAMES[pc] : SHARP_NAMES[pc];
  }

  function parseChordToken(rawToken) {
    const token = rawToken.trim();
    if (!token) return null;
    const m = token.match(/^([A-Ga-g])([#b]?)(.*?)(?:\/([A-Ga-g][#b]?))?$/);
    if (!m) return null;
    const rootStr = m[1].toUpperCase() + m[2];
    const rootPc = NOTE_TO_PC[rootStr.toUpperCase()];
    if (rootPc === undefined) return null;

    const rawQual = m[3] || '';
    const mappedTypeId = QUALITY_ALIASES[rawQual] !== undefined
      ? QUALITY_ALIASES[rawQual]
      : QUALITY_ALIASES[rawQual.toLowerCase()];
    if (mappedTypeId === undefined) return null;

    let slashBassPc = null;
    let slashLabel = '';
    let bStr = '';
    if (m[4]) {
      bStr = m[4][0].toUpperCase() + (m[4][1] || '');
      const bPc = NOTE_TO_PC[bStr.toUpperCase()];
      if (bPc === undefined) return null;
      slashBassPc = bPc;
      slashLabel = '/' + bStr;
    }

    const type = CHORD_TYPE_MAP.get(mappedTypeId);
    const preferFlats = m[2] === 'b' || bStr.includes('b');
    const displayName = rootStr + type.label + slashLabel;

    const pitchClasses = type.intervals.map(i => (rootPc + i) % 12);
    const pcSet = new Set(pitchClasses);
    if (slashBassPc !== null) pcSet.add(slashBassPc);

    return {
      displayName,
      root: rootPc,
      typeId: type.id,
      desc: `${rootStr} ${type.desc}${slashBassPc !== null ? ` (over ${bStr})` : ''}`,
      intervals: type.intervals,
      pitchClasses,
      pcSet,
      slashBassPc,
      preferFlats,
    };
  }

  function parseSequenceString(str) {
    const cleaned = str.replace(/[→➔➜>|,;]+/g, ' ').trim();
    if (!cleaned) return { chords: [], invalid: ['Enter at least one chord (e.g. C G Am F).'] };
    const tokens = cleaned.split(/\s+/);
    const chords = [];
    const invalid = [];
    for (const tok of tokens) {
      const parsed = parseChordToken(tok);
      if (parsed) chords.push(parsed);
      else invalid.push(tok);
    }
    return { chords, invalid };
  }

  // Build suggested MIDI voicing on our C3 (48) .. E5 (76) piano keyboard
  function getSuggestedPianoMidis(chord, inversion = 0) {
    const baseRoot = 60 + chord.root;
    let notes = chord.intervals.map(iv => baseRoot + iv);
    if (notes[0] >= 67) notes = notes.map(n => n - 12);
    const inv = inversion % notes.length;
    for (let i = 0; i < inv; i++) {
      notes.push(notes.shift() + 12);
    }
    while (notes[notes.length - 1] > 76) notes = notes.map(n => n - 12);
    while (notes[0] < 48) notes = notes.map(n => n + 12);

    let bassMidi = null;
    if (chord.slashBassPc !== null) {
      bassMidi = 48 + chord.slashBassPc;
      if (bassMidi >= notes[0]) {
        const shiftedUp = notes.map(n => n + 12);
        if (shiftedUp[shiftedUp.length - 1] <= 76 && bassMidi < shiftedUp[0]) {
          notes = shiftedUp;
        } else {
          notes = notes.map(n => (n <= bassMidi ? n + 12 : n)).sort((a, b) => a - b);
        }
      }
      notes = [bassMidi, ...notes.filter(n => n !== bassMidi)];
    }
    return { midis: notes, bassMidi };
  }

  // ===========================================================================
  // 3. REAL-TIME DSP CHORD RECOGNITION ENGINE
  //    Parabolic FFT Spectral Peak Picking + MIDI Overtone/VRM Attenuation
  // ===========================================================================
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

  function extractChroma(freqDb, sampleRate, fftSize, a4Hz, profileId = 'default') {
    const p = PIANO_PROFILES[profileId] || PIANO_PROFILES.default;
    const binHz = sampleRate / fftSize;
    const minBin = Math.max(2, Math.floor(p.minFreqHz / binHz));
    const maxBin = Math.min(freqDb.length - 2, Math.ceil(p.maxFreqHz / binHz));

    let maxDb = -120;
    let sumDb = 0;
    let binCount = 0;
    for (let k = minBin; k <= maxBin; k++) {
      const v = freqDb[k];
      if (v > maxDb) maxDb = v;
      sumDb += Math.max(-100, v);
      binCount++;
    }

    // Spectral tonality / crest gate: reject broadband room noise, clunks & speech
    const crestDb = binCount > 0 ? maxDb - sumDb / binCount : 0;
    if (maxDb > -65 && crestDb < 17.5) {
      return {
        chroma: new Float32Array(12),
        chromaL2: new Float32Array(12),
        rawPcEnergy: new Float32Array(12),
        lowestBassPc: -1,
        lowestBassMidi: -1,
        activeMidis: new Set(),
        maxDb,
        isNoise: true,
      };
    }

    const floorDb = Math.max(-92, maxDb - p.dynamicRangeDb);
    const MIN_MIDI = 36; // C2
    const MAX_MIDI = 96; // C7
    const noteAmp = new Float32Array(MAX_MIDI + 1);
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

    // MIDI-level harmonic & VRM sympathetic resonance de-emphasis
    // (reads pre-subtraction noteAmp for H2 strike-point dip assist and H3 protection)
    const cleanAmp = new Float32Array(noteAmp);
    for (let m = MIN_MIDI; m <= 76; m++) {
      const f0 = cleanAmp[m];
      if (f0 < p.harmGate) continue;

      const h2 = m + 12 <= MAX_MIDI ? noteAmp[m + 12] : 0;
      const src = (p.h2Assist > 0 && h2 > f0)
        ? Math.min(Math.max(f0, h2 * p.h2Assist), Math.max(f0, 0.50))
        : f0;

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

    // Power compression + register weighting + unnormalized raw per-PC energy for onset tracking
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

    // Fold across octaves using max + octaveRestWeight * rest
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
    let l2 = 0;
    if (maxChroma > 1e-6) {
      for (let pc = 0; pc < 12; pc++) {
        chromaNorm[pc] = chroma[pc] / maxChroma;
        l2 += chroma[pc] * chroma[pc];
      }
      l2 = Math.sqrt(l2);
      for (let pc = 0; pc < 12; pc++) chromaL2[pc] = chroma[pc] / l2;
    }

    // Lowest genuine bass fundamental (C2..G4)
    let bassPeak = 0;
    for (let m = MIN_MIDI; m <= 67; m++) {
      if (noteEnergy[m] > bassPeak) bassPeak = noteEnergy[m];
    }
    let lowestBassPc = -1;
    let lowestBassMidi = -1;
    if (bassPeak > 0.1) {
      for (let m = MIN_MIDI; m <= 67; m++) {
        const threshRatio = m <= 44 ? p.lowBassThreshRatio : 0.35;
        if (noteEnergy[m] >= bassPeak * threshRatio) {
          lowestBassPc = m % 12;
          lowestBassMidi = m;
          break;
        }
      }
    }

    // Active MIDI notes for live piano keyboard highlight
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
    if (!detected || !detected.best || detected.confidence < 0.44) return { match: false, reason: 'low_conf' };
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
  // 4. BLOCK-CHORD ONSET SYNCHRONY TRACKER (UNNORMALIZED PER-PC ENERGY)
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
          tr.attackLockUntilMs[pc] = nowMs + 220;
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
            tr.attackLockUntilMs[pc] = nowMs + 220;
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

  function checkBlockSynchrony(tr, pitchClasses, blockWindowMs = 165, prevBlockChord = null) {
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

  const ChordDSP = {
    SHARP_NAMES,
    FLAT_NAMES,
    NOTE_TO_PC,
    CHORD_TYPES,
    QUALITY_ALIASES,
    CHORD_TYPE_MAP,
    CATALOG,
    PRESETS,
    PIANO_PROFILES,
    formatPc,
    parseChordToken,
    parseSequenceString,
    getSuggestedPianoMidis,
    chooseFftSize,
    computeWindowRms,
    extractChroma,
    detectChordFromChroma,
    chordMatchesTarget,
    createOnsetTracker,
    resetOnsetTracker,
    updateOnsetTracker,
    checkBlockSynchrony,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ChordDSP;
  }
  if (rootScope) {
    rootScope.ChordDSP = ChordDSP;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
