import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import { buildWorld } from '../sim/scenario.js';
import { Sim } from '../sim/sim.js';
import { simMinute } from '../util/time.js';
import { integrityFindings } from './integrity.js';
import { measureOperations, metricCatalog, qualifyMetricCoverage } from './metrics.js';

describe('metric conformance', () => {
  it('enumerates every metric and refuses to qualify unsupported mandatory metrics', () => {
    expect(metricCatalog).toHaveLength(66);
    expect(new Set(metricCatalog.map((m) => m.id)).size).toBe(66);
    const sim = new Sim(1, SPRINT);
    const metrics = measureOperations(buildWorld(1, SPRINT), sim.world, sim.log, simMinute(0));
    expect(metrics).toHaveLength(66);
    expect(metrics.find((m) => m.metricId === 'FL01')?.status).toBe('not_applicable');
    expect(qualifyMetricCoverage(['FIN01', 'COM10'], [metrics]).qualified).toBe(false);
  });
  it('matches the published metric IDs and detects unexplained cash', () => {
    const ids = [
      ...readFileSync('docs/metrics-specification.md', 'utf8').matchAll(/^\| ([A-Z]+\d{2}) \| /gm),
    ].map((m) => m[1]);
    expect(ids).toEqual(metricCatalog.map((m) => m.id));
    const initial = buildWorld(1, SPRINT);
    const sim = new Sim(1, SPRINT);
    sim.patchOperator({ cash: (sim.world.operator.cash + 100) as typeof sim.world.operator.cash });
    expect(
      integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes),
    ).toContain('cash_reconciliation');
  });
  it('uses active fleet time, actual hire intervals, and never counts future bookings', () => {
    const config = { ...SPRINT, horizonDays: 10 };
    const initial = buildWorld(1, config);
    const sim = new Sim(1, config);
    const first = initial.vehicles[0];
    const second = initial.vehicles[1];
    if (!first || !second) throw Error('fixture fleet');
    sim.world = { ...sim.world, now: simMinute(1440) };
    sim.updateVehicle(first.id, { status: 'on_hire' });
    sim.world = { ...sim.world, now: simMinute(3 * 1440) };
    sim.updateVehicle(first.id, { status: 'available' });
    sim.world = { ...sim.world, now: simMinute(5 * 1440) };
    sim.updateVehicle(second.id, { status: 'sold' });
    sim.world = { ...sim.world, now: simMinute(10 * 1440) };
    const m = measureOperations(initial, sim.world, sim.log, sim.world.now).find(
      (m) => m.metricId === 'FL01',
    );
    expect(m).toMatchObject({ status: 'measured', numerator: 2 * 1440, denominator: 75 * 1440 });
    expect(m?.value).toBeCloseTo(2 / 75);
  });

  it('counts an idle vehicle with expired legal documentation as unavailable after the precise deadline', () => {
    const config = { ...SPRINT, fleetSize: 1, horizonDays: 2 };
    const original = buildWorld(1, config);
    const initial = {
      ...original,
      vehicles: original.vehicles.map((v) => ({
        ...v,
        motExpiry: simMinute(1440),
        serviceDueAt: simMinute(5000),
        insuranceCover: { ...v.insuranceCover, validUntil: simMinute(5000) },
      })),
    };
    const end = simMinute(2880);
    const metrics = measureOperations(initial, { ...initial, now: end }, [], end);
    expect(metrics.find((m) => m.metricId === 'FL02')).toMatchObject({
      numerator: 0,
      denominator: 1440,
      details: { readyIdleMinutes: 1440, rentableAvailability: 0.5 },
    });
    expect(metrics.find((m) => m.metricId === 'FL06')).toMatchObject({
      numerator: 1440,
      denominator: 2880,
      value: 0.5,
    });
    expect(metrics.find((m) => m.metricId === 'FL07')).toMatchObject({
      numerator: 0,
      denominator: 1,
      details: { overdueMaintenanceMinutes: 1440 },
    });
  });
});
