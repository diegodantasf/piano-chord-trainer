import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAPSHOT_CASES,
  PROFILES,
  evaluateStage3,
  assertMatchesGolden,
} from './harness.mjs';

describe('Pipeline Stage 3: MIDI Harmonic & VRM Overtone Attenuation', () => {
  const { data, metricsByClip } = evaluateStage3();

  for (const sc of SNAPSHOT_CASES) {
    if (sc.isNoise) continue;
    for (const profileId of PROFILES) {
      it(`[${sc.id}/${profileId}] suppresses overtones while retaining core chord fundamentals`, () => {
        const m = metricsByClip[sc.id][profileId];

        if (sc.overtoneMidi) {
          const { before, after, dropPct } = m.overtone;
          if (before > 0.02) {
            assert.ok(
              after < before,
              `[${sc.id}/${profileId}] overtone ${sc.overtoneLabel} must attenuate (before=${before.toFixed(4)} -> after=${after.toFixed(4)})`
            );
          }
          if (profileId === 'clp845' && before > 0.02) {
            assert.ok(
              dropPct >= 45.0,
              `[${sc.id}/clp845] overtone ${sc.overtoneLabel} should drop >= 45% (got ${dropPct.toFixed(1)}%)`
            );
          }
        }

        if (sc.coreMidis) {
          const minStrong = sc.minCoreStrong ?? 3;
          assert.ok(
            m.strongChordTones >= minStrong,
            `[${sc.id}/${profileId}] at least ${minStrong} core fundamental(s) preserved >= 0.05 (got ${m.strongChordTones})`
          );
        }
      });
    }
  }

  it('matches locked golden reference goldens/stage3_harmonic_clean.json', () => {
    assertMatchesGolden('stage3_harmonic_clean', data);
  });
});
