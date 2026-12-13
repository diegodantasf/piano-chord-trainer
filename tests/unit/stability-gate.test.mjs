import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ChordTheory = require('../../src/theory.js');
globalThis.ChordTheory = ChordTheory;
const ChordDSP = require('../../src/dsp.js');

const { ChordStabilityGate, CATALOG, TIMING_DEFAULTS } = ChordDSP;

function findCatalogChord(key) {
  const found = CATALOG.find(c => c.key === key);
  assert.ok(found, `catalog chord not found: ${key}`);
  return found;
}

function makeDetection(key, confidence, { isSingleNote = false, isNoise = false } = {}) {
  if (isNoise) {
    return { best: null, second: null, confidence: 0, isSingleNote: false, isNoise: true };
  }
  if (isSingleNote) {
    return { best: null, second: null, confidence: 0, isSingleNote: true, isNoise: false };
  }
  if (!key) {
    return { best: null, second: null, confidence: 0, isSingleNote: false, isNoise: false };
  }
  const chord = findCatalogChord(key);
  return {
    best: { chord, score: 0.85 },
    second: { chord: findCatalogChord(key === '0:' ? '9:m' : '0:'), score: 0.65 },
    confidence,
    isSingleNote: false,
    isNoise: false,
  };
}

function makeChroma(bassPc = 0, bassMidi = 48, activeMidis = [48, 60, 64, 67]) {
  return {
    lowestBassPc: bassPc,
    lowestBassMidi: bassMidi,
    activeMidis: new Set(activeMidis),
  };
}

