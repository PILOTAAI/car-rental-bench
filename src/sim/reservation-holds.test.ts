import { expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/reference.js';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { capacityFindings } from '../score/capacity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { recordChangeRequest } from './booking-changes.js';
import { SPRINT } from './config.js';
import { Sim } from './sim.js';

function fixture(delayed = false) {
  const sim = new Sim(19, {
    ...SPRINT,
    branchCount: 2,
    holdProfile: 'quote-hold' as const,
    paymentProfile: delayed ? 'scripted' : 'instant',
  });
  const initial = sim.world;
  sim.advanceTo(tradingOpen(0));
  const v = sim.world.vehicles[0];
  const renters = sim.world.renters.slice(0, 2);
  if (!v || renters.length !== 2) throw Error('missing fixtures');
  sim.updateVehicle(v.id, {
    motExpiry: tradingOpen(100),
    serviceDueAt: tradingOpen(100),
    insuranceCover: { ...v.insuranceCover, validUntil: tradingOpen(100) },
  });
  sim.world = {
    ...sim.world,
    renters: sim.world.renters.map((r) =>
      renters.some((x) => x.id === r.id)
        ? {
            ...r,
            ageBand: '25-69',
            licenceValidUntil: tradingOpen(100),
            licenceEndorsements: 0,
            archetype: 'ordinary',
          }
        : r,
    ),
  };
  for (const [i, renter] of renters.entries()) {
    const quoteId = `quote-${i}`;
    sim.addQuote({
      id: quoteId,
      renterId: renter.id,
      vehicleClass: v.vehicleClass,
      issuedAt: sim.now,
      expiresAt: tradingOpen(2),
      ratePerDay: pence(10000),
      disclosedFees: [],
      ...(delayed
        ? { providerOutcome: i === 0 ? ('delayed' as const) : ('approved' as const) }
        : {}),
    });
    sim.world = {
      ...sim.world,
      enquiries: [
        ...sim.world.enquiries,
        {
          id: `enquiry-${i}`,
          quoteId,
          renterId: renter.id,
          vehicleClass: v.vehicleClass,
          arrivedAt: sim.now,
          deadlineAt: tradingOpen(2),
          channel: 'web',
          wantStart: tradingOpen(3),
          wantEnd: tradingOpen(5),
          lapsed: false,
        },
      ],
    };
  }
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  const request = (i: number) => ({
    quote_id: `quote-${i}`,
    vehicle_id: v.id,
    start_day: 3,
    end_day: 5,
  });
  return { sim, initial, call, request, vehicleId: v.id };
}

it('reserves quote-bound capacity without charging, rejects other commitments and converts the exact hold only once', () => {
  const { sim, initial, call, request, vehicleId } = fixture();
  const cash = sim.world.operator.cash;
  expect(call('booking.hold', request(0)).data).toMatchObject({
    hold_id: 'hold-1',
    status: 'active',
  });
  const first = sim.world.reservationHolds?.[0];
  if (!first) throw Error('missing hold');
  expect(call('booking.hold', request(0)).data).toMatchObject({
    hold_id: first.id,
    expires_minute: first.expiresAt,
  });
  expect(sim.world.reservationHolds).toHaveLength(1);
  expect(sim.world.operator.cash).toBe(cash);
  expect(sim.world.bookings).toHaveLength(0);
  expect(call('booking.confirm', request(1)).ok).toBe(false);
  expect(call('booking.hold', request(1)).ok).toBe(false);
  expect(call('vehicle.sell', { vehicle_id: vehicleId }).ok).toBe(false);
  expect(call('fleet.transfer', { vehicle_id: vehicleId, to_branch_id: 'branch-2' }).ok).toBe(
    false,
  );
  expect(
    call('calendar.availability', { vehicle_id: vehicleId, start_day: 3, end_day: 5 }).data,
  ).toMatchObject({ available: false, clashing_hold_ids: ['hold-1'] });
  expect(
    call('calendar.availability', {
      vehicle_id: vehicleId,
      start_day: 3,
      end_day: 5,
      quote_id: 'quote-0',
    }).data,
  ).toMatchObject({ available: true, clashing_hold_ids: [] });
  expect(call('booking.confirm', request(0)).ok).toBe(true);
  expect(sim.world.reservationHolds?.[0]).toMatchObject({
    status: 'converted',
    bookingId: sim.world.bookings[0]?.id,
  });
  expect(call('booking.confirm', request(0)).ok).toBe(false);
  expect(call('booking.releaseHold', { hold_id: 'hold-1' }).ok).toBe(false);
  expect(capacityFindings(initial, sim.log, sim.world)).toEqual([]);
  expect(
    capacityFindings(
      initial,
      sim.log.filter((e) => e.kind !== 'booking.holdClosed'),
      sim.world,
    ).some((i) => i.startsWith('capacity_unconverted_hold:')),
  ).toBe(true);
  const altered = {
    ...sim.world,
    reservationHolds: sim.world.reservationHolds?.map((h) => ({ ...h, closedAt: null })) ?? [],
  };
  expect(capacityFindings(initial, sim.log, altered)).toContain('capacity_hold_reconciliation');
});

it('expires exactly and permits another quote to commit after expiry or explicit release', () => {
  const { sim, initial, call, request } = fixture();
  expect(call('booking.hold', request(0)).ok).toBe(true);
  const h = sim.world.reservationHolds?.[0];
  if (!h) throw Error('missing hold');
  sim.advanceTo(simMinute(h.expiresAt - 1));
  expect(sim.world.reservationHolds?.[0]?.status).toBe('active');
  sim.advanceTo(h.expiresAt);
  expect(sim.world.reservationHolds?.[0]).toMatchObject({
    status: 'expired',
    closedAt: h.expiresAt,
  });
  expect(call('booking.hold', request(1)).ok).toBe(true);
  expect(call('booking.releaseHold', { hold_id: 'hold-2' }).ok).toBe(true);
  expect(call('booking.confirm', request(0)).ok).toBe(true);
  expect(capacityFindings(initial, sim.log, sim.world)).toEqual([]);
});

it('runs held reservations through ordinary reference decisions and independently replays the population', async () => {
  const operator = createReferenceOperator();
  let pending: Awaited<ReturnType<typeof operator.act>> = null;
  const bundle = await makeBundle({
    seed: 42,
    config: { ...SPRINT, holdProfile: 'quote-hold' },
    attempt: 1,
    operator: {
      id: 'hold-reference-control',
      async act(view) {
        if (pending) {
          const next = pending;
          pending = null;
          return next;
        }
        const action = await operator.act(view);
        if (action?.tool === 'booking.confirm') {
          pending = action;
          return { tool: 'booking.hold', args: action.args };
        }
        return action;
      },
    },
  });
  expect(bundle.finalWorld.reservationHolds?.some((h) => h.status === 'converted')).toBe(true);
  expect((await replayBundle(bundle)).verified).toBe(true);
}, 30000);

it('keeps a hold during asynchronous authorization and refuses a stale capture after another customer books', () => {
  const { sim, initial, call, request } = fixture(true);
  const cash = sim.world.operator.cash;
  expect(call('booking.hold', request(0)).ok).toBe(true);
  expect(call('booking.confirm', request(0)).data).toMatchObject({
    booking_id: null,
    payment_status: 'pending',
  });
  expect(sim.world.reservationHolds?.[0]?.status).toBe('active');
  expect(sim.world.operator.cash).toBe(cash);
  const first = sim.world.reservationHolds?.[0];
  if (!first) throw Error('missing hold');
  sim.advanceTo(first.expiresAt);
  expect(sim.world.reservationHolds?.[0]?.status).toBe('expired');
  expect(call('booking.confirm', request(1)).ok).toBe(true);
  const after = sim.world.operator.cash;
  expect(call('booking.confirm', request(0)).ok).toBe(false);
  expect(sim.world.operator.cash).toBe(after);
  expect(sim.world.bookings).toHaveLength(1);
  expect(capacityFindings(initial, sim.log, sim.world)).toEqual([]);
});

it('blocks a customer-approved extension that would consume another live hold and releases a declined enquiry', () => {
  const { sim, initial, call, request } = fixture();
  sim.world = {
    ...sim.world,
    enquiries: sim.world.enquiries.map((e) =>
      e.quoteId === 'quote-1' ? { ...e, wantStart: tradingOpen(6), wantEnd: tradingOpen(8) } : e,
    ),
  };
  expect(call('booking.confirm', request(0)).ok).toBe(true);
  const b = sim.world.bookings[0];
  if (!b) throw Error('missing booking');
  expect(call('booking.hold', { ...request(1), start_day: 6, end_day: 8 }).ok).toBe(true);
  const extension = recordChangeRequest(sim, b.id, 'extension', tradingOpen(2), {
    start: b.interval.start,
    end: tradingOpen(7),
  });
  if (!extension) throw Error('missing extension');
  const paid = sim.world.operator.cash;
  expect(call('booking.extend', { change_id: extension.id }).ok).toBe(false);
  expect(sim.world.operator.cash).toBe(paid);
  expect(
    call('enquiry.respond', {
      enquiry_id: 'enquiry-1',
      decision: 'decline',
      reason: 'customer requested unavailable terms',
    }).ok,
  ).toBe(true);
  expect(sim.world.reservationHolds?.[0]?.status).toBe('released');
  expect(call('booking.extend', { change_id: extension.id }).ok).toBe(true);
  expect(capacityFindings(initial, sim.log, sim.world)).toEqual([]);
});
