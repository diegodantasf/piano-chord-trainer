import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAPSHOT_CASES,
  PROFILES,
  PC_NAMES,
  evaluateStage4,
  assertMatchesGolden,
} from './harness.mjs';

describe('Pipeline Stage 4: Octave Folding, 12-Bin Chroma & Bass Detection', () => {
  const { data, foldedByClip, metricsByClip } = evaluateStage4();

  for (const sc of SNAPSHOT_CASES) {
    if (sc.isNoise) continue;
    for (const profileId of PROFILES) {
      it(`[${sc.id}/${profileId}] maintains strong chroma separation and accurate lowest bass`, () => {
        const folded = foldedByClip[sc.id][profileId];
        const { chordToneMin, nonChordToneMax, worstNonChordPc, separationRatio } = metricsByClip[sc.id][profileId];

        if (sc.expectedChord) {
          const maxOut = sc.maxNonChord ?? 0.30;
          const minSep = sc.minSepRatio ?? 2.0;
          assert.ok(
            chordToneMin >= 0.28,
            `[${sc.id}/${profileId}] chord tones strong: min=${chordToneMin.toFixed(3)} >= 0.28`
          );
          assert.ok(
            nonChordToneMax <= maxOut,
            `[${sc.id}/${profileId}] non-chord tones suppressed: max=${nonChordToneMax.toFixed(3)} (${PC_NAMES[worstNonChordPc]}) <= ${maxOut}`
          );
          assert.ok(
            separationRatio >= minSep,
            `[${sc.id}/${profileId}] chroma separation ratio >= ${minSep} (got ${separationRatio.toFixed(2)})`
          );
        } else if (sc.isSingleNoteControl) {
          assert.ok(
            chordToneMin >= 0.90,
            `[${sc.id}/${profileId}] single-note fundamental pitch class dominant >= 0.90 (got ${chordToneMin.toFixed(3)})`
          );
        }
        if (sc.expectedBassPc !== undefined) {
          assert.equal(folded.lowestBassPc, sc.expectedBassPc, `[${sc.id}/${profileId}] lowestBassPc`);
        }
        if (sc.expectedBassMidi !== undefined) {
          assert.equal(folded.lowestBassMidi, sc.expectedBassMidi, `[${sc.id}/${profileId}] lowestBassMidi`);
        }
      });
    }
  }

  it('matches locked golden reference goldens/stage4_chroma_bass.json', () => {
    assertMatchesGolden('stage4_chroma_bass', data);
  });
});
