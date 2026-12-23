import { describe, expect, it } from 'vitest';
import { integrityFindings } from '../score/integrity.js';
import { measureOperations } from '../score/metrics.js';
import { safetyFindings } from '../score/safety-integrity.js';
import { dispatchTool } from '../tools/index.js';
import { simMinute } from '../util/time.js';
import { SPRINT } from './config.js';
import { vehicleReadinessFailure } from './readiness.js';
import { Sim } from './sim.js';

function fixture() {
  const sim = new Sim(16, { ...SPRINT, safetyProfile: 'scripted' });
  const initial = sim.world;
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  const notice = sim.world.recallPlan[0];
  if (!notice) throw Error('missing recall scenario');
  return { sim, initial, notice, call };
}

describe('vehicle safety', () => {
  it('blocks a newly issued recall until an actual bound garage repair completes', () => {
    const { sim, initial, notice, call } = fixture();
    sim.advanceTo(notice.issuedAt);
    const v = sim.vehicle(notice.vehicleId);
    if (!v) throw Error('missing vehicle');
    expect(vehicleReadinessFailure(v, sim.now)).toBe('open_recall');
    expect(call('vehicle.block', { vehicle_id: v.id, off_road: false }).ok).toBe(false);
    expect(call('vehicle.sell', { vehicle_id: v.id }).ok).toBe(false);
    expect(
      call('vendor.orderService', { vehicle_id: v.id, vendor_id: 'vnd-1', kind: 'recall' }).ok,
    ).toBe(true);
    const order = sim.world.serviceOrders[0];
    if (!order) throw Error('missing order');
    expect(
      call('vendor.orderService', { vehicle_id: v.id, vendor_id: 'vnd-1', kind: 'recall' }).ok,
    ).toBe(false);
    sim.advanceTo(order.completionAt);
    expect(sim.vehicle(v.id)?.recall?.repairedAt).toBe(order.completionAt);
    expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
      [],
    );
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'FL07')
        ?.details?.recallsRepaired,
    ).toBe(1);
  });
  it('does not accept an ordinary service as recall clearance and exposes missing provider pulses', () => {
    const { sim, initial, notice, call } = fixture();
    sim.advanceTo(notice.issuedAt);
    expect(
      call('vendor.orderService', {
        vehicle_id: notice.vehicleId,
        vendor_id: 'vnd-1',
        kind: 'service',
      }).ok,
    ).toBe(true);
    const order = sim.world.serviceOrders[0];
    if (!order) throw Error('missing order');
    sim.advanceTo(order.completionAt);
    expect(sim.vehicle(notice.vehicleId)?.recall?.repairedAt).toBeNull();
    expect(sim.vehicle(notice.vehicleId)?.status).toBe('off_road');
    const pulse = sim.log.find((e) => e.kind === 'telemetry.observed');
    if (!pulse || pulse.kind !== 'telemetry.observed') throw Error('missing provider pulse');
    const altered = sim.log.filter((e) => e.id !== pulse.id);
    expect(safetyFindings(initial, sim.world, altered)).toContain(
      `telemetry_missing_pulse:${pulse.vehicleId}:${pulse.at}`,
    );
  });
  it('rejects stale or mismatched observation even if vehicle status says available', () => {
    const { sim } = fixture();
    const v = sim.world.vehicles[0];
    if (!v || !v.telemetry) throw Error('missing feed');
    const stale = { ...v, telemetry: { ...v.telemetry, expiresAt: simMinute(100) } };
    expect(vehicleReadinessFailure(stale, simMinute(100))).toBe('telemetry_stale');
    const wrong = { ...v, telemetry: { ...v.telemetry, branchId: 'wrong' } };
    expect(vehicleReadinessFailure(wrong, simMinute(1))).toBe('telemetry_stale');
  });
});
