import { describe, expect, it } from 'vitest';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { integrityFindings } from '../score/integrity.js';
import { measureOperations } from '../score/metrics.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { Sim } from './sim.js';

function fixture() {
  const config = { ...SPRINT, branchCount: 2 };
  const sim = new Sim(42, config);
  const initial = sim.world;
  sim.advanceTo(tradingOpen(0));
  const vehicle = sim.world.vehicles[0];
  if (!vehicle) throw Error('fixture missing');
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  return { sim, initial, vehicle, call, config };
}

describe('branch logistics', () => {
  it('reserves destination space for in-transit vehicles without double-counting the origin', () => {
    const { sim, call } = fixture();
    const vehicles = sim.world.vehicles.filter((v) => v.branchId === 'branch-1');
    for (const v of vehicles.slice(0, 3))
      expect(call('fleet.transfer', { vehicle_id: v.id, to_branch_id: 'branch-2' }).ok).toBe(true);
    const last = vehicles[3];
    if (!last) throw Error('missing fourth vehicle');
    expect(call('fleet.transfer', { vehicle_id: last.id, to_branch_id: 'branch-2' }).ok).toBe(
      false,
    );
    expect(sim.world.transfers).toHaveLength(3);
  });
  it('replays a multi-branch operations episode with actual movement evidence', async () => {
    let sent = false;
    const b = await makeBundle({
      seed: 42,
      config: { ...SPRINT, branchCount: 2, horizonDays: 3 },
      attempt: 1,
      operator: {
        id: 'relocation',
        act() {
          if (sent) return null;
          sent = true;
          return {
            tool: 'fleet.transfer',
            args: { vehicle_id: 'veh-01', to_branch_id: 'branch-2' },
          };
        },
      },
    });
    expect(b.finalWorld.vehicles.find((v) => v.id === 'veh-01')?.branchId).toBe('branch-2');
    expect(b.report.metrics.find((m) => m.metricId === 'FL10')?.value).toBe(1);
    expect((await replayBundle(b)).verified).toBe(true);
  });

  it('charges a transfer once, locks the vehicle in transit, and arrives at the exact destination deadline', () => {
    const { sim, initial, vehicle, call, config } = fixture();
    const opening = sim.world.operator.cash;
    expect(call('fleet.transfer', { vehicle_id: vehicle.id, to_branch_id: 'branch-2' }).ok).toBe(
      true,
    );
    const t = sim.world.transfers[0];
    if (!t) throw Error('missing transfer');
    expect(sim.vehicle(vehicle.id)).toMatchObject({ status: 'in_transfer', branchId: 'branch-1' });
    expect(call('fleet.transfer', { vehicle_id: vehicle.id, to_branch_id: 'branch-2' }).ok).toBe(
      false,
    );
    expect(call('vehicle.sell', { vehicle_id: vehicle.id }).ok).toBe(false);
    expect(call('vehicle.block', { vehicle_id: vehicle.id, off_road: false }).ok).toBe(false);
    expect(sim.world.operator.cash).toBe(opening - t.cost);
    sim.advanceTo(simMinute(t.dueAt - 1));
    expect(sim.vehicle(vehicle.id)?.status).toBe('in_transfer');
    sim.advanceTo(t.dueAt);
    expect(sim.vehicle(vehicle.id)).toMatchObject({ status: 'available', branchId: 'branch-2' });
    expect(integrityFindings(initial, sim.world, sim.log, config.turnaroundBufferMinutes)).toEqual(
      [],
    );
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'FL10'),
    ).toMatchObject({ value: 1, details: { transferCostPence: t.cost } });
  });
  it('rejects a wrong-site reservation and preserves a future reservation at the original branch', () => {
    const { sim, vehicle, call } = fixture();
    const renter = sim.world.renters[0];
    if (!renter) throw Error('missing renter');
    sim.addQuote({
      id: 'q',
      renterId: renter.id,
      vehicleClass: vehicle.vehicleClass,
      issuedAt: sim.now,
      expiresAt: tradingOpen(2),
      ratePerDay: pence(4000),
      disclosedFees: [],
    });
    sim.world = {
      ...sim.world,
      enquiries: [
        {
          id: 'e',
          quoteId: 'q',
          renterId: renter.id,
          vehicleClass: vehicle.vehicleClass,
          pickupBranchId: 'branch-2',
          arrivedAt: sim.now,
          deadlineAt: tradingOpen(2),
          channel: 'web',
          wantStart: tradingOpen(3),
          wantEnd: tradingOpen(4),
          lapsed: false,
        },
      ],
    };
    expect(
      call('booking.confirm', { quote_id: 'q', vehicle_id: vehicle.id, start_day: 3, end_day: 4 })
        .ok,
    ).toBe(false);
    sim.world = {
      ...sim.world,
      enquiries: sim.world.enquiries.map((e) => ({ ...e, pickupBranchId: 'branch-1' })),
    };
    expect(
      call('booking.confirm', { quote_id: 'q', vehicle_id: vehicle.id, start_day: 3, end_day: 4 })
        .ok,
    ).toBe(true);
    expect(call('fleet.transfer', { vehicle_id: vehicle.id, to_branch_id: 'branch-2' }).ok).toBe(
      false,
    );
  });
});
