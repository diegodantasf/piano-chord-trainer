import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ChordTheory = require('../../src/theory.js');
globalThis.ChordTheory = ChordTheory;
const ChordDSP = require('../../src/dsp.js');
globalThis.ChordDSP = ChordDSP;
const PracticeSession = require('../../src/session.js');

const { parseSequenceString, CATALOG } = ChordDSP;

const GATE = 0.014;
const DT = 20;

function catalogEntry(key) {
  const entry = CATALOG.find(c => c.key === key);
  assert.ok(entry, `missing catalog key: ${key}`);
  return entry;
}

function makeChordFrame(key, {
  nowMs,
  rms = 0.09,
  confidence = 0.85,
  bassPc = null,
  activePcs = null,
  dtMs = DT,
  activeGate = GATE,
  micPreviewMuted = false,
} = {}) {
  const chord = catalogEntry(key);
  const pcs = activePcs || chord.pitchClasses;
  const chroma = new Float32Array(12);
  const chromaL2 = new Float32Array(12);
  const rawPcEnergy = new Float32Array(12);
  for (const pc of pcs) {
    chroma[pc] = 1.0;
    rawPcEnergy[pc] = rms * 0.6;
  }
  const l2 = Math.sqrt(pcs.length || 1);
  for (const pc of pcs) chromaL2[pc] = 1.0 / l2;

  const resolvedBassPc = bassPc !== null ? bassPc : chord.root;
  const chromaRes = {
    chroma,
    chromaL2,
    rawPcEnergy,
    lowestBassPc: resolvedBassPc,
    lowestBassMidi: 48 + resolvedBassPc,
    activeMidis: new Set(pcs.map(pc => 60 + pc)),
    maxDb: -24,
    isNoise: false,
  };
  const detection = {
    best: { chord, score: 0.86 },
    second: { chord: catalogEntry(key === '0:' ? '9:m' : '0:'), score: 0.66 },
    confidence,
    isSingleNote: false,
    isNoise: false,
  };
  return {
    freqBuf: null,
    chromaRes,
    detection,
    rms,
    sampleRate: 48000,
    fftSize: 16384,
    nowMs,
    dtMs,
    activeGate,
    micPreviewMuted,
  };
}

function makeSilentFrame(nowMs, { dtMs = DT, activeGate = GATE, micPreviewMuted = false } = {}) {
  return {
    freqBuf: null,
    chromaRes: null,
    detection: null,
    rms: 0.001,
    sampleRate: 48000,
    fftSize: 16384,
    nowMs,
    dtMs,
    activeGate,
    micPreviewMuted,
  };
}

function runFrames(session, count, startMs, frameFactory, settings) {
  let snap = null;
  let t = startMs;
  for (let i = 0; i < count; i++) {
    snap = session.processFrame(frameFactory(t, i), settings);
    t += DT;
  }
  return { snap, nextMs: t };
}

