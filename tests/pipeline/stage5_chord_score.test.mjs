import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAPSHOT_CASES,
  PROFILES,
  evaluateStage5,
  assertMatchesGolden,
} from './harness.mjs';

describe('Pipeline Stage 5: Chord Template Scoring & Target Matching', () => {
  const { data, scoredByClip } = evaluateStage5();

  for (const sc of SNAPSHOT_CASES) {
    for (const profileId of PROFILES) {
      it(`[${sc.id}/${profileId}] scores top chord with high confidence/margin or rejects noise`, () => {
        const { det, top3, margin, targetMatch } = scoredByClip[sc.id][profileId];

        if (sc.isNoise) {
          assert.equal(det.best, null, `[${sc.id}/${profileId}] noise best chord must be null`);
          assert.equal(det.isNoise, true, `[${sc.id}/${profileId}] noise flag must be true`);
        } else if (sc.isSingleNoteControl) {
          assert.ok(
            det.isSingleNote || det.confidence < 0.50,
            `[${sc.id}/${profileId}] isolated single note must NOT score above confirm confidence 0.50 (best=${top3[0]?.name}, conf=${det.confidence.toFixed(3)})`
          );
        } else if (sc.expectedChord) {
          assert.equal(top3[0]?.name, sc.expectedChord, `[${sc.id}/${profileId}] top-1 chord`);
          assert.ok(det.confidence >= 0.60, `[${sc.id}/${profileId}] confidence >= 0.60 (got ${det.confidence.toFixed(3)})`);
          assert.ok(margin >= 0.04, `[${sc.id}/${profileId}] top1-top2 margin >= 0.04 (got ${margin.toFixed(4)})`);
          if (targetMatch) {
            assert.equal(targetMatch.match, true, `[${sc.id}/${profileId}] chordMatchesTarget(${sc.expectedTarget})`);
          }
        }
      });
    }
  }

  it('matches locked golden reference goldens/stage5_chord_score.json', () => {
    assertMatchesGolden('stage5_chord_score', data);
  });
});
