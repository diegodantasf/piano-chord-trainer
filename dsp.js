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
    { id: '',     label: '',     desc: 'Major',            intervals: [0, 4, 7],     family: 'maj', parsimony: 0.000 },
    { id: 'm',    label: 'm',    desc: 'Minor',            intervals: [0, 3, 7],     family: 'min', parsimony: 0.000 },
    { id: '7',    label: '7',    desc: 'Dominant 7th',     intervals: [0, 4, 7, 10], family: 'maj', parsimony: 0.012 },
    { id: 'maj7', label: 'maj7', desc: 'Major 7th',        intervals: [0, 4, 7, 11], family: 'maj', parsimony: 0.012 },
    { id: 'm7',   label: 'm7',   desc: 'Minor 7th',        intervals: [0, 3, 7, 10], family: 'min', parsimony: 0.012 },
    { id: 'sus4', label: 'sus4', desc: 'Suspended 4th',    intervals: [0, 5, 7],     family: 'sus', parsimony: 0.018 },
    { id: 'sus2', label: 'sus2', desc: 'Suspended 2nd',    intervals: [0, 2, 7],     family: 'sus', parsimony: 0.018 },
    { id: 'dim',  label: 'dim',  desc: 'Diminished',       intervals: [0, 3, 6],     family: 'dim', parsimony: 0.018 },
    { id: 'aug',  label: 'aug',  desc: 'Augmented',        intervals: [0, 4, 8],     family: 'aug', parsimony: 0.022 },
    { id: 'dim7', label: 'dim7', desc: 'Diminished 7th',   intervals: [0, 3, 6, 9],  family: 'dim', parsimony: 0.022 },
    { id: 'm7b5', label: 'm7b5', desc: 'Half-Diminished',  intervals: [0, 3, 6, 10], family: 'dim', parsimony: 0.022 },
    { id: 'add9', label: 'add9', desc: 'Major Add 9',      intervals: [0, 4, 7, 2],  family: 'maj', parsimony: 0.028 },
    { id: '6',    label: '6',    desc: 'Major 6th',        intervals: [0, 4, 7, 9],  family: 'maj', parsimony: 0.032 },
    { id: 'm6',   label: 'm6',   desc: 'Minor 6th',        intervals: [0, 3, 7, 9],  family: 'min', parsimony: 0.032 },
    { id: '5',    label: '5',    desc: 'Power Chord',      intervals: [0, 7],        family: 'pow', parsimony: 0.045 },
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
        family: type.family,
        intervals: type.intervals,
        pitchClasses,
        pcSet,
        template,
        parsimony: type.parsimony,
      });
    }
  }

  const PRESETS = [
    { id: 'pop-c',    name: 'Pop Classics (I–V–vi–IV in C)',     seq: 'C G Am F' },
    { id: 'canon-c',  name: 'Canon in C (8 Chords)',             seq: 'C G Am Em F C F G' },
    { id: 'doowop',   name: '50s Ballad (I–vi–IV–V)',            seq: 'C Am F G' },
    { id: 'jazz-c',   name: 'Jazz ii–V–I (Key of C)',            seq: 'Dm7 G7 Cmaj7' },
    { id: 'jazz-bb',  name: 'Jazz ii–V–I (Key of Bb)',           seq: 'Cm7 F7 Bbmaj7' },
    { id: 'minor-a',  name: 'Emotional Minor (Am)',              seq: 'Am F C G' },
    { id: 'circle',   name: 'Diatonic Circle of 5ths (C)',       seq: 'C F Bdim Em Am Dm G C' },
    { id: 'blues-c',  name: 'Piano Blues Turnaround (C)',        seq: 'C7 F7 C7 G7 F7 C7' },
    { id: 'slash',    name: 'Descending Bass Walk (Slash)',      seq: 'C G/B Am G F C/E Dm7 G7' },
    { id: 'pop-g',    name: 'Pop Classics (Key of G)',           seq: 'G D Em C' },
    { id: 'sus-res',  name: 'Suspension Resolutions',            seq: 'Csus4 C Gsus4 G Dsus2 D Am' },
  ];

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
    if (m[4]) {
      const bStr = m[4][0].toUpperCase() + (m[4][1] || '');
      const bPc = NOTE_TO_PC[bStr.toUpperCase()];
      if (bPc === undefined) return null;
      slashBassPc = bPc;
      slashLabel = '/' + bStr;
    }

    const type = CHORD_TYPE_MAP.get(mappedTypeId);
    const preferFlats = m[2] === 'b' || (m[4] && m[4].includes('b'));
    const displayRoot = m[1].toUpperCase() + m[2];
    const displayName = displayRoot + type.label + slashLabel;

    const pitchClasses = type.intervals.map(i => (rootPc + i) % 12);
    const pcSet = new Set(pitchClasses);
    if (slashBassPc !== null) pcSet.add(slashBassPc);

    return {
      raw: token,
      displayName,
      root: rootPc,
      typeId: type.id,
      desc: `${displayRoot} ${type.desc}${slashBassPc !== null ? ` (over ${m[4][0].toUpperCase() + (m[4][1] || '')})` : ''}`,
      family: type.family,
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
    // Base octave: place right-hand chord around C4 (60) for comfortable reading
    const baseRoot = 60 + chord.root;
    let notes = chord.intervals.map(iv => baseRoot + iv);
    // Keep notes comfortably centered on keyboard (C3=48..E5=76)
    if (notes[0] >= 67) notes = notes.map(n => n - 12);
    // Apply inversion rotation
    const inv = inversion % notes.length;
    for (let i = 0; i < inv; i++) {
      notes.push(notes.shift() + 12);
    }
    while (notes[notes.length - 1] > 76) notes = notes.map(n => n - 12);
    while (notes[0] < 48) notes = notes.map(n => n + 12);

    // Add explicit left-hand bass note if slash chord, ensuring bassMidi is strictly lowest
    let bassMidi = null;
    if (chord.slashBassPc !== null) {
      bassMidi = 48 + chord.slashBassPc; // C3..B3 (48..59)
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
  // 2. REAL-TIME DSP CHORD RECOGNITION ENGINE
  //    Parabolic FFT Spectral Peak Picking + MIDI Overtone Attenuation
  // ===========================================================================
  function chooseFftSize(sampleRate) {
    // At <= 24 kHz (e.g. 16 kHz Bluetooth SCO mic), 8192 avoids >1s FFT lag while keeping ~2 Hz bins.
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

  function extractChroma(freqDb, sampleRate, fftSize, a4Hz) {
    const binHz = sampleRate / fftSize;
    const minBin = Math.max(2, Math.floor(60 / binHz));
    const maxBin = Math.min(freqDb.length - 2, Math.ceil(2600 / binHz));

    let maxDb = -120;
    for (let k = minBin; k <= maxBin; k++) {
      if (freqDb[k] > maxDb) maxDb = freqDb[k];
    }
    const floorDb = Math.max(-92, maxDb - 40);

    const MIN_MIDI = 36; // C2
    const MAX_MIDI = 96; // C7
    const noteAmp = new Float32Array(MAX_MIDI + 1);

    for (let k = minBin; k <= maxBin; k++) {
      const beta = freqDb[k];
      if (beta <= floorDb) continue;
      const alpha = freqDb[k - 1];
      const gamma = freqDb[k + 1];
      if (beta > alpha && beta >= gamma) {
        const denom = alpha - 2 * beta + gamma;
        let p = denom !== 0 ? (0.5 * (alpha - gamma)) / denom : 0;
        if (p < -0.5) p = -0.5;
        if (p > 0.5) p = 0.5;

        const exactFreq = (k + p) * binHz;
        const peakDb = beta - 0.25 * (alpha - gamma) * p;
        const midiFloat = 69 + 12 * Math.log2(exactFreq / a4Hz);
        const midi = Math.round(midiFloat);
        if (midi < MIN_MIDI || midi > MAX_MIDI) continue;

        const dev = Math.abs(midiFloat - midi);
        if (dev > 0.42) continue;

        const tuneW = Math.cos((Math.PI * dev) / 0.84);
        const relLinear = Math.pow(10, (peakDb - maxDb) / 20);
        const val = relLinear * tuneW * tuneW;
        if (val > noteAmp[midi]) noteAmp[midi] = val;
      }
    }

    // MIDI-level harmonic de-emphasis (attenuates 3rd, 5th, 6th, 7th overtones of lower fundamentals)
    const cleanAmp = new Float32Array(noteAmp);
    for (let m = MIN_MIDI; m <= 76; m++) {
      const f0 = cleanAmp[m];
      if (f0 < 0.06) continue;
      if (m + 19 <= MAX_MIDI) cleanAmp[m + 19] = Math.max(0, cleanAmp[m + 19] - f0 * 0.48);
      if (m + 28 <= MAX_MIDI) cleanAmp[m + 28] = Math.max(0, cleanAmp[m + 28] - f0 * 0.22);
      if (m + 31 <= MAX_MIDI) cleanAmp[m + 31] = Math.max(0, cleanAmp[m + 31] - f0 * 0.16);
      if (m + 34 <= MAX_MIDI) cleanAmp[m + 34] = Math.max(0, cleanAmp[m + 34] - f0 * 0.12);
    }

    // Power compression preserves softer chord tones while keeping noise low
    const noteEnergy = new Float32Array(MAX_MIDI + 1);
    for (let m = MIN_MIDI; m <= 88; m++) {
      const a = cleanAmp[m];
      if (a > 0.025) {
        let octW = 1.0;
        if (m > 79) octW = Math.max(0.30, 1.0 - (m - 79) * 0.08);
        noteEnergy[m] = Math.pow(a, 0.72) * octW;
      }
    }

    // Fold across octaves using max + 0.25 * rest
    const pcMax = new Float32Array(12);
    const pcSum = new Float32Array(12);
    for (let m = MIN_MIDI; m <= 88; m++) {
      const e = noteEnergy[m];
      if (e <= 0) continue;
      const pc = m % 12;
      pcSum[pc] += e;
      if (e > pcMax[pc]) pcMax[pc] = e;
    }

    const chroma = new Float32Array(12);
    let maxChroma = 0;
    for (let pc = 0; pc < 12; pc++) {
      chroma[pc] = pcMax[pc] + 0.25 * (pcSum[pc] - pcMax[pc]);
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
        if (noteEnergy[m] >= bassPeak * 0.35) {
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

    return { chroma: chromaNorm, chromaL2, lowestBassPc, lowestBassMidi, activeMidis, maxDb };
  }

  function detectChordFromChroma(chromaRes) {
    const { chroma, chromaL2, lowestBassPc } = chromaRes;

    let activeCount = 0;
    for (let pc = 0; pc < 12; pc++) if (chroma[pc] >= 0.22) activeCount++;
    if (activeCount < 2) {
      return { best: null, second: null, confidence: 0, isSingleNote: activeCount === 1 };
    }

    let best = null;
    let second = null;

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
      const completeness = 0.62 * minTone + 0.38 * avgTone;

      let outSq = 0;
      let totalE = 0;
      for (let pc = 0; pc < 12; pc++) {
        totalE += chroma[pc];
        if (!chord.pcSet.has(pc)) {
          const excess = Math.max(0, chroma[pc] - 0.12);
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

      const score =
        0.54 * cos +
        0.34 * completeness -
        0.34 * outPenalty +
        bassBonus -
        chord.parsimony -
        powerPenalty;

      const entry = { chord, score, minTone };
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

    return { best, second, confidence, isSingleNote: false };
  }

  function chordMatchesTarget(detected, target, lowestBassPc, strictness, enforceSlash) {
    if (!detected || !detected.best || detected.confidence < 0.44) return { match: false, reason: 'low_conf' };
    const det = detected.best.chord;

    // Symmetric chords (aug and dim7 share identical pitch-class sets across roots)
    const samePitchSet =
      det.pitchClasses.length === target.pitchClasses.length &&
      det.pitchClasses.every(pc => target.pcSet.has(pc));

    let qualityMatch = false;
    if (det.root === target.root && det.typeId === target.typeId) {
      qualityMatch = true;
    } else if ((target.typeId === 'aug' || target.typeId === 'dim7') && samePitchSet) {
      qualityMatch = true;
    } else if (strictness === 'relaxed') {
      // Allow major/minor extensions (e.g. G7 or Gmaj7 satisfies G; Am7 satisfies Am)
      if (det.root === target.root && target.typeId === '' && (det.typeId === '7' || det.typeId === 'maj7' || det.typeId === 'add9' || det.typeId === '6')) {
        qualityMatch = true;
      } else if (det.root === target.root && target.typeId === 'm' && (det.typeId === 'm7' || det.typeId === 'm6')) {
        qualityMatch = true;
      }
    }

    if (!qualityMatch) return { match: false, reason: 'wrong_chord' };

    // Check slash bass note if required
    if (target.slashBassPc !== null && enforceSlash) {
      if (lowestBassPc !== -1 && lowestBassPc !== target.slashBassPc) {
        return { match: false, reason: 'wrong_bass' };
      }
    }

    return { match: true, reason: 'ok' };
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
    formatPc,
    parseChordToken,
    parseSequenceString,
    getSuggestedPianoMidis,
    chooseFftSize,
    computeWindowRms,
    extractChroma,
    detectChordFromChroma,
    chordMatchesTarget,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ChordDSP;
  }
  if (rootScope) {
    rootScope.ChordDSP = ChordDSP;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