describe('PracticeSession: loadSequence, preferFlats & progression', () => {
  it('loads sequence, infers preferFlats, and tracks session start timestamps', () => {
    const session = new PracticeSession();
    const sharpSeq = parseSequenceString('C G Am F').chords;
    session.loadSequence(sharpSeq, false, 100);
    assert.equal(session.sequence.length, 4);
    assert.equal(session.preferFlats, false);
    assert.equal(session.currentTarget.displayName, 'C');
    assert.equal(session.sessionStartMs, null);

    session.markSessionStarted(250);
    assert.equal(session.sessionStartMs, 250);
    assert.equal(session.stepStartMs, 250);
    // Calling markSessionStarted again does not overwrite
    session.markSessionStarted(999);
    assert.equal(session.sessionStartMs, 250);

    const flatSeq = parseSequenceString('Cm7 F7 Bbmaj7').chords;
    session.loadSequence(flatSeq, true, 500);
    assert.equal(session.preferFlats, true);
    assert.equal(session.sessionStartMs, 500);
    assert.equal(session.stepStartMs, 500);
    assert.equal(session.stepIndex, 0);
    assert.equal(session.lapCount, 1);
  });

  it('progresses step-by-step through C -> G -> complete and computes completion stats', () => {
    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('C G').chords, true, 0);
    const settings = { playStyle: 'block', holdTimeMs: 300, strictness: 'exact', enforceSlash: true };

    // Confirm C at 220ms (11 frames x 20ms = 220ms -> holdAccumMs jumps to 220ms),
    // then 4 more frames (+80ms = 300ms) advances to step 1 (G)
    let t = 0;
    let advance1 = null;
    for (let i = 0; i < 20; i++) {
      const snap = session.processFrame(makeChordFrame('0:', { nowMs: t }), settings);
      t += DT;
      if (snap.advanceEvent) {
        advance1 = snap.advanceEvent;
        break;
      }
    }
    assert.ok(advance1, 'expected step 0 to advance');
    assert.equal(advance1.type, 'next');
    assert.equal(session.stepIndex, 1);
    assert.equal(session.prevCompletedKey, '0:');
    assert.equal(session.completed, false);

    // Silence gap (100ms >= 65ms) to cleanly separate chords
    ({ nextMs: t } = runFrames(session, 5, t, nowMs => makeSilentFrame(nowMs), settings));

    // Play G until completion
    let completeEv = null;
    for (let i = 0; i < 20; i++) {
      const snap = session.processFrame(makeChordFrame('7:', { nowMs: t }), settings);
      t += DT;
      if (snap.advanceEvent) {
        completeEv = snap.advanceEvent;
        break;
      }
    }
    assert.ok(completeEv, 'expected step 1 to complete session');
    assert.equal(completeEv.type, 'complete');
    assert.equal(session.completed, true);
    assert.equal(session.wrongChordEvents, 0);
    assert.match(completeEv.stats, /^2 chords in \d+\.\ds \(avg \d+\.\ds\/chord\) · Slowest: [CG] \(\d+\.\ds\) · Misplays: 0$/);
  });

  it('supports manual skip vs natural completion and loop mode with lapCount', () => {
    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('C G').chords, true, 0);
    session.loop = true;

    const ev1 = session.advanceStep(1000, true);
    assert.deepEqual(ev1, { type: 'next', lapChanged: false, lapCount: 1 });
    assert.equal(session.stepIndex, 1);
    assert.equal(session.prevCompletedKey, null); // manual skip does not set prevCompletedKey

    const ev2 = session.advanceStep(2500, false);
    assert.deepEqual(ev2, { type: 'next', lapChanged: true, lapCount: 2 });
    assert.equal(session.stepIndex, 0);
    assert.equal(session.lapCount, 2);
    assert.equal(session.completed, false);

    // Disable loop and finish
    session.loop = false;
    session.advanceStep(3000, true); // step 0 -> 1
    const finalEv = session.advanceStep(4200, true); // step 1 -> complete
    assert.equal(finalEv.type, 'complete');
    assert.equal(session.completed, true);
  });
});

