import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ChordTheory = require('../../src/theory.js');

const {
  SHARP_NAMES,
  CATALOG,
  PRESETS,
  formatPc,
  midiOctave,
  parseChordToken,
  parseSequenceString,
  getSuggestedPianoMidis,
} = ChordTheory;

describe('ChordTheory: formatPc & midiOctave', () => {
  it('formats all 12 pitch classes with sharps and flats', () => {
    const expectedSharps = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const expectedFlats = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
    for (let pc = 0; pc < 12; pc++) {
      assert.equal(formatPc(pc, false), expectedSharps[pc]);
      assert.equal(formatPc(pc, true), expectedFlats[pc]);
    }
    assert.deepEqual(SHARP_NAMES, expectedSharps);
  });

  it('computes scientific pitch octave from MIDI note numbers', () => {
    assert.equal(midiOctave(0), -1);
    assert.equal(midiOctave(12), 0);
    assert.equal(midiOctave(36), 2); // C2
    assert.equal(midiOctave(47), 2); // B2
    assert.equal(midiOctave(48), 3); // C3
    assert.equal(midiOctave(60), 4); // C4 (middle C)
    assert.equal(midiOctave(69), 4); // A4
    assert.equal(midiOctave(72), 5); // C5
    assert.equal(midiOctave(96), 7); // C7
  });
});

describe('ChordTheory: CATALOG', () => {
  it('contains exactly 12 roots x 15 chord types = 180 unique chords', () => {
    assert.equal(CATALOG.length, 180);
    const keys = new Set(CATALOG.map(c => c.key));
    assert.equal(keys.size, 180);

    for (let root = 0; root < 12; root++) {
      const forRoot = CATALOG.filter(c => c.root === root);
      assert.equal(forRoot.length, 15, `expected 15 qualities for root ${root}`);
    }
  });

  it('builds unit-L2-normalized Float32Array templates with 1.08 root emphasis', () => {
    for (const entry of CATALOG) {
      assert.ok(entry.template instanceof Float32Array);
      assert.equal(entry.template.length, 12);
      assert.equal(entry.key, `${entry.root}:${entry.typeId}`);
      assert.ok(entry.parsimony >= 0);

      let normSq = 0;
      for (let pc = 0; pc < 12; pc++) {
        normSq += entry.template[pc] * entry.template[pc];
        if (entry.pcSet.has(pc)) {
          assert.ok(entry.template[pc] > 0, `${entry.key} missing pc ${pc}`);
        } else {
          assert.equal(entry.template[pc], 0, `${entry.key} non-zero outside chord at pc ${pc}`);
        }
      }
      assert.ok(Math.abs(Math.sqrt(normSq) - 1.0) < 1e-5, `${entry.key} template not unit norm`);

      const rootWeight = entry.template[entry.root];
      for (const pc of entry.pitchClasses.slice(1)) {
        const ratio = rootWeight / entry.template[pc];
        assert.ok(Math.abs(ratio - 1.08) < 1e-5, `${entry.key} root weight ratio=${ratio}`);
      }
    }
  });
});

