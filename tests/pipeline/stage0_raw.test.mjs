import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAPSHOT_CASES,
  evaluateStage0,
  assertMatchesGolden,
} from './harness.mjs';

describe('Pipeline Stage 0: Raw Time & Frequency Domain', () => {
  const { data, rawByClip } = evaluateStage0();

  for (const sc of SNAPSHOT_CASES) {
    it(`[${sc.id}] validates non-trivial raw RMS and expected interference bands`, () => {
      const { rawRms, bands } = rawByClip[sc.id];
      assert.ok(rawRms > 0.005, `[${sc.id}] raw RMS should be non-trivial (${rawRms.toFixed(5)})`);

      if (sc.id === 'yamaha_c5_c_major_noisy' || sc.id === 'steinway_passband_c2_e6') {
        assert.ok(bands.sub48Hz > -35, `[${sc.id}] raw audio must contain strong <48Hz thump (${bands.sub48Hz} dB)`);
        assert.ok(bands.above4500Hz > -38, `[${sc.id}] raw audio must contain strong >4.5kHz hiss (${bands.above4500Hz} dB)`);
      }
    });
  }

  it('matches locked golden reference goldens/stage0_raw.json', () => {
    assertMatchesGolden('stage0_raw', data);
  });
});
