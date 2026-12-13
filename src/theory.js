(function (rootScope) {
  'use strict';

  // ===========================================================================
  // MUSIC THEORY, CHORD PARSER, CATALOG & VOICING HELPERS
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
    'B': 11, 'CB': 11,
  };

  const CHORD_TYPES = [
    { id: '',     label: '',     desc: 'Major',           intervals: [0, 4, 7],     parsimony: 0.000 },
    { id: 'm',    label: 'm',    desc: 'Minor',           intervals: [0, 3, 7],     parsimony: 0.000 },
    { id: '7',    label: '7',    desc: 'Dominant 7th',    intervals: [0, 4, 7, 10], parsimony: 0.012 },
    { id: 'maj7', label: 'maj7', desc: 'Major 7th',       intervals: [0, 4, 7, 11], parsimony: 0.012 },
    { id: 'm7',   label: 'm7',   desc: 'Minor 7th',       intervals: [0, 3, 7, 10], parsimony: 0.012 },
    { id: 'sus4', label: 'sus4', desc: 'Suspended 4th',   intervals: [0, 5, 7],     parsimony: 0.018 },
    { id: 'sus2', label: 'sus2', desc: 'Suspended 2nd',   intervals: [0, 2, 7],     parsimony: 0.018 },
    { id: 'dim',  label: 'dim',  desc: 'Diminished',      intervals: [0, 3, 6],     parsimony: 0.018 },
    { id: 'aug',  label: 'aug',  desc: 'Augmented',       intervals: [0, 4, 8],     parsimony: 0.022 },
    { id: 'dim7', label: 'dim7', desc: 'Diminished 7th',  intervals: [0, 3, 6, 9],  parsimony: 0.022 },
    { id: 'm7b5', label: 'm7b5', desc: 'Half-Diminished', intervals: [0, 3, 6, 10], parsimony: 0.022 },
    { id: 'add9', label: 'add9', desc: 'Major Add 9',     intervals: [0, 4, 7, 2],  parsimony: 0.028 },
    { id: '6',    label: '6',    desc: 'Major 6th',       intervals: [0, 4, 7, 9],  parsimony: 0.032 },
    { id: 'm6',   label: 'm6',   desc: 'Minor 6th',       intervals: [0, 3, 7, 9],  parsimony: 0.032 },
    { id: '5',    label: '5',    desc: 'Power Chord',     intervals: [0, 7],        parsimony: 0.045 },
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

  function formatPc(pc, preferFlats) {
    return preferFlats ? FLAT_NAMES[pc] : SHARP_NAMES[pc];
  }

  function midiOctave(midi) {
    return Math.floor(midi / 12) - 1;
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

  const ChordTheory = {
    SHARP_NAMES,
    CATALOG,
    PRESETS,
    formatPc,
    midiOctave,
    parseChordToken,
    parseSequenceString,
    getSuggestedPianoMidis,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ChordTheory;
  }
  if (rootScope) {
    rootScope.ChordTheory = ChordTheory;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