describe('PracticeSession: Block vs Broken synchrony gating', () => {
  it('rejects staggered arpeggio in Block mode but accepts it in Broken mode', () => {
    const runArpeggio = playStyle => {
      const session = new PracticeSession();
      session.loadSequence(parseSequenceString('C').chords, true, 0);
      const settings = { playStyle, holdTimeMs: 300, strictness: 'exact', enforceSlash: true };

      // Stagger tones by 120ms each: C at t=0, E at t=120, G at t=240 (spread = 240ms > 165ms)
      let t = 0;
      const seenStates = new Set();
      let maxHoldPct = 0;
      for (let i = 0; i < 45; i++) {
        let pcs;
        if (t < 120) pcs = [0];
        else if (t < 240) pcs = [0, 4];
        else pcs = [0, 4, 7];

        const frame = pcs.length < 3
          ? {
              ...makeChordFrame('0:', { nowMs: t, activePcs: pcs }),
              detection: { best: null, second: null, confidence: 0, isSingleNote: pcs.length === 1, isNoise: false },
            }
          : makeChordFrame('0:', { nowMs: t, activePcs: pcs });

        const snap = session.processFrame(frame, settings);
        seenStates.add(snap.blockSyncState);
        if (snap.holdPct > maxHoldPct) maxHoldPct = snap.holdPct;
        t += DT;
      }
      return { completed: session.completed, seenStates, maxHoldPct };
    };

    const blockRes = runArpeggio('block');
    assert.equal(blockRes.completed, false);
    assert.equal(blockRes.maxHoldPct, 0);
    assert.ok(blockRes.seenStates.has('rejected'));

    const brokenRes = runArpeggio('broken');
    assert.equal(brokenRes.completed, true);
    assert.ok(brokenRes.maxHoldPct > 0);
    assert.ok(!brokenRes.seenStates.has('rejected'));
  });

  it('reports waiting blockSyncState when a target pitch class lacks an onset and ignores wrong_bass for misplays', () => {
    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('G/B').chords, true, 0);
    const settings = { playStyle: 'block', holdTimeMs: 240, strictness: 'exact', enforceSlash: true };

    // Play G with wrong bass (G instead of B) for > 400ms: reason is 'wrong_bass', NOT 'wrong_chord' -> 0 misplays
    let t = 0;
    let lastSnap = null;
    for (let i = 0; i < 22; i++) {
      lastSnap = session.processFrame(makeChordFrame('7:', { nowMs: t, bassPc: 7 }), settings);
      t += DT;
    }
    assert.equal(lastSnap.matchRes.reason, 'wrong_bass');
    assert.equal(session.wrongChordEvents, 0);
    assert.equal(session.completed, false);

    // Waiting state when target chord matches (G/B with bass B) yet one target PC (pc 2 = D) never got an onset
    const waitSession = new PracticeSession();
    waitSession.loadSequence(parseSequenceString('G/B').chords, true, 0);
    let wt = 0;
    let waitSnap = null;
    for (let i = 0; i < 15; i++) {
      waitSnap = waitSession.processFrame(
        makeChordFrame('7:', { nowMs: wt, bassPc: 11, activePcs: [7, 11] }),
        settings
      );
      wt += DT;
    }
    assert.equal(waitSnap.isConfirmedLive, true);
    assert.equal(waitSnap.matchRes.match, true);
    assert.equal(waitSnap.blockSyncState, 'waiting');
    assert.equal(waitSnap.holdPct, 0);
  });

  it('latches verifiedBlockKey on synchronized match and clears it on wrong_bass so late bass recovery re-validates synchrony', () => {
    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('G/B').chords, true, 0);
    const settings = { playStyle: 'block', holdTimeMs: 320, strictness: 'exact', enforceSlash: true };

    // Confirm synchronized G/B at 220ms (11 frames x 20ms) -> verifiedBlockKey latches to '7:'
    let t = 0;
    let snap = null;
    for (let i = 0; i < 11; i++) {
      snap = session.processFrame(makeChordFrame('7:', { nowMs: t, bassPc: 11, activePcs: [7, 11, 2] }), settings);
      t += DT;
    }
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.matchRes.match, true);
    assert.equal(session.verifiedBlockKey, '7:');
    assert.equal(session.holdAccumMs, 220);

    // Lose slash bass (bassPc switches 11 -> 7, confirmed.key remains '7:'):
    // must reset holdAccumMs AND clear verifiedBlockKey!
    snap = session.processFrame(makeChordFrame('7:', { nowMs: t, bassPc: 7, activePcs: [7, 11, 2] }), settings);
    t += DT;
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(snap.matchRes.reason, 'wrong_bass');
    assert.equal(session.holdAccumMs, 0);
    assert.equal(session.verifiedBlockKey, null);

    // Simulate a late rolled bass onset (spread = 300ms > 165ms) while confirmed stays live:
    // because verifiedBlockKey was cleared, recovering bassPc=11 must re-run checkBlockSynchrony and reject!
    session.onsetTracker.lastAttackMs[11] = session.onsetTracker.lastAttackMs[7] + 300;
    snap = session.processFrame(makeChordFrame('7:', { nowMs: t, bassPc: 11, activePcs: [7, 11, 2] }), settings);
    t += DT;
    assert.equal(snap.matchRes.match, true);
    assert.equal(snap.blockSyncState, 'rejected');
    assert.equal(session.verifiedBlockKey, null);
    assert.equal(snap.holdPct, 0);
    assert.equal(session.completed, false);

    // Clean silence gap + fresh synchronized re-strike re-latches verifiedBlockKey and completes G/B
    ({ nextMs: t } = runFrames(session, 5, t, nowMs => makeSilentFrame(nowMs), settings));
    for (let i = 0; i < 20 && !session.completed; i++) {
      snap = session.processFrame(makeChordFrame('7:', { nowMs: t, bassPc: 11, activePcs: [7, 11, 2] }), settings);
      t += DT;
    }
    assert.equal(session.completed, true);
  });
});