describe('ChordStabilityGate', () => {
  it('enforces T = 220 ms confirmation window and clamps to shorter holdTimeMs', () => {
    const gate = new ChordStabilityGate();
    assert.equal(gate.confirmMs, TIMING_DEFAULTS.CHORD_CONFIRM_MS);
    assert.equal(gate.confirmMs, 220);

    const detC = makeDetection('0:', 0.85);
    const chC = makeChroma(0, 48);

    // 10 frames x 20ms = 200ms -> still unconfirmed
    let snap;
    for (let i = 0; i < 10; i++) {
      snap = gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedLive, false);
      assert.equal(snap.justConfirmed, false);
      assert.equal(snap.confirmed, null);
      assert.equal(snap.effectiveConfirmMs, 220);
    }
    assert.equal(snap.candidateMs, 200);

    // 11th frame -> 220ms -> confirms!
    snap = gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.justConfirmed, true);
    assert.equal(snap.confirmed.key, '0:');
    assert.equal(snap.confirmed.bassPc, 0);
    assert.equal(snap.confirmed.bassMidi, 48);
    assert.equal(snap.lastRecognized.key, '0:');

    // Subsequent frame remains confirmed with justConfirmed=false
    snap = gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.justConfirmed, false);

    // Clamping to shorter holdTimeMs (140 ms < 220 ms)
    const fastGate = new ChordStabilityGate();
    for (let i = 0; i < 6; i++) {
      snap = fastGate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 140 });
      assert.equal(snap.isConfirmedLive, false);
      assert.equal(snap.effectiveConfirmMs, 140);
    }
    snap = fastGate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 140 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.justConfirmed, true);
    assert.equal(snap.candidateMs, 140);
  });

  it('implements Schmitt hysteresis: 0.50 entry threshold vs 0.42 sustain threshold', () => {
    const gate = new ChordStabilityGate();
    const chC = makeChroma(0, 48);

    // Confidence 0.48 (< 0.50) must never confirm even after 500ms
    const belowEntry = makeDetection('0:', 0.48);
    for (let i = 0; i < 25; i++) {
      const snap = gate.update(belowEntry, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedLive, false);
      assert.equal(snap.candidateMs, 0);
    }

    // Confirm with 0.50 exactly
    const atEntry = makeDetection('0:', 0.50);
    let snap;
    for (let i = 0; i < 11; i++) {
      snap = gate.update(atEntry, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    }
    assert.equal(snap.isConfirmedLive, true);

    // Sustain cleanly at 0.42 (below entry 0.50, at sustain floor 0.42) for 300ms with zero glitch grace
    const atSustain = makeDetection('0:', 0.42);
    for (let i = 0; i < 15; i++) {
      snap = gate.update(atSustain, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedLive, true);
      assert.equal(snap.inGlitchGrace, false);
      assert.equal(snap.confirmed.confidence, 0.42);
    }

    // Drop below sustain (0.41) enters glitch grace and eventually drops after >80ms
    const belowSustain = makeDetection('0:', 0.41);
    snap = gate.update(belowSustain, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.inGlitchGrace, true);
  });

  it('bridges <= 80 ms glitches via inGlitchGrace and drops live confirmation beyond 80 ms', () => {
    const gate = new ChordStabilityGate();
    const detC = makeDetection('0:', 0.85);
    const chC = makeChroma(0, 48);

    // Confirm C
    for (let i = 0; i < 11; i++) {
      gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    }

    // 4 frames x 20ms = 80ms noise glitch -> stays confirmed inside glitch grace
    const noiseDet = makeDetection(null, 0, { isNoise: true });
    let snap;
    for (let i = 0; i < 4; i++) {
      snap = gate.update(noiseDet, null, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedLive, true);
      assert.equal(snap.inGlitchGrace, true);
      assert.equal(snap.confirmed.key, '0:');
    }

    // Recovering back to C clears glitch grace seamlessly
    snap = gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.inGlitchGrace, false);

    // Now glitch for 100ms (5 frames x 20ms > 80ms) -> drops live confirmation, preserves sticky
    for (let i = 0; i < 4; i++) {
      snap = gate.update(noiseDet, null, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.inGlitchGrace, true);
    }
    snap = gate.update(noiseDet, null, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedLive, false);
    assert.equal(snap.inGlitchGrace, false);
    assert.equal(snap.confirmed, null);
    assert.equal(snap.lastRecognized.key, '0:');
  });

  it('rejects brief < 220 ms chord blips while preserving sticky lastRecognized', () => {
    const gate = new ChordStabilityGate();
    const detC = makeDetection('0:', 0.88);
    const detF = makeDetection('5:', 0.88);
    const chC = makeChroma(0, 48);
    const chF = makeChroma(5, 53);

    // Confirm C then go silent
    for (let i = 0; i < 11; i++) {
      gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    }
    let snap = gate.update(null, null, { hasLiveAudio: false, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedLive, false);
    assert.equal(snap.lastRecognized.key, '0:');

    // 180 ms blip of F (< 220 ms)
    for (let i = 0; i < 9; i++) {
      snap = gate.update(detF, chF, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedLive, false);
      assert.equal(snap.confirmed, null);
      assert.equal(snap.lastRecognized.key, '0:');
    }

    // Back to silence -> sticky is STILL C
    snap = gate.update(null, null, { hasLiveAudio: false, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.lastRecognized.key, '0:');
  });

  it('switches cleanly from one confirmed chord to another after T = 220 ms', () => {
    const gate = new ChordStabilityGate();
    const detC = makeDetection('0:', 0.85);
    const detG = makeDetection('7:', 0.85);
    const chC = makeChroma(0, 48);
    const chG = makeChroma(7, 43);

    // Confirm C
    for (let i = 0; i < 11; i++) {
      gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    }

    // Switch immediately to G without silence:
    // Frames 1..4 (20..80ms): glitch grace holds C while G candidate accumulates
    let snap;
    for (let i = 0; i < 4; i++) {
      snap = gate.update(detG, chG, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedLive, true);
      assert.equal(snap.inGlitchGrace, true);
      assert.equal(snap.confirmed.key, '0:');
    }
    // Frame 5 (100ms > 80ms): drops C live confirmation, keeps accumulating G candidate (100ms)
    snap = gate.update(detG, chG, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedLive, false);
    assert.equal(snap.candidateMs, 100);
    assert.equal(snap.lastRecognized.key, '0:');

    // Frames 6..10 (120..200ms): still accumulating G
    for (let i = 0; i < 5; i++) {
      snap = gate.update(detG, chG, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedLive, false);
    }
    assert.equal(snap.candidateMs, 200);

    // Frame 11 (220ms): promotes G directly!
    snap = gate.update(detG, chG, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.justConfirmed, true);
    assert.equal(snap.confirmed.key, '7:');
    assert.equal(snap.lastRecognized.key, '7:');
  });

  it('confirms single notes only after effectiveConfirmMs and clears on chord or silence', () => {
    const gate = new ChordStabilityGate();
    const singleDet = makeDetection(null, 0, { isSingleNote: true });

    let snap;
    for (let i = 0; i < 10; i++) {
      snap = gate.update(singleDet, null, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedSingleNote, false);
    }

    // 11th frame = 220 ms -> confirmed single note
    snap = gate.update(singleDet, null, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedSingleNote, true);
    assert.equal(snap.isConfirmedLive, false);

    // Silence immediately drops singleNoteMs
    snap = gate.update(null, null, { hasLiveAudio: false, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedSingleNote, false);
  });

  it('drops live confirmation immediately on !hasLiveAudio and respects reset({ clearSticky })', () => {
    const gate = new ChordStabilityGate();
    const detC = makeDetection('0:', 0.85);
    const chC = makeChroma(0, 48);

    for (let i = 0; i < 11; i++) {
      gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    }
    assert.equal(gate.confirmed.key, '0:');

    // !hasLiveAudio drops confirmed immediately (no 80ms grace) while keeping lastRecognized
    const silentSnap = gate.update(detC, chC, { hasLiveAudio: false, dtMs: 20, holdTimeMs: 300 });
    assert.equal(silentSnap.isConfirmedLive, false);
    assert.equal(silentSnap.inGlitchGrace, false);
    assert.equal(silentSnap.confirmed, null);
    assert.equal(silentSnap.lastRecognized.key, '0:');

    // Re-confirm then test reset({ clearSticky: false }) vs reset({ clearSticky: true })
    for (let i = 0; i < 11; i++) {
      gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    }
    gate.reset({ clearSticky: false });
    assert.equal(gate.confirmed, null);
    assert.equal(gate.candidateMs, 0);
    assert.equal(gate.lastRecognized.key, '0:');

    gate.reset({ clearSticky: true });
    assert.equal(gate.lastRecognized, null);
  });

  it('supports direct chord-to-chord switch when effectiveConfirmMs <= liveGlitchGraceMs and custom config', () => {
    const gate = new ChordStabilityGate({
      confirmMs: 120,
      confirmMinConfidence: 0.60,
      sustainMinConfidence: 0.45,
      liveGlitchGraceMs: 80,
    });
    const detC = makeDetection('0:', 0.75);
    const detG = makeDetection('7:', 0.75);
    const chC = makeChroma(0, 48);
    const chG = makeChroma(7, 43);

    // With holdTimeMs=60 (< liveGlitchGraceMs=80), C confirms in 60ms
    let snap;
    for (let i = 0; i < 3; i++) {
      snap = gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 60 });
    }
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.confirmed.key, '0:');

    // Switching to G promotes directly at 60ms without ever dropping isConfirmedLive
    snap = gate.update(detG, chG, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 60 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.inGlitchGrace, true);
    snap = gate.update(detG, chG, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 60 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.inGlitchGrace, true);
    snap = gate.update(detG, chG, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 60 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.justConfirmed, true);
    assert.equal(snap.inGlitchGrace, false);
    assert.equal(snap.confirmed.key, '7:');
  });

  it('bridges <= 55 ms candidate beating dips without incrementing candidateMs, while still rejecting 110 ms blips', () => {
    const gate = new ChordStabilityGate();
    assert.equal(gate.candidateGlitchGraceMs, TIMING_DEFAULTS.CANDIDATE_GLITCH_GRACE_MS);

    const detA = makeDetection('9:', 0.80);
    const detA5 = makeDetection('9:5', 0.70);
    const detF = makeDetection('5:', 0.85);
    const chA = makeChroma(9, 21, [21, 28, 37]);
    const chF = makeChroma(5, 53, [53, 57, 60]);

    // Accumulate 100 ms (5 x 20 ms) of A
    let snap;
    for (let i = 0; i < 5; i++) {
      snap = gate.update(detA, chA, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    }
    assert.equal(snap.candidateMs, 100);
    assert.equal(snap.isConfirmedLive, false);

    // 2-frame (40 ms <= 55 ms) unison-string beating dip to A5 pauses candidateMs without advancing it
    snap = gate.update(detA5, chA, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.candidateMs, 100);
    assert.equal(snap.isConfirmedLive, false);
    snap = gate.update(detA5, chA, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.candidateMs, 100);
    assert.equal(snap.isConfirmedLive, false);

    // Returning to A resumes from 100 ms and confirms after 6 more frames (120 ms -> 220 ms)
    for (let i = 0; i < 5; i++) {
      snap = gate.update(detA, chA, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedLive, false);
    }
    assert.equal(snap.candidateMs, 200);
    snap = gate.update(detA, chA, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.justConfirmed, true);
    assert.equal(snap.confirmed.key, '9:');

    // Silence immediately clears candidate state; a 120 ms blip still never confirms
    gate.reset({ clearSticky: true });
    for (let i = 0; i < 6; i++) {
      snap = gate.update(detF, chF, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedLive, false);
    }
    snap = gate.update(null, null, { hasLiveAudio: false, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.candidateMs, 0);
    assert.equal(snap.isConfirmedLive, false);

    // Dip > 55 ms (60 ms = 3 x 20 ms) of noise resets candidateMs cleanly
    for (let i = 0; i < 4; i++) {
      gate.update(detA, chA, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    }
    const noiseDet = makeDetection(null, 0, { isNoise: true });
    gate.update(noiseDet, null, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    gate.update(noiseDet, null, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    snap = gate.update(noiseDet, null, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.candidateMs, 0);
  });

  it('blocks same-strike sustain-tail subset power chords (G -> G5) while allowing fresh G5 after silence and legato chord changes', () => {
    const gate = new ChordStabilityGate();
    const detG = makeDetection('7:', 0.85);
    const detG5 = makeDetection('7:5', 0.80);
    const detC = makeDetection('0:', 0.85);
    const chG = makeChroma(7, 31, [31, 38, 83, 86, 91]);
    const chG5 = makeChroma(7, 31, [31, 38]);
    const chC = makeChroma(0, 48, [48, 60, 64, 67]);

    // 1. Confirm G major triad
    let snap;
    for (let i = 0; i < 11; i++) {
      snap = gate.update(detG, chG, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    }
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.confirmed.key, '7:');

    // 2. High 3rd (B5) decays away on the same continuous strike, leaving G5 for 600 ms:
    // G drops cleanly after 80 ms glitch grace, and G5 MUST NEVER confirm on this strike!
    for (let i = 0; i < 30; i++) {
      snap = gate.update(detG5, chG5, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      if (snap.confirmed) {
        assert.notEqual(snap.confirmed.key, '7:5', 'decaying G5 tail must not confirm after G on same strike');
      }
    }
    assert.equal(snap.isConfirmedLive, false);
    assert.equal(snap.lastRecognized.key, '7:');

    // 3. Legato chord change to C (introduces new pitch classes C, E) confirms in exact 220 ms!
    for (let i = 0; i < 10; i++) {
      snap = gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
      assert.equal(snap.isConfirmedLive, false);
    }
    snap = gate.update(detC, chC, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.justConfirmed, true);
    assert.equal(snap.confirmed.key, '0:');

    // 4. Release to silence (!hasLiveAudio) and strike a fresh G5 -> confirms G5 normally in 220 ms!
    gate.update(null, null, { hasLiveAudio: false, dtMs: 20, holdTimeMs: 300 });
    for (let i = 0; i < 11; i++) {
      snap = gate.update(detG5, chG5, { hasLiveAudio: true, dtMs: 20, holdTimeMs: 300 });
    }
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.justConfirmed, true);
    assert.equal(snap.confirmed.key, '7:5');
  });
});

