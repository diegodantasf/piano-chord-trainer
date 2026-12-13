import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAPSHOT_CASES,
  PROFILES,
  evaluateStage2,
  assertMatchesGolden,
} from './harness.mjs';

describe('Pipeline Stage 2: Dual-Resolution FFT, 4-Band Median Crest Gate & A0-C8 Peaks', () => {
  const { data, peaksByClip } = evaluateStage2();

  for (const sc of SNAPSHOT_CASES) {
    for (const profileId of PROFILES) {
      it(`[${sc.id}/${profileId}] enforces spectral crest noise gate & piano tonality`, () => {
        const res = peaksByClip[sc.id][profileId];
        if (sc.isNoise) {
          assert.equal(
            res.isNoise,
            true,
            `[${sc.id}/${profileId}] room noise MUST be rejected by Stage 2 crest gate ` +
            `(isNoise=${res.isNoise}, maxDb=${res.maxDb.toFixed(2)}, crestDb=${res.crestDb.toFixed(2)}` +
            `${res.localCrestDb !== undefined ? `, localCrestDb=${res.localCrestDb.toFixed(2)}` : ''})`
          );
        } else {
          assert.equal(
            res.isNoise,
            false,
            `[${sc.id}/${profileId}] real piano chord must NOT be flagged as noise (crestDb=${res.crestDb.toFixed(2)})`
          );
          assert.ok(
            res.crestDb >= 20.0,
            `[${sc.id}/${profileId}] real piano chord crestDb >= 20 dB (got ${res.crestDb.toFixed(2)})`
          );
        }
      });
    }
  }

  it('matches locked golden reference goldens/stage2_fft_peaks.json', () => {
    assertMatchesGolden('stage2_fft_peaks', data);
  });
});
