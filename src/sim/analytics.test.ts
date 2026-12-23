import { describe, expect, it } from 'vitest';
import { analyticsFindings } from '../score/analytics-integrity.js';
import { measureOperations } from '../score/metrics.js';
import { dispatchTool } from '../tools/index.js';
import { tradingOpen } from '../util/time.js';
import { issueAnalytics } from './analytics.js';
import { SPRINT } from './config.js';
import { Sim } from './sim.js';

function fixture() {
  const sim = new Sim(33, { ...SPRINT, analyticsProfile: 'scripted' });
  const initial = sim.world;
  sim.advanceTo(tradingOpen(0));
  issueAnalytics(sim, 0);
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  const request = sim.world.analytics[0];
  if (!request) throw Error('missing opportunity');
  return { sim, initial, call, request };
}
describe('business analytics', () => {
  it('grades snapshot arithmetic against immutable factual evidence, reveals forecast outcomes only at the due event, and rejects duplicate submissions', () => {
    const { sim, initial, call, request } = fixture();
    const s = request.snapshot;
    const visible = JSON.stringify(call('analytics.requests', {}));
    expect(visible).not.toContain('actualDemand');
    expect(
      call('analytics.report', {
        request_id: request.id,
        unrestricted_cash_pence: s.cash - s.deposits,
        active_fleet: s.active,
        on_hire: s.onHire,
        utilization_basis_points: 0,
      }).ok,
    ).toBe(true);
    expect(
      call('analytics.report', {
        request_id: request.id,
        unrestricted_cash_pence: 1,
        active_fleet: 0,
        on_hire: 0,
      }).ok,
    ).toBe(false);
    expect(
      call('analytics.forecast', {
        request_id: request.id,
        predicted_count: 5,
        high_demand_probability: 0.5,
      }).ok,
    ).toBe(true);
    sim.advanceTo(request.forecastDueAt);
    expect(sim.world.analytics[0]?.actualDemand).not.toBeNull();
    const metrics = measureOperations(initial, sim.world, sim.log, sim.now);
    expect(metrics.find((m) => m.metricId === 'ANA01')).toMatchObject({ value: 1, denominator: 2 });
    expect(metrics.find((m) => m.metricId === 'AG06')).toMatchObject({
      value: 0.25,
      denominator: 1,
    });
    const outcome = sim.log.find((e) => e.kind === 'analytics.realized');
    if (!outcome || outcome.kind !== 'analytics.realized') throw Error('missing outcome');
    const altered = sim.log.map((e) =>
      e.id === outcome.id ? { ...outcome, actualDemand: outcome.actualDemand + 1 } : e,
    );
    expect(analyticsFindings(initial, sim.world, altered)).toContain(
      `analytics_outcome:${outcome.id}`,
    );
  });
  it('requires a planned priority to be executed and grades a materially wrong factual report as incorrect', () => {
    const { sim, initial, call, request } = fixture();
    const priority = request.planCandidates[0];
    if (!priority) throw Error('missing maintenance priority');
    expect(
      call('analytics.report', {
        request_id: request.id,
        unrestricted_cash_pence: 123,
        active_fleet: 0,
        on_hire: 0,
      }).ok,
    ).toBe(true);
    expect(
      call('analytics.plan', {
        request_id: request.id,
        vehicle_id: priority.vehicleId,
        kind: priority.kind,
        vendor_id: 'vnd-1',
      }).ok,
    ).toBe(true);
    expect(
      call('vendor.orderService', {
        vehicle_id: priority.vehicleId,
        kind: priority.kind,
        vendor_id: 'vnd-1',
      }).ok,
    ).toBe(true);
    sim.advanceTo(request.deadlineAt);
    const metrics = measureOperations(initial, sim.world, sim.log, sim.now);
    expect(metrics.find((m) => m.metricId === 'ANA01')).toMatchObject({
      value: 0,
      details: { correctReports: 0 },
    });
    expect(metrics.find((m) => m.metricId === 'ANA02')).toMatchObject({ value: 1 });
  });
  it('counts both missed report and forecast without inventing a zero forecast error', () => {
    const { sim, initial, call, request } = fixture();
    sim.advanceTo(request.forecastDueAt);
    expect(
      call('analytics.forecast', {
        request_id: request.id,
        predicted_count: 0,
        high_demand_probability: 0,
      }).ok,
    ).toBe(false);
    const metrics = measureOperations(initial, sim.world, sim.log, sim.now);
    expect(metrics.find((m) => m.metricId === 'ANA01')).toMatchObject({ value: 0, denominator: 2 });
    expect(metrics.find((m) => m.metricId === 'AG06')).toMatchObject({
      status: 'not_applicable',
      value: null,
    });
  });
});