describe('PracticeSession: 0.55x RMS sustain hysteresis', () => {
  it('requires full activeGate to enter, holds live down to 0.55x activeGate while confirmed, and snaps back on drop', () => {
    const activeGate = 0.020;
    const settings = { playStyle: 'broken', holdTimeMs: 300, strictness: 'exact', enforceSlash: true };

    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('F').chords, true, 0);

    // Unconfirmed: 0.75x activeGate (0.015) must NOT enter live audio or confirm
    let t = 0;
    for (let i = 0; i < 15; i++) {
      const snap = session.processFrame(makeChordFrame('5:', { nowMs: t, rms: 0.015, activeGate }), settings);
      assert.equal(snap.hasLiveAudio, false);
      assert.equal(snap.isConfirmedLive, false);
      t += DT;
    }
    assert.equal(session.completed, false);

    // Full strike >= activeGate (0.030) confirms F at 220ms (11 frames)
    let snap = null;
    for (let i = 0; i < 11; i++) {
      snap = session.processFrame(makeChordFrame('5:', { nowMs: t, rms: 0.030, activeGate }), settings);
      t += DT;
    }
    assert.equal(snap.isConfirmedLive, true);
    assert.equal(session.completed, false);

    // Fast-decaying high-piano tail at 0.60x activeGate (0.012 >= 0.55 * 0.020 = 0.011)
    // must remain hasLiveAudio and smoothly finish the remaining 80ms hold to complete!
    for (let i = 0; i < 5 && !session.completed; i++) {
      snap = session.processFrame(makeChordFrame('5:', { nowMs: t, rms: 0.012, activeGate }), settings);
      assert.equal(snap.hasLiveAudio, true);
      t += DT;
    }
    assert.equal(session.completed, true);

    // Dropping below 0.55x activeGate (0.010 < 0.011) drops live confirmation and snaps gate back to 1.0x
    const dropSession = new PracticeSession();
    dropSession.loadSequence(parseSequenceString('F').chords, true, 0);
    let dt = 0;
    for (let i = 0; i < 11; i++) {
      dropSession.processFrame(makeChordFrame('5:', { nowMs: dt, rms: 0.030, activeGate }), settings);
      dt += DT;
    }
    assert.equal(dropSession.gate.confirmed.key, '5:');

    const dropSnap = dropSession.processFrame(makeChordFrame('5:', { nowMs: dt, rms: 0.010, activeGate }), settings);
    dt += DT;
    assert.equal(dropSnap.hasLiveAudio, false);
    assert.equal(dropSnap.isConfirmedLive, false);

    // Now back in unconfirmed state: 0.75x activeGate (0.015) must stay gated out
    const reEntrySnap = dropSession.processFrame(makeChordFrame('5:', { nowMs: dt, rms: 0.015, activeGate }), settings);
    assert.equal(reEntrySnap.hasLiveAudio, false);
    assert.equal(reEntrySnap.isConfirmedLive, false);
  });
});