describe('ChordTheory: parseChordToken', () => {
  it('parses all 15 canonical chord qualities on root C', () => {
    const cases = [
      ['C',     '',     [0, 4, 7],     'C Major'],
      ['Cm',    'm',    [0, 3, 7],     'C Minor'],
      ['C7',    '7',    [0, 4, 7, 10], 'C Dominant 7th'],
      ['Cmaj7', 'maj7', [0, 4, 7, 11], 'C Major 7th'],
      ['Cm7',   'm7',   [0, 3, 7, 10], 'C Minor 7th'],
      ['Csus4', 'sus4', [0, 5, 7],     'C Suspended 4th'],
      ['Csus2', 'sus2', [0, 2, 7],     'C Suspended 2nd'],
      ['Cdim',  'dim',  [0, 3, 6],     'C Diminished'],
      ['Caug',  'aug',  [0, 4, 8],     'C Augmented'],
      ['Cdim7', 'dim7', [0, 3, 6, 9],  'C Diminished 7th'],
      ['Cm7b5', 'm7b5', [0, 3, 6, 10], 'C Half-Diminished'],
      ['Cadd9', 'add9', [0, 4, 7, 2],  'C Major Add 9'],
      ['C6',    '6',    [0, 4, 7, 9],  'C Major 6th'],
      ['Cm6',   'm6',   [0, 3, 7, 9],  'C Minor 6th'],
      ['C5',    '5',    [0, 7],        'C Power Chord'],
    ];

    for (const [token, expectedTypeId, expectedPcs, expectedDesc] of cases) {
      const parsed = parseChordToken(token);
      assert.ok(parsed, `failed to parse ${token}`);
      assert.equal(parsed.root, 0);
      assert.equal(parsed.typeId, expectedTypeId);
      assert.equal(parsed.displayName, token);
      assert.equal(parsed.desc, expectedDesc);
      assert.deepEqual(parsed.pitchClasses, expectedPcs);
      assert.deepEqual(Array.from(parsed.pcSet).sort((a, b) => a - b), [...expectedPcs].sort((a, b) => a - b));
      assert.equal(parsed.slashBassPc, null);
      assert.equal(parsed.preferFlats, false);
    }
  });

  it('resolves all quality aliases and preserves M vs m case distinction', () => {
    const aliasPairs = [
      ['Cmaj',    '',     'C'],
      ['Cmajor',  '',     'C'],
      ['CM',      '',     'C'],
      ['Cmin',    'm',    'Cm'],
      ['Cminor',  'm',    'Cm'],
      ['C-',      'm',    'Cm'],
      ['Cdom7',   '7',    'C7'],
      ['CM7',     'maj7', 'Cmaj7'],
      ['CΔ7',     'maj7', 'Cmaj7'],
      ['CΔ',      'maj7', 'Cmaj7'],
      ['Cmin7',   'm7',   'Cm7'],
      ['C-7',     'm7',   'Cm7'],
      ['Csus',    'sus4', 'Csus4'],
      ['C°',      'dim',  'Cdim'],
      ['Co',      'dim',  'Cdim'],
      ['C°7',     'dim7', 'Cdim7'],
      ['Co7',     'dim7', 'Cdim7'],
      ['Cø',      'm7b5', 'Cm7b5'],
      ['Cø7',     'm7b5', 'Cm7b5'],
      ['Cmin7b5', 'm7b5', 'Cm7b5'],
      ['C+',      'aug',  'Caug'],
      ['Cadd2',   'add9', 'Cadd9'],
      ['Cmaj6',   '6',    'C6'],
      ['Cmin6',   'm6',   'Cm6'],
      // Lowercase root & case-insensitive multi-char aliases
      ['am7',     'm7',   'Am7'],
      ['CMAJ7',   'maj7', 'Cmaj7'],
      ['gSUS4',   'sus4', 'Gsus4'],
      ['  Dm  ',  'm',    'Dm'],
    ];

    for (const [token, expectedTypeId, expectedDisplay] of aliasPairs) {
      const parsed = parseChordToken(token);
      assert.ok(parsed, `failed to parse alias ${token}`);
      assert.equal(parsed.typeId, expectedTypeId, `alias ${token} typeId`);
      assert.equal(parsed.displayName, expectedDisplay, `alias ${token} displayName`);
    }

    // Explicit M vs m distinction
    assert.equal(parseChordToken('FM').typeId, '');
    assert.equal(parseChordToken('Fm').typeId, 'm');
    assert.equal(parseChordToken('FM7').typeId, 'maj7');
    assert.equal(parseChordToken('Fm7').typeId, 'm7');
  });

  it('handles sharps, flats, enharmonic spellings, and preferFlats', () => {
    const enharmonics = [
      ['C#', 1, false],
      ['Db', 1, true],
      ['D#', 3, false],
      ['Eb', 3, true],
      ['F#', 6, false],
      ['Gb', 6, true],
      ['G#', 8, false],
      ['Ab', 8, true],
      ['A#', 10, false],
      ['Bb', 10, true],
      ['B#', 0, false],
      ['Cb', 11, true],
      ['E#', 5, false],
      ['Fb', 4, true],
    ];

    for (const [token, expectedPc, expectedFlats] of enharmonics) {
      const parsed = parseChordToken(token);
      assert.ok(parsed, `failed to parse ${token}`);
      assert.equal(parsed.root, expectedPc, `${token} root pc`);
      assert.equal(parsed.preferFlats, expectedFlats, `${token} preferFlats`);
      assert.deepEqual(parsed.pitchClasses, [expectedPc, (expectedPc + 4) % 12, (expectedPc + 7) % 12]);
    }
  });

  it('parses slash chords, adds bass pc to pcSet, and tracks flat preference', () => {
    const gb = parseChordToken('G/B');
    assert.ok(gb);
    assert.equal(gb.root, 7);
    assert.equal(gb.typeId, '');
    assert.equal(gb.slashBassPc, 11);
    assert.equal(gb.displayName, 'G/B');
    assert.equal(gb.desc, 'G Major (over B)');
    assert.equal(gb.preferFlats, false);
    assert.deepEqual(gb.pitchClasses, [7, 11, 2]);
    assert.ok(gb.pcSet.has(11));

    // Non-chord-tone slash bass must be added to pcSet (while pitchClasses remains the triad)
    const cOverBb = parseChordToken('C/Bb');
    assert.ok(cOverBb);
    assert.equal(cOverBb.root, 0);
    assert.equal(cOverBb.slashBassPc, 10);
    assert.equal(cOverBb.displayName, 'C/Bb');
    assert.equal(cOverBb.desc, 'C Major (over Bb)');
    assert.equal(cOverBb.preferFlats, true);
    assert.deepEqual(cOverBb.pitchClasses, [0, 4, 7]);
    assert.ok(cOverBb.pcSet.has(10));
    assert.equal(cOverBb.pcSet.size, 4);

    // Lowercase slash bass normalizes cleanly
    const dm7c = parseChordToken('dm7/c');
    assert.ok(dm7c);
    assert.equal(dm7c.displayName, 'Dm7/C');
    assert.equal(dm7c.slashBassPc, 0);
  });

  it('returns null for invalid tokens', () => {
    const invalids = [
      '',
      '   ',
      'H',
      'Hm',
      'C##',
      'Cbb',
      'Cx',
      'C9',
      'C13',
      'Cmaj9',
      'C/',
      'C/H',
      'C/E/G',
      '123',
      '/G',
      'hello',
    ];
    for (const bad of invalids) {
      assert.equal(parseChordToken(bad), null, `expected null for "${bad}"`);
    }
  });
});

