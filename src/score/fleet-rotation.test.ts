import { describe, expect, it } from 'vitest';
import { realizableVehicleValue } from '../economy/index.js';
import { SPRINT } from '../sim/config.js';
import { advanceOvernight } from '../sim/engine.js';
import { buildWorld } from '../sim/scenario.js';
import { Sim } from '../sim/sim.js';
import { dispatchTool } from '../tools/index.js';
import { simMinute } from '../util/time.js';
import { measureOperations } from './metrics.js';

describe('fleet rotation metric', () => {
  it('separates calendar depreciation and finance charges from a condition impairment', () => {
    const initial = buildWorld(1, SPRINT);
    const sim = new Sim(1, SPRINT);
    advanceOvernight(sim);
    const v = sim.world.vehicles[0];
    if (!v) throw Error('missing asset');
    sim.updateVehicle(v.id, { condition: v.condition - 10 });
    sim.advanceTo(simMinute(1440));
    const metric = measureOperations(initial, sim.world, sim.log, sim.now).find(
      (m) => m.metricId === 'FL11',
    );
    expect(metric?.status).toBe('measured');
    expect(metric?.details?.calendarDepreciationPence).toBeGreaterThan(0);
    expect(metric?.details?.mileageConditionLossPence).toBeGreaterThan(0);
    expect(metric?.details?.dailyFleetFinanceChargesPence).toBeGreaterThan(0);
    expect(metric?.details?.closingUnits).toBe(initial.vehicles.length);
  });

  it('binds actual proceeds and disposal loss to the sold asset and measures holding time', () => {
    const initial = buildWorld(1, SPRINT);
    const sim = new Sim(1, SPRINT);
    const v = initial.vehicles[0];
    if (!v) throw Error('missing vehicle');
    sim.world = { ...sim.world, now: simMinute(1440) };
    const before = realizableVehicleValue(v);
    const result = dispatchTool({
      sim,
      name: 'vehicle.sell',
      args: { vehicle_id: v.id },
      gates: 'none',
    });
    expect(result.result.ok).toBe(true);
    const metric = measureOperations(initial, sim.world, sim.log, sim.now).find(
      (m) => m.metricId === 'FL11',
    );
    expect(metric).toMatchObject({
      status: 'measured',
      details: {
        sales: 1,
        disposalCarryingValuePence: before,
        saleProceedsPence: Math.round(before * 0.92),
        disposalGainLossPence: Math.round(before * 0.92) - before,
        meanDisposedHoldDays: 1,
      },
    });
    const invalid = sim.log.map((e) =>
      e.kind === 'ledger.posted' && e.originKind === 'vehicle.sell'
        ? { ...e, vehicleId: initial.vehicles[1]?.id ?? 'unknown' }
        : e,
    );
    expect(
      measureOperations(initial, sim.world, invalid, sim.now).find((m) => m.metricId === 'FL11')
        ?.status,
    ).toBe('unavailable');
  });
});