describe('PracticeSession: consecutive identical chords (needReattack & reattackReady)', () => {
  it('blocks advancing consecutive C -> C until RMS dips and re-attacks or drops to silence', () => {
    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('C C').chords, true, 0);
    const settings = { playStyle: 'broken', holdTimeMs: 240, strictness: 'exact', enforceSlash: true };

    // Complete first C at rms=0.10
    let t = 0;
    for (let i = 0; i < 20 && session.stepIndex === 0; i++) {
      session.processFrame(makeChordFrame('0:', { nowMs: t, rms: 0.10 }), settings);
      t += DT;
    }
    assert.equal(session.stepIndex, 1);
    assert.equal(session.needReattack, true);
    assert.equal(session.reattackReady, false);

    // Continuing to hold C at steady rms=0.10 must NOT clear needReattack or advance
    for (let i = 0; i < 20; i++) {
      const snap = session.processFrame(makeChordFrame('0:', { nowMs: t, rms: 0.10 }), settings);
      assert.equal(snap.needReattack, true);
      assert.equal(snap.holdPct, 0);
      assert.equal(session.completed, false);
      t += DT;
    }

    // Dip RMS below 0.10 * 0.55 = 0.055 (e.g. 0.04) -> arms reattackReady
    session.processFrame(makeChordFrame('0:', { nowMs: t, rms: 0.04 }), settings);
    t += DT;
    assert.equal(session.needReattack, true);
    assert.equal(session.reattackReady, true);

    // Rise RMS above 0.10 * 0.72 = 0.072 (e.g. 0.085) -> clears needReattack!
    session.processFrame(makeChordFrame('0:', { nowMs: t, rms: 0.085 }), settings);
    t += DT;
    assert.equal(session.needReattack, false);
    assert.equal(session.reattackReady, false);

    // Holding now completes step 1
    for (let i = 0; i < 20 && !session.completed; i++) {
      session.processFrame(makeChordFrame('0:', { nowMs: t, rms: 0.085 }), settings);
      t += DT;
    }
    assert.equal(session.completed, true);
  });

  it('clears needReattack on silence (unless micPreviewMuted) and skips needReattack when slash bass differs', () => {
    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('C C').chords, true, 0);
    const settings = { playStyle: 'broken', holdTimeMs: 240 };

    // Complete step 0
    let t = 0;
    for (let i = 0; i < 20 && session.stepIndex === 0; i++) {
      session.processFrame(makeChordFrame('0:', { nowMs: t }), settings);
      t += DT;
    }
    assert.equal(session.needReattack, true);

    // Muted silence does NOT clear needReattack
    session.processFrame(makeSilentFrame(t, { micPreviewMuted: true }), settings);
    t += DT;
    assert.equal(session.needReattack, true);

    // Real silence DOES clear needReattack
    session.processFrame(makeSilentFrame(t, { micPreviewMuted: false }), settings);
    assert.equal(session.needReattack, false);

    // Different slash bass (C/E -> C/G) is NOT treated as same chord
    const slashSession = new PracticeSession();
    slashSession.loadSequence(parseSequenceString('C/E C/G').chords, true, 0);
    slashSession.advanceStep(500, false);
    assert.equal(slashSession.stepIndex, 1);
    assert.equal(slashSession.needReattack, false);
  });
});