describe('ChordTheory: parseSequenceString & PRESETS', () => {
  it('splits progressions across spaces and all supported separators (→, ➔, ➜, >, |, ,, ;)', () => {
    const res = parseSequenceString('C → G | Am, F; Dm7 > G7 ➔ Cmaj7 ➜ Em');
    assert.deepEqual(res.invalid, []);
    assert.deepEqual(
      res.chords.map(c => c.displayName),
      ['C', 'G', 'Am', 'F', 'Dm7', 'G7', 'Cmaj7', 'Em']
    );
  });

  it('separates valid and invalid tokens cleanly', () => {
    const res = parseSequenceString('C Hmaj G/B badToken F#m7');
    assert.deepEqual(res.chords.map(c => c.displayName), ['C', 'G/B', 'F#m7']);
    assert.deepEqual(res.invalid, ['Hmaj', 'badToken']);
  });

  it('returns an actionable error for empty or separator-only strings', () => {
    for (const empty of ['', '   ', ' → | , ; ']) {
      const res = parseSequenceString(empty);
      assert.deepEqual(res.chords, []);
      assert.equal(res.invalid.length, 1);
      assert.match(res.invalid[0], /at least one chord/i);
    }
  });

  it('validates all built-in PRESETS have unique ids and parse with zero errors', () => {
    assert.ok(PRESETS.length >= 10);
    const ids = new Set();
    for (const preset of PRESETS) {
      assert.ok(preset.id && typeof preset.id === 'string');
      assert.ok(preset.name && typeof preset.name === 'string');
      assert.ok(preset.seq && typeof preset.seq === 'string');
      assert.ok(!ids.has(preset.id), `duplicate preset id: ${preset.id}`);
      ids.add(preset.id);

      const parsed = parseSequenceString(preset.seq);
      assert.deepEqual(parsed.invalid, [], `preset ${preset.id} has invalid tokens`);
      assert.ok(parsed.chords.length >= 3, `preset ${preset.id} should have >= 3 chords`);
    }
  });
});

