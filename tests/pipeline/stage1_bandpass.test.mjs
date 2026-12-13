import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAPSHOT_CASES,
  evaluateStage1,
  assertMatchesGolden,
} from './harness.mjs';

describe('Pipeline Stage 1: 4th-Order Butterworth 52-3000 Hz Bandpass', () => {
  const { data, filteredByClip, transferResponseDb } = evaluateStage1();

  it('matches analytical 4th-order Butterworth stopband & passband transfer response at 48 kHz', () => {
    assert.ok(transferResponseDb['30Hz'] <= -18.0, `30Hz stopband <= -18 dB (got ${transferResponseDb['30Hz']})`);
    assert.ok(transferResponseDb['40Hz'] <= -9.0, `40Hz stopband <= -9 dB (got ${transferResponseDb['40Hz']})`);
    assert.ok(
      Math.abs(transferResponseDb['52Hz'] - (-3.01)) <= 0.15,
      `52Hz HPF -3dB corner: actual=${transferResponseDb['52Hz']}, expected=-3.01 (±0.15)`
    );
    assert.ok(
      transferResponseDb['65.4Hz'] >= -1.0 && transferResponseDb['65.4Hz'] <= 0.2,
      `C2 65.4Hz passband flat (got ${transferResponseDb['65.4Hz']})`
    );
    assert.ok(Math.abs(transferResponseDb['440Hz']) <= 0.1, `440Hz passband flat (got ${transferResponseDb['440Hz']})`);
    assert.ok(Math.abs(transferResponseDb['1318.5Hz']) <= 0.15, `E6 1318.5Hz passband flat (got ${transferResponseDb['1318.5Hz']})`);
    assert.ok(
      Math.abs(transferResponseDb['3000Hz'] - (-3.01)) <= 0.15,
      `3000Hz LPF -3dB corner: actual=${transferResponseDb['3000Hz']}, expected=-3.01 (±0.15)`
    );
    assert.ok(transferResponseDb['4500Hz'] <= -14.0, `4500Hz stopband <= -14 dB (got ${transferResponseDb['4500Hz']})`);
    assert.ok(transferResponseDb['5500Hz'] <= -21.0, `5500Hz stopband <= -21 dB (got ${transferResponseDb['5500Hz']})`);
  });

  for (const sc of SNAPSHOT_CASES) {
    it(`[${sc.id}] attenuates out-of-band interference while keeping 52-3000 Hz passband flat`, () => {
      const { bandDeltaDb, probeDeltasDb } = filteredByClip[sc.id];

      for (const pr of sc.probes) {
        const delta = probeDeltasDb[pr.label].deltaDb;
        if (pr.kind === 'stop_low') {
          assert.ok(delta <= -15.0, `[${sc.id}] ${pr.label} must drop >= 15 dB (got ${delta} dB)`);
        } else if (pr.kind === 'stop_low_38') {
          assert.ok(delta <= -10.0, `[${sc.id}] ${pr.label} must drop >= 10 dB (got ${delta} dB)`);
        } else if (pr.kind === 'stop_high') {
          assert.ok(delta <= -17.0, `[${sc.id}] ${pr.label} must drop >= 17 dB (got ${delta} dB)`);
        } else if (pr.kind === 'pass_low') {
          assert.ok(delta >= -1.0 && delta <= 0.3, `[${sc.id}] ${pr.label} passband flatness [-1.0,+0.3] dB (got ${delta} dB)`);
        } else if (pr.kind === 'pass_mid' || pr.kind === 'pass_high') {
          assert.ok(Math.abs(delta) <= 0.35, `[${sc.id}] ${pr.label} passband flatness ±0.35 dB (got ${delta} dB)`);
        }
      }

      assert.ok(
        Math.abs(bandDeltaDb.pass52to3000Hz) <= 0.35,
        `[${sc.id}] 52-3000Hz passband delta within ±0.35 dB (got ${bandDeltaDb.pass52to3000Hz} dB)`
      );
    });
  }

  it('matches locked golden reference goldens/stage1_bandpass.json', () => {
    assertMatchesGolden('stage1_bandpass', data);
  });
});
