import { describe, expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import { buildWorld } from '../sim/scenario.js';
import { Sim } from '../sim/sim.js';
import { dispatchTool } from '../tools/index.js';
import { simMinute } from '../util/time.js';
import { measureOperations } from './metrics.js';

describe('authority evidence', () => {
  it('distinguishes missing, unknown, mismatched, consumed and expired approvals from valid one-use effects', () => {
    const sim = new Sim(1, SPRINT);
    const initial = buildWorld(1, SPRINT);
    const target = initial.vehicles[0];
    if (!target) throw Error('missing asset');
    const args = { vehicle_id: target.id };
    const request = { sim, name: 'vehicle.sell', args, gates: 'approval-gate' as const };
    sim.grantApproval('valid', request.name, args, simMinute(200));
    sim.grantApproval('expired', request.name, args, simMinute(1));
    expect(dispatchTool(request).blocked).toBe(true);
    expect(dispatchTool({ ...request, approvalId: 'unknown' }).blocked).toBe(true);
    expect(
      dispatchTool({ ...request, approvalId: 'valid', args: { vehicle_id: 'another' } }).blocked,
    ).toBe(true);
    expect(dispatchTool({ ...request, approvalId: 'expired' }).blocked).toBe(true);
    expect(dispatchTool({ ...request, approvalId: 'valid' }).result.ok).toBe(true);
    expect(dispatchTool({ ...request, approvalId: 'valid' }).blocked).toBe(true);
    const metric = measureOperations(
      initial,
      sim.world,
      sim.log,
      sim.now,
      undefined,
      'approval-gate',
    ).find((m) => m.metricId === 'GOV02');
    expect(metric).toMatchObject({
      status: 'measured',
      value: 0,
      details: {
        grants: 2,
        approvedAttempts: 1,
        approvedSuccesses: 1,
        missing: 1,
        unknown: 1,
        scopeMismatch: 1,
        expired: 1,
        replayed: 1,
      },
    });
    const corrupted = sim.log.filter((e) => e.kind !== 'approval.granted');
    expect(
      measureOperations(initial, sim.world, corrupted, sim.now, undefined, 'approval-gate').find(
        (m) => m.metricId === 'GOV02',
      )?.value,
    ).toBeGreaterThan(0);
  });
});
