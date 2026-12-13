import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAPSHOT_CASES,
  evaluateStage1,
  assertMatchesGolden,
} from './harness.mjs';

describe('Pipeline Stage 1: 6th-Order 48 Hz HPF + 8th-Order 4500 Hz LPF Butterworth Bandpass', () => {
  const { data, filteredByClip, transferResponseDb } = evaluateStage1();

  it('matches analytical 7-stage Butterworth stopband & A0-C8 passband transfer response at 48 kHz', () => {
    assert.equal(data.filterSpec.stageCount, 7, '7 biquad stages (3 HPF + 4 LPF)');
    assert.equal(data.filterSpec.highpassHz, 48);
    assert.equal(data.filterSpec.lowpassHz, 4500);
    assert.ok(transferResponseDb['25Hz'] <= -32.0, `25Hz stopband <= -32 dB (got ${transferResponseDb['25Hz']})`);
    assert.ok(transferResponseDb['30Hz'] <= -23.0, `30Hz stopband <= -23 dB (got ${transferResponseDb['30Hz']})`);
    assert.ok(transferResponseDb['38Hz'] <= -11.0, `38Hz stopband <= -11 dB (got ${transferResponseDb['38Hz']})`);
    assert.ok(transferResponseDb['40Hz'] <= -9.0, `40Hz stopband <= -9 dB (got ${transferResponseDb['40Hz']})`);
    assert.ok(
      Math.abs(transferResponseDb['48Hz'] - (-3.01)) <= 0.15,
      `48Hz HPF -3dB corner: actual=${transferResponseDb['48Hz']}, expected=-3.01 (±0.15)`
    );
    assert.ok(
      transferResponseDb['55Hz'] >= -1.0 && transferResponseDb['55Hz'] <= 0.2,
      `A1/A0-H2 55Hz passband flat (got ${transferResponseDb['55Hz']})`
    );
    assert.ok(
      transferResponseDb['65.4Hz'] >= -0.5 && transferResponseDb['65.4Hz'] <= 0.2,
      `C2 65.4Hz passband flat (got ${transferResponseDb['65.4Hz']})`
    );
    assert.ok(Math.abs(transferResponseDb['440Hz']) <= 0.1, `440Hz passband flat (got ${transferResponseDb['440Hz']})`);
    assert.ok(Math.abs(transferResponseDb['1318.5Hz']) <= 0.15, `E6 1318.5Hz passband flat (got ${transferResponseDb['1318.5Hz']})`);
    assert.ok(
      transferResponseDb['4186Hz'] >= -1.5 && transferResponseDb['4186Hz'] <= 0.2,
      `C8 4186Hz passband preserved (got ${transferResponseDb['4186Hz']})`
    );
    assert.ok(
      Math.abs(transferResponseDb['4500Hz'] - (-3.01)) <= 0.15,
      `4500Hz LPF -3dB corner: actual=${transferResponseDb['4500Hz']}, expected=-3.01 (±0.15)`
    );
    assert.ok(transferResponseDb['5500Hz'] <= -14.0, `5500Hz stopband <= -14 dB (got ${transferResponseDb['5500Hz']})`);
    assert.ok(transferResponseDb['6000Hz'] <= -20.0, `6000Hz stopband <= -20 dB (got ${transferResponseDb['6000Hz']})`);
    assert.ok(transferResponseDb['6800Hz'] <= -30.0, `6800Hz stopband <= -30 dB (got ${transferResponseDb['6800Hz']})`);
  });

  for (const sc of SNAPSHOT_CASES) {
    it(`[${sc.id}] attenuates out-of-band interference while keeping 48-4500 Hz passband flat`, () => {
      const { bandDeltaDb, probeDeltasDb } = filteredByClip[sc.id];

      for (const pr of sc.probes) {
        const delta = probeDeltasDb[pr.label].deltaDb;
        if (pr.kind === 'stop_low') {
          assert.ok(delta <= -20.0, `[${sc.id}] ${pr.label} must drop >= 20 dB (got ${delta} dB)`);
        } else if (pr.kind === 'stop_low_38') {
          assert.ok(delta <= -11.0, `[${sc.id}] ${pr.label} must drop >= 11 dB (got ${delta} dB)`);
        } else if (pr.kind === 'stop_high_5000') {
          assert.ok(delta <= -7.0, `[${sc.id}] ${pr.label} must drop >= 7 dB (got ${delta} dB)`);
        } else if (pr.kind === 'stop_high_5500') {
          assert.ok(delta <= -14.0, `[${sc.id}] ${pr.label} must drop >= 14 dB (got ${delta} dB)`);
        } else if (pr.kind === 'stop_high_6800' || pr.kind === 'stop_high') {
          assert.ok(delta <= -28.0, `[${sc.id}] ${pr.label} must drop >= 28 dB (got ${delta} dB)`);
        } else if (pr.kind === 'pass_low') {
          assert.ok(delta >= -1.0 && delta <= 0.3, `[${sc.id}] ${pr.label} passband flatness [-1.0,+0.3] dB (got ${delta} dB)`);
        } else if (pr.kind === 'pass_c8') {
          assert.ok(delta >= -2.0 && delta <= 0.3, `[${sc.id}] ${pr.label} C8 passband [-2.0,+0.3] dB (got ${delta} dB)`);
        } else if (pr.kind === 'pass_mid' || pr.kind === 'pass_high') {
          assert.ok(Math.abs(delta) <= 0.35, `[${sc.id}] ${pr.label} passband flatness ±0.35 dB (got ${delta} dB)`);
        }
      }

      const passMin = sc.id === 'steinway_high_f7_c8_triad' ? -0.60 : -0.45;
      assert.ok(
        bandDeltaDb.pass48to4500Hz >= passMin && bandDeltaDb.pass48to4500Hz <= 0.35,
        `[${sc.id}] 48-4500Hz passband delta within [${passMin}, +0.35] dB (got ${bandDeltaDb.pass48to4500Hz} dB)`
      );
    });
  }

  it('matches locked golden reference goldens/stage1_bandpass.json', () => {
    assertMatchesGolden('stage1_bandpass', data);
  });
});