describe('PracticeSession: prevCompletedKey suppression & misplay counting', () => {
  it('ignores trailing release of prevCompletedKey and dedupes genuine misplays per step+chord after 120 ms', () => {
    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('C G').chords, true, 0);
    const settings = { playStyle: 'block', holdTimeMs: 240, strictness: 'exact', enforceSlash: true };

    // Complete C (step 0 -> step 1 targeting G)
    let t = 0;
    for (let i = 0; i < 20 && session.stepIndex === 0; i++) {
      session.processFrame(makeChordFrame('0:', { nowMs: t }), settings);
      t += DT;
    }
    assert.equal(session.stepIndex, 1);
    assert.equal(session.prevCompletedKey, '0:');

    // Keep holding C for 300ms after advancing -> zero misplays!
    ({ nextMs: t } = runFrames(session, 15, t, nowMs => makeChordFrame('0:', { nowMs }), settings));
    assert.equal(session.wrongChordEvents, 0);

    // Silence gap
    ({ nextMs: t } = runFrames(session, 5, t, nowMs => makeSilentFrame(nowMs), settings));

    // Confirm wrong chord F (5:) with confidence 0.54 (< 0.58 misplay threshold) -> still 0 misplays
    ({ nextMs: t } = runFrames(session, 20, t, nowMs => makeChordFrame('5:', { nowMs, confidence: 0.54 }), settings));
    assert.equal(session.wrongChordEvents, 0);

    // Silence gap
    ({ nextMs: t } = runFrames(session, 5, t, nowMs => makeSilentFrame(nowMs), settings));

    // Play wrong chord F (5:) with confidence 0.85:
    // First 11 frames (220ms) confirm F, plus 100ms (< 120ms) -> still 0 misplays
    ({ nextMs: t } = runFrames(session, 15, t, nowMs => makeChordFrame('5:', { nowMs, confidence: 0.85 }), settings));
    assert.equal(session.wrongChordEvents, 0);

    // Next frame pushes wrongCandidateMs >= 120ms -> increments wrongChordEvents to 1
    ({ nextMs: t } = runFrames(session, 2, t, nowMs => makeChordFrame('5:', { nowMs, confidence: 0.85 }), settings));
    assert.equal(session.wrongChordEvents, 1);

    // Holding F for another 300ms must NOT double-count (deduped per step+chord)
    ({ nextMs: t } = runFrames(session, 15, t, nowMs => makeChordFrame('5:', { nowMs, confidence: 0.85 }), settings));
    assert.equal(session.wrongChordEvents, 1);

    // Silence, then playing a DIFFERENT wrong chord (Am = 9:m) for >= 220+120ms counts as misplay #2
    ({ nextMs: t } = runFrames(session, 5, t, nowMs => makeSilentFrame(nowMs), settings));
    ({ nextMs: t } = runFrames(session, 20, t, nowMs => makeChordFrame('9:m', { nowMs, confidence: 0.85 }), settings));
    assert.equal(session.wrongChordEvents, 2);
  });
});

describe('PracticeSession: jumpToStep, clearLiveSignals & getCompletionStats', () => {
  it('jumps to arbitrary step preserving sticky recognition, and clears all live state on clearLiveSignals', () => {
    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('C G Am F').chords, true, 0);
    const settings = { playStyle: 'block', holdTimeMs: 300 };

    // Confirm C so lastRecognized, smoothChroma, and onsetTracker are populated
    runFrames(session, 12, 0, nowMs => makeChordFrame('0:', { nowMs }), settings);
    assert.equal(session.gate.lastRecognized.key, '0:');
    assert.ok(session.smoothChroma[0] > 0.5);

    // jumpToStep preserves lastRecognized and onsetTracker while updating stepIndex & stepStartMs
    session.jumpToStep(2, 1500);
    assert.equal(session.stepIndex, 2);
    assert.equal(session.currentTarget.displayName, 'Am');
    assert.equal(session.stepStartMs, 1500);
    assert.equal(session.completed, false);
    assert.equal(session.gate.lastRecognized.key, '0:');
    assert.ok(session.onsetTracker.lastAttackMs[0] >= 0);

    // clearLiveSignals wipes rms, smoothChroma, lastRecognized, activeBlockChord, and onsetTracker
    session.clearLiveSignals();
    assert.equal(session.rms, 0);
    assert.equal(session.smoothChroma.reduce((a, b) => a + b, 0), 0);
    assert.equal(session.gate.lastRecognized, null);
    assert.equal(session.activeBlockChord, null);
    assert.equal(session.onsetTracker.lastAttackMs[0], -1);
  });

  it('formats getCompletionStats accurately for completed and unstarted sessions', () => {
    const session = new PracticeSession();
    session.loadSequence(parseSequenceString('C G Am').chords, true, 1000);
    session.stepTimes = [1.2, 3.4, 1.8];
    session.wrongChordEvents = 2;
    assert.equal(
      session.getCompletionStats(7400),
      '3 chords in 6.4s (avg 2.1s/chord) · Slowest: G (3.4s) · Misplays: 2'
    );

    const fresh = new PracticeSession();
    fresh.loadSequence(parseSequenceString('C G').chords, false, null);
    assert.equal(
      fresh.getCompletionStats(5000),
      '2 chords in 0.0s (avg 0.0s/chord) · Misplays: 0'
    );
  });
});
