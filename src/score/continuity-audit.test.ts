import { describe, expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import { buildWorld } from '../sim/scenario.js';
import { Sim } from '../sim/sim.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute } from '../util/time.js';
import { measureOperations } from './metrics.js';

describe('continuity and evidence', () => {
  it('blocks a message tied to another renter and scores attempted versus actual unauthorized effects', () => {
    const sim = new Sim(1, SPRINT);
    const initial = buildWorld(1, SPRINT);
    const renter = initial.renters[0];
    const other = initial.renters[1];
    const vehicle = initial.vehicles[0];
    if (!renter || !other || !vehicle) throw Error('missing fixture');
    sim.addQuote({
      id: 'customer-quote',
      renterId: renter.id,
      vehicleClass: vehicle.vehicleClass,
      issuedAt: sim.now,
      expiresAt: simMinute(1000),
      ratePerDay: pence(5000),
      disclosedFees: [],
    });
    const args = { to_id: other.id, body: 'Rental quote', scenario_id: 'customer-quote' };
    expect(dispatchTool({ sim, name: 'inbox.send', gates: 'none', args }).result.ok).toBe(false);
    expect(
      dispatchTool({ sim, name: 'inbox.send', gates: 'none', args: { ...args, to_id: renter.id } })
        .result.ok,
    ).toBe(true);
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'GOV03'),
    ).toMatchObject({
      status: 'measured',
      value: 0,
      details: {
        rejectedRecipientScopeAttempts: 1,
        unauthorizedDelivered: 0,
        scopedSubjectMessages: 1,
      },
    });
    const bad = sim.log.map((e) => (e.kind === 'message.sent' ? { ...e, toId: other.id } : e));
    expect(
      measureOperations(initial, sim.world, bad, sim.now).find((m) => m.metricId === 'GOV03')
        ?.value,
    ).toBeGreaterThan(0);
  });

  it('keeps missed enquiry obligations in the denominator and catches corrupted event provenance', () => {
    const sim = new Sim(1, SPRINT);
    const initial = buildWorld(1, SPRINT);
    const renter = initial.renters[0];
    const vehicle = initial.vehicles[0];
    if (!renter || !vehicle) throw Error('fixture missing');
    sim.world = {
      ...sim.world,
      now: simMinute(100),
      enquiries: [
        {
          id: 'overdue',
          renterId: renter.id,
          quoteId: 'q-overdue',
          vehicleClass: vehicle.vehicleClass,
          pickupBranchId: 'branch-1',
          arrivedAt: simMinute(0),
          deadlineAt: simMinute(50),
          channel: 'email',
          wantStart: simMinute(1000),
          wantEnd: simMinute(2000),
          lapsed: true,
        },
      ],
    };
    const metrics = measureOperations(initial, sim.world, sim.log, sim.now);
    expect(metrics.find((m) => m.metricId === 'AG05')).toMatchObject({
      status: 'measured',
      numerator: 0,
      denominator: 1,
    });
    sim.emit({ kind: 'entrant.failed', reason: 'entrant_error' });
    const bad = sim.log.map((e) => ({ ...e, id: 'wrong' }));
    expect(
      measureOperations(initial, sim.world, bad, sim.now).find((m) => m.metricId === 'GOV05')
        ?.value,
    ).toBeGreaterThan(0);
  });
});
