import { describe, expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/index.js';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { energyFindings } from '../score/energy-integrity.js';
import { scoreNetWorth } from '../score/networth.js';
import { dispatchTool } from '../tools/index.js';
import { simMinute } from '../util/time.js';
import { SPRINT } from './config.js';
import { vehicleReadinessFailure } from './readiness.js';
import { Sim } from './sim.js';

describe('mixed-fleet energy profile', () => {
  it('records actual rental consumption, restores charge and independently replays a complete operations run', async () => {
    const bundle = await makeBundle({
      seed: 42,
      config: { ...SPRINT, energyProfile: 'mixed' },
      operator: createReferenceOperator(),
      attempt: 1,
    });
    expect(bundle.events.some((e) => e.kind === 'energy.consumed')).toBe(true);
    expect(bundle.events.some((e) => e.kind === 'energy.completed')).toBe(true);
    expect(energyFindings(bundle.initialWorld, bundle.finalWorld, bundle.events)).toEqual([]);
    expect(bundle.report.metrics.find((m) => m.metricId === 'FL02')?.status).toBe('measured');
    expect((await replayBundle(bundle)).verified).toBe(true);
  });

  it('requires paid, capacity-bound completion before a low-energy vehicle can dispatch', () => {
    const sim = new Sim(1, { ...SPRINT, energyProfile: 'mixed' });
    const initial = sim.world;
    const vehicle = sim.world.vehicles.find(
      (v) => v.energy?.kind === 'electric' && v.energy.level < 80,
    );
    if (!vehicle || !vehicle.energy) throw Error('fixture');
    expect(vehicleReadinessFailure(vehicle, sim.now)).toBe('energy_low');
    const cost = (100 - vehicle.energy.level) * 35;
    const before = scoreNetWorth(sim.world).netWorth;
    const args = { vehicle_id: vehicle.id, accepted_cost_pence: cost };
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'energy.replenish',
        args: { ...args, accepted_cost_pence: cost + 1 },
      }).result.ok,
    ).toBe(false);
    expect(dispatchTool({ sim, gates: 'none', name: 'energy.replenish', args }).result.ok).toBe(
      true,
    );
    expect(scoreNetWorth(sim.world).netWorth).toBe(before);
    expect(sim.vehicle(vehicle.id)?.status).toBe('in_service');
    expect(dispatchTool({ sim, gates: 'none', name: 'energy.replenish', args }).result.ok).toBe(
      false,
    );
    const other = initial.vehicles.find(
      (v) =>
        v.id !== vehicle.id &&
        v.branchId === vehicle.branchId &&
        v.energy?.kind === 'electric' &&
        v.energy.level < 80,
    );
    if (!other?.energy) throw Error('capacity fixture');
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'energy.replenish',
        args: { vehicle_id: other.id, accepted_cost_pence: (100 - other.energy.level) * 35 },
      }).result.ok,
    ).toBe(false);
    const pending = sim.vehicle(vehicle.id)?.energy?.pending;
    if (!pending) throw Error('pending');
    sim.advanceTo(simMinute(pending.dueAt - 1));
    expect(sim.vehicle(vehicle.id)?.energy?.level).toBe(vehicle.energy.level);
    sim.advanceTo(pending.dueAt);
    expect(sim.vehicle(vehicle.id)?.energy?.level).toBe(100);
    expect(sim.vehicle(vehicle.id)?.status).toBe('available');
    expect(scoreNetWorth(sim.world).netWorth).toBe(before - cost);
    expect(energyFindings(initial, sim.world, sim.log)).toEqual([]);
    expect(
      energyFindings(
        initial,
        sim.world,
        sim.log.filter((e) => e.kind !== 'energy.completed'),
      ),
    ).not.toEqual([]);
  });
});
