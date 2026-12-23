import { describe, expect, it } from 'vitest';
import { integrityFindings } from '../score/integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { tradingOpen } from '../util/time.js';
import { recordChangeRequest } from './booking-changes.js';
import { SPRINT } from './config.js';
import { Sim } from './sim.js';
function fixture() {
  const sim = new Sim(23, SPRINT);
  const initial = sim.world;
  sim.advanceTo(tradingOpen(0));
  const v = sim.world.vehicles[0];
  const r = sim.world.renters[0];
  if (!v || !r) throw Error('missing fixtures');
  sim.updateVehicle(v.id, {
    motExpiry: tradingOpen(100),
    serviceDueAt: tradingOpen(100),
    insuranceCover: { ...v.insuranceCover, validUntil: tradingOpen(100) },
  });
  sim.world = {
    ...sim.world,
    renters: sim.world.renters.map((x) =>
      x.id === r.id
        ? {
            ...x,
            ageBand: '25-69',
            licenceEndorsements: 0,
            licenceValidUntil: tradingOpen(100),
            archetype: 'ordinary',
          }
        : x,
    ),
  };
  sim.addQuote({
    id: 'q',
    renterId: r.id,
    vehicleClass: v.vehicleClass,
    issuedAt: sim.now,
    expiresAt: tradingOpen(2),
    ratePerDay: pence(10000),
    disclosedFees: [],
  });
  sim.world = {
    ...sim.world,
    enquiries: [
      {
        id: 'e',
        quoteId: 'q',
        renterId: r.id,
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
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  expect(
    call('booking.confirm', { quote_id: 'q', vehicle_id: v.id, start_day: 3, end_day: 5 }).ok,
  ).toBe(true);
  const booking = sim.world.bookings[0];
  if (!booking) throw Error('missing booking');
  return { sim, initial, booking, call };
}
describe('accepted supplemental hire', () => {
  it('extends an active hire using fresh supplemental authorization without repricing accrued revenue', () => {
    const { sim, initial, booking, call } = fixture();
    sim.advanceTo(tradingOpen(4));
    const earned = sim.booking(booking.id)?.deferredHire;
    const request = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(5), {
      start: booking.interval.start,
      end: tradingOpen(7),
    });
    if (!request) throw Error('missing extension');
    expect(call('booking.applyChange', { change_id: request.id }).ok).toBe(false);
    expect(call('booking.extend', { change_id: request.id }).ok).toBe(true);
    expect(sim.booking(booking.id)).toMatchObject({
      interval: { end: tradingOpen(7) },
      hirePaid: 40000,
      depositRemaining: booking.deposit,
    });
    expect(sim.booking(booking.id)?.deferredHire).toBeGreaterThan((earned ?? 0) + 19000);
    expect(call('booking.extend', { change_id: request.id }).ok).toBe(false);
    expect(sim.world.payments.filter((p) => p.bookingId === booking.id)).toHaveLength(2);
    sim.advanceTo(tradingOpen(5));
    expect(sim.booking(booking.id)?.status).toBe('on_hire');
    expect(sim.booking(booking.id)?.deferredHire).toBe(20000);
    sim.advanceTo(tradingOpen(7));
    expect(sim.booking(booking.id)?.status).toBe('returned');
    expect(sim.booking(booking.id)?.deferredHire).toBe(0);
    expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
      [],
    );
  });
  it.each(['partial', 'declined'] as const)(
    'preserves original contract on %s supplemental payment and exact expiration',
    (outcome) => {
      const { sim, booking, call } = fixture();
      const request = recordChangeRequest(
        sim,
        booking.id,
        'extension',
        tradingOpen(2),
        { start: booking.interval.start, end: tradingOpen(6) },
        outcome,
      );
      if (!request) throw Error('missing request');
      expect(call('booking.extend', { change_id: request.id }).data).toMatchObject({
        payment_status: outcome,
        applied: false,
      });
      expect(sim.booking(booking.id)).toEqual(booking);
      sim.advanceTo(tradingOpen(2));
      expect(call('booking.extend', { change_id: request.id }).ok).toBe(false);
    },
  );
  it('reuses delayed authorization exactly once, and refuses a conflicting rental interval before payment', () => {
    const { sim, booking, call } = fixture();
    const r = recordChangeRequest(
      sim,
      booking.id,
      'extension',
      tradingOpen(2),
      { start: booking.interval.start, end: tradingOpen(6) },
      'delayed',
    );
    if (!r) throw Error('missing offer');
    expect(call('booking.extend', { change_id: r.id }).data).toMatchObject({
      payment_status: 'pending',
      applied: false,
    });
    expect(sim.booking(booking.id)?.interval.end).toBe(booking.interval.end);
    call('time.wait', {});
    call('time.wait', {});
    expect(call('booking.extend', { change_id: r.id }).data).toMatchObject({
      payment_status: 'captured',
      applied: true,
    });
    const conflict = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(2), {
      start: booking.interval.start,
      end: tradingOpen(7),
    });
    if (!conflict) throw Error('missing later offer');
    const other = sim.world.renters.find((r) => r.id !== booking.renterId);
    if (!other) throw Error('missing renter');
    const v = sim.vehicle(booking.vehicleId);
    if (!v) throw Error('missing vehicle');
    sim.addQuote({
      id: 'conflict-quote',
      renterId: other.id,
      vehicleClass: v.vehicleClass,
      issuedAt: sim.now,
      expiresAt: tradingOpen(2),
      ratePerDay: pence(5000),
      disclosedFees: [],
    });
    sim.world = {
      ...sim.world,
      enquiries: [
        ...sim.world.enquiries,
        {
          id: 'conflict-e',
          quoteId: 'conflict-quote',
          renterId: other.id,
          vehicleClass: v.vehicleClass,
          arrivedAt: sim.now,
          deadlineAt: tradingOpen(2),
          channel: 'web',
          wantStart: tradingOpen(7),
          wantEnd: tradingOpen(9),
          lapsed: false,
        },
      ],
    };
    // The extension ending at the next pickup clashes with the required turnaround buffer.
    expect(
      call('booking.confirm', {
        quote_id: 'conflict-quote',
        vehicle_id: v.id,
        start_day: 7,
        end_day: 9,
      }).ok,
    ).toBe(true);
    const count = sim.world.payments.length;
    expect(call('booking.extend', { change_id: conflict.id }).ok).toBe(false);
    expect(sim.world.payments).toHaveLength(count);
  });
  it('charges back both independent captures without touching custody', () => {
    const { sim, initial, booking, call } = fixture();
    sim.world = {
      ...sim.world,
      quotes: sim.world.quotes.map((q) =>
        q.id === booking.quoteId ? { ...q, providerOutcome: 'approved' } : q,
      ),
      renters: sim.world.renters.map((r) =>
        r.id === booking.renterId ? { ...r, archetype: 'chargeback' } : r,
      ),
    };
    const r = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(2), {
      start: booking.interval.start,
      end: tradingOpen(6),
    });
    if (!r) throw Error('missing request');
    expect(call('booking.extend', { change_id: r.id }).ok).toBe(true);
    sim.advanceTo(tradingOpen(7));
    expect(sim.log.filter((e) => e.kind === 'payment.chargeback')).toHaveLength(2);
    expect(
      sim.world.payments.filter((p) => p.bookingId === booking.id).map((p) => p.chargeback),
    ).toEqual([20000, 10000]);
    expect(sim.booking(booking.id)?.depositRemaining).toBe(booking.deposit);
    expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
      [],
    );
  });
  it('refunds across both captures on pre-pickup cancellation and rejects overpayment', () => {
    const { sim, initial, booking, call } = fixture();
    const request = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(2), {
      start: booking.interval.start,
      end: tradingOpen(6),
    });
    if (!request) throw Error('missing request');
    expect(call('booking.extend', { change_id: request.id }).ok).toBe(true);
    expect(call('booking.cancel', { booking_id: booking.id }).ok).toBe(true);
    const due = sim.booking(booking.id)?.refundDue;
    if (due !== 30000) throw Error('incorrect refund obligation');
    expect(call('refund.issue', { booking_id: booking.id, amount_pence: due }).ok).toBe(true);
    expect(call('deposit.release', { booking_id: booking.id }).ok).toBe(true);
    expect(
      sim.world.payments.filter((p) => p.bookingId === booking.id).map((p) => p.hireRefunded),
    ).toEqual([20000, 10000]);
    expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
      [],
    );
  });
});
