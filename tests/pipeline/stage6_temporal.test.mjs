import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROFILES,
  evaluateStage6,
  assertMatchesGolden,
} from './harness.mjs';

describe('Pipeline Stage 6: 60 fps Temporal Stability, Onset Synchrony & Anti-Flicker', () => {
  const { data, details, confirmMs } = evaluateStage6();

  describe('Scenario A: Temporal Blip, Room Noise, Stray Single Note & Sticky Hysteresis', () => {
    for (const profileId of PROFILES) {
      it(`[${profileId}] confirms C & G after T=${confirmMs}ms with zero noise/blip/stray flickers and calm sticky C`, () => {
        const {
          sim,
          firstC,
          firstG,
          cLatencyMs,
          gLatencyMs,
          unexpectedChords,
          silenceWin,
          noiseWin,
          blipFWin,
          strayFs4Win,
        } = details.temporal_blip_and_sticky[profileId];

        assert.ok(
          firstC !== undefined && cLatencyMs >= confirmMs - 20 && cLatencyMs <= 460,
          `[blip/${profileId}] block C confirms right after T=${confirmMs}ms (latency=${cLatencyMs}ms)`
        );
        assert.ok(
          firstG !== undefined && gLatencyMs >= confirmMs - 20 && gLatencyMs <= 460,
          `[blip/${profileId}] block G confirms right after T=${confirmMs}ms (latency=${gLatencyMs}ms)`
        );
        assert.equal(unexpectedChords.length, 0, `[blip/${profileId}] zero unexpected ghost chords`);
        assert.equal(silenceWin.liveConfirmedFrames, 0, `[blip/${profileId}] silence 0 live flickers`);
        assert.equal(noiseWin.liveConfirmedFrames, 0, `[blip/${profileId}] room noise+30Hz 0 live flickers`);
        assert.equal(blipFWin.liveConfirmedFrames, 0, `[blip/${profileId}] 110ms F chord blip 0 live flickers`);
        assert.equal(blipFWin.pillFlickerFrames, 0, `[blip/${profileId}] 110ms F chord blip 0 pill flickers`);
        assert.equal(blipFWin.keyFlickerFrames, 0, `[blip/${profileId}] 110ms F chord blip 0 key flickers`);
        assert.equal(blipFWin.holdCreepFrames, 0, `[blip/${profileId}] 110ms F chord blip 0 hold creep`);
        assert.equal(strayFs4Win.liveConfirmedFrames, 0, `[blip/${profileId}] 110ms stray F#4 0 live flickers`);
        assert.deepEqual(blipFWin.stickyChordsSeen, ['C'], `[blip/${profileId}] sticky stays C during 110ms F blip`);
        assert.equal(sim.session.wrongChordEvents, 0, `[blip/${profileId}] 0 false misplays during noise/blip/stray`);
      });
    }
  });

  describe('Scenario B: Pure Room Noise (Moderate + Quiet -67 dB Loophole)', () => {
    for (const profileId of PROFILES) {
      it(`[${profileId}] produces zero confirmed frames, pill flickers, or key flickers`, () => {
        const { liveFrames, pillFrames, keyFrames } = details.pure_room_noise[profileId];
        assert.equal(liveFrames, 0, `[noise/${profileId}] pure room noise (mod + quiet) 0 confirmed frames`);
        assert.equal(pillFrames, 0, `[noise/${profileId}] pure room noise 0 pill flickers`);
        assert.equal(keyFrames, 0, `[noise/${profileId}] pure room noise 0 key flickers`);
      });
    }
  });

  describe('Scenario C: Arpeggio Block Reject vs Broken Accept', () => {
    for (const profileId of PROFILES) {
      it(`[${profileId}] rejects rolled arpeggio in Block mode and accepts it in Broken mode`, () => {
        const {
          simBlock,
          simBroken,
          blockAcceptedFrames,
          blockRejectedFrames,
          blockMaxHoldPct,
          brokenFirstC,
        } = details.arpeggio_block_vs_broken[profileId];

        assert.equal(blockAcceptedFrames, 0, `[arpeggio/${profileId}] Block mode must reject arpeggiated C`);
        assert.equal(blockMaxHoldPct, 0, `[arpeggio/${profileId}] Block mode 0% hold creep on arpeggio`);
        assert.equal(simBlock.session.completed, false, `[arpeggio/${profileId}] Block mode does NOT advance on arpeggio`);
        assert.ok(
          blockRejectedFrames > 0,
          `[arpeggio/${profileId}] Block mode explicitly flags rejected arpeggio (rejectedFrames=${blockRejectedFrames})`
        );
        assert.equal(Boolean(brokenFirstC), true, `[arpeggio/${profileId}] Broken mode must confirm arpeggiated C`);
        assert.equal(simBroken.session.completed, true, `[arpeggio/${profileId}] Broken mode completes C step on arpeggio`);
      });
    }
  });

  describe('Scenario D: Full Real Yamaha C5 C -> G -> Am -> F Progression', () => {
    for (const profileId of PROFILES) {
      it(`[${profileId}] completes C -> G -> Am -> F cleanly with zero misplays and zero ghost chords`, () => {
        const { sim, seqNames, expected, ghostChords } = details.yamaha_c5_progression[profileId];

        assert.equal(sim.session.completed, true, `[progression/${profileId}] PracticeSession completes C->G->Am->F`);
        assert.equal(sim.session.wrongChordEvents, 0, `[progression/${profileId}] PracticeSession 0 misplays`);
        assert.deepEqual(seqNames, expected, `[progression/${profileId}] exact confirmed sequence C->G->Am->F`);
        assert.equal(
          ghostChords.length,
          0,
          `[progression/${profileId}] 0 ghost chords (no Cmaj7/Gmaj7/transition ghosts)`
        );
      });
    }
  });

  describe('Scenario E: Full-88-Key Real-Piano Chords (A0..C8, Phone HPF, 5-Octave Wide & Low Slash G/B1)', () => {
    for (const [clipId, byProfile] of Object.entries(details.full_range_88key_chords)) {
      for (const profileId of PROFILES) {
        it(`[${clipId}/${profileId}] confirms target in Block mode with zero ghost chords and completes step`, () => {
          const { sim, clipSpec, firstMatch, confirmLatencyMs, unexpectedChords } = byProfile[profileId];

          assert.ok(
            firstMatch !== undefined && confirmLatencyMs >= confirmMs - 20 && confirmLatencyMs <= 650,
            `[${clipId}/${profileId}] expected ${clipSpec.expectedChord} confirms cleanly (latency=${confirmLatencyMs}ms)`
          );
          assert.deepEqual(
            unexpectedChords,
            [],
            `[${clipId}/${profileId}] zero ghost or sustain-tail subset chords (got ${JSON.stringify(unexpectedChords)})`
          );
          assert.equal(
            sim.session.completed,
            true,
            `[${clipId}/${profileId}] PracticeSession completes target ${clipSpec.targetSeq} in Block mode`
          );
          assert.equal(
            sim.session.wrongChordEvents,
            0,
            `[${clipId}/${profileId}] 0 false misplays`
          );
        });
      }
    }
  });

  describe('Scenario F: Adversarial Isolated Single Note C1 (Sub-C2 Overtone Rejection)', () => {
    for (const profileId of PROFILES) {
      it(`[${profileId}] produces zero confirmed chord frames, pill flickers, or key flickers`, () => {
        const { liveFrames, pillFrames, keyFrames } = details.single_c1_overtone_reject[profileId];
        assert.equal(liveFrames, 0, `[single_c1/${profileId}] isolated C1 must produce 0 confirmed chord frames`);
        assert.equal(pillFrames, 0, `[single_c1/${profileId}] isolated C1 must produce 0 pill flickers`);
        assert.equal(keyFrames, 0, `[single_c1/${profileId}] isolated C1 must produce 0 key flickers`);
      });
    }
  });

  it('matches locked golden reference goldens/stage6_temporal.json', () => {
    assertMatchesGolden('stage6_temporal', data);
  });
});