describe('ChordTheory: getSuggestedPianoMidis', () => {
  it('builds root, 1st, 2nd, and 3rd inversions and wraps modulo chord size', () => {
    const cMaj = parseChordToken('C');
    const cInv0 = getSuggestedPianoMidis(cMaj, 0);
    const cInv1 = getSuggestedPianoMidis(cMaj, 1);
    const cInv2 = getSuggestedPianoMidis(cMaj, 2);
    const cInv3 = getSuggestedPianoMidis(cMaj, 3); // wraps to 0 for triad

    assert.deepEqual(cInv0, { midis: [60, 64, 67], bassMidi: null });
    assert.deepEqual(cInv1, { midis: [64, 67, 72], bassMidi: null });
    assert.deepEqual(cInv2, { midis: [67, 72, 76], bassMidi: null });
    assert.deepEqual(cInv3, cInv0);

    // F major 2nd inversion starts at [72, 77, 81] (>76) so it clamps down an octave to [60, 65, 69]
    const fMaj = parseChordToken('F');
    assert.deepEqual(getSuggestedPianoMidis(fMaj, 2), { midis: [60, 65, 69], bassMidi: null });
  });

  it('keeps Cmaj7 through all 4 inversions (root, 1st, 2nd, 3rd) clamped inside [48..76]', () => {
    const cmaj7 = parseChordToken('Cmaj7');
    const expectedLowPcs = [0, 4, 7, 11];
    for (let inv = 0; inv < 4; inv++) {
      const { midis, bassMidi } = getSuggestedPianoMidis(cmaj7, inv);
      assert.equal(bassMidi, null);
      assert.equal(midis.length, 4);
      assert.equal(midis[0] % 12, expectedLowPcs[inv], `inv ${inv} lowest pc`);
      for (const m of midis) {
        assert.ok(m >= 48 && m <= 76, `inv ${inv} midi ${m} out of [48..76]`);
      }
      for (let i = 1; i < midis.length; i++) {
        assert.ok(midis[i] > midis[i - 1], `inv ${inv} midis not ascending: ${midis}`);
      }
    }
  });

  it('clamps all 12 roots across major, minor, 7th, and dim7 inversions into [48..76]', () => {
    const qualities = ['', 'm', '7', 'maj7', 'm7', 'sus4', 'dim7', 'm7b5'];
    for (const rootName of SHARP_NAMES) {
      for (const q of qualities) {
        const chord = parseChordToken(rootName + q);
        for (let inv = 0; inv < 4; inv++) {
          const { midis } = getSuggestedPianoMidis(chord, inv);
          for (const m of midis) {
            assert.ok(m >= 48 && m <= 76, `${chord.displayName} inv=${inv} produced midi ${m}`);
          }
          const pcs = new Set(midis.map(m => m % 12));
          assert.deepEqual(pcs, chord.pcSet, `${chord.displayName} inv=${inv} pc mismatch`);
        }
      }
    }
  });

  it('places slash bass strictly below upper voices without duplicating bassMidi', () => {
    const slashTokens = ['G/B', 'C/E', 'Dm7/C', 'F/A', 'G7/F', 'C/Bb', 'F#m/C#'];
    for (const tok of slashTokens) {
      const chord = parseChordToken(tok);
      for (let inv = 0; inv < 3; inv++) {
        const { midis, bassMidi } = getSuggestedPianoMidis(chord, inv);
        assert.equal(bassMidi, 48 + chord.slashBassPc, `${tok} bassMidi`);
        assert.equal(midis[0], bassMidi, `${tok} inv=${inv} bass must be lowest note`);
        for (let i = 1; i < midis.length; i++) {
          assert.ok(midis[i] > bassMidi, `${tok} inv=${inv} upper voice ${midis[i]} <= bass ${bassMidi}`);
        }
        assert.equal(new Set(midis).size, midis.length, `${tok} inv=${inv} duplicate midi in ${midis}`);
      }
    }
  });
});
