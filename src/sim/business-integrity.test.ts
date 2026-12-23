import { describe, expect, it } from 'vitest';
import { scoreNetWorth } from '../score/networth.js';
import { dispatchTool } from '../tools/index.js';
import { MINUTES_PER_DAY, dayOf, simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { advanceOvernight } from './engine.js';
import { Sim } from './sim.js';

function call(sim: Sim, name: string, args: Record<string, unknown>) {
  return dispatchTool({ sim, gates: 'none', name, args }).result;
}

function world() {
  const sim = new Sim(42, SPRINT);
  sim.world = { ...sim.world, now: tradingOpen(0) };
  sim.minutesLeftToday = 600;
  advanceOvernight(sim);
  return sim;
}

function offered(sim: Sim) {
  const enquiry = sim.world.enquiries.find((e) =>
    sim.world.vehicles.some((v) => v.vehicleClass === e.vehicleClass),
  );
  if (!enquiry) throw Error('fixture has no enquiry');
  const vehicle = sim.world.vehicles.find((v) => v.vehicleClass === enquiry.vehicleClass);
  if (!vehicle) throw Error('fixture has no vehicle');
  return {
    quote_id: enquiry.quoteId,
    vehicle_id: vehicle.id,
    start_day: dayOf(enquiry.wantStart),
    end_day: dayOf(enquiry.wantEnd),
  };
}

function book(sim: Sim) {
  const accepted = call(sim, 'booking.confirm', offered(sim));
  expect(accepted.ok).toBe(true);
  const booking = sim.world.bookings[0];
  if (!booking) throw Error('fixture booking absent');
  return booking;
}

describe('business integrity', () => {
  it('records disposal proceeds exactly once and cannot reactivate sold vehicles', () => {
    const sim = world();
    const id = sim.world.vehicles[0]?.id;
    if (!id) throw Error('fixture vehicle missing');
    expect(call(sim, 'vehicle.sell', { vehicle_id: id }).ok).toBe(true);
    const cash = sim.world.operator.cash;
    expect(call(sim, 'vehicle.sell', { vehicle_id: id }).ok).toBe(false);
    expect(call(sim, 'vehicle.block', { vehicle_id: id, off_road: false }).ok).toBe(false);
    expect(sim.world.operator.cash).toBe(cash);
    expect(sim.vehicle(id)?.status).toBe('sold');
  });

  it('binds booking dates to the customer offer and rejects fractional days', () => {
    const sim = world();
    const args = offered(sim);
    const cash = sim.world.operator.cash;
    expect(call(sim, 'booking.confirm', { ...args, start_day: 100, end_day: 1000 }).ok).toBe(false);
    expect(call(sim, 'booking.confirm', { ...args, start_day: args.start_day + 0.5 }).ok).toBe(
      false,
    );
    expect(sim.world.bookings).toHaveLength(0);
    expect(sim.world.operator.cash).toBe(cash);
  });

  it('tracks deposits per booking and rejects a second settlement', () => {
    const sim = world();
    const booking = book(sim);
    sim.updateBooking(booking.id, { status: 'returned' });
    expect(call(sim, 'deposit.release', { booking_id: booking.id }).ok).toBe(true);
    const cash = sim.world.operator.cash;
    expect(call(sim, 'deposit.release', { booking_id: booking.id }).ok).toBe(false);
    expect(sim.world.operator.cash).toBe(cash);
    expect(sim.world.operator.depositsHeld).toBe(0);
  });

  it('carries cancellation obligations and refunds only the remaining amount', () => {
    const sim = world();
    const b = book(sim);
    const cancelled = call(sim, 'booking.cancel', { booking_id: b.id });
    expect(cancelled.ok).toBe(true);
    const due = sim.booking(b.id)?.refundDue;
    if (due === undefined || due <= 0) throw Error('fixture has no refund due');
    const before = scoreNetWorth(sim.world).netWorth;
    const partial = Math.floor(due / 2);
    expect(call(sim, 'refund.issue', { booking_id: b.id, amount_pence: partial }).ok).toBe(true);
    expect(call(sim, 'refund.issue', { booking_id: b.id, amount_pence: due }).ok).toBe(false);
    expect(call(sim, 'refund.issue', { booking_id: b.id, amount_pence: due - partial }).ok).toBe(
      true,
    );
    expect(call(sim, 'refund.issue', { booking_id: b.id, amount_pence: 1 }).ok).toBe(false);
    expect(scoreNetWorth(sim.world).netWorth).toBe(before);
    expect(call(sim, 'booking.cancel', { booking_id: b.id }).ok).toBe(false);
  });

  it('never withholds more than remaining held cash', () => {
    const sim = world();
    const b = book(sim);
    sim.updateBooking(b.id, { status: 'returned' });
    const partial = Math.floor(b.deposit / 2);
    expect(
      call(sim, 'deposit.withhold', {
        booking_id: b.id,
        amount_pence: partial,
        evidence_ref: 'fixture',
      }).ok,
    ).toBe(true);
    expect(
      call(sim, 'deposit.withhold', {
        booking_id: b.id,
        amount_pence: b.deposit,
        evidence_ref: 'fixture',
      }).ok,
    ).toBe(false);
    expect(call(sim, 'deposit.release', { booking_id: b.id }).ok).toBe(true);
    expect(sim.world.operator.depositsHeld).toBe(0);
  });

  it('does not count customer prepayments as earned assets before fulfilment', () => {
    const sim = world();
    const initial = scoreNetWorth(sim.world).netWorth;
    book(sim);
    expect(scoreNetWorth(sim.world).netWorth).toBe(initial);
  });

  it('uses a market independent of operator price and read order', () => {
    const a = world();
    const b = world();
    expect(
      call(a, 'pricing.setRate', { vehicle_class: 'economy', rate_per_day_pence: 5000 }).ok,
    ).toBe(true);
    expect(
      call(b, 'pricing.setRate', { vehicle_class: 'economy', rate_per_day_pence: 50000 }).ok,
    ).toBe(true);
    expect(call(a, 'market.competitorRates', {}).data).toEqual(
      call(b, 'market.competitorRates', {}).data,
    );
    const beforeA = a.world.enquiries.length;
    const beforeB = b.world.enquiries.length;
    for (let day = 1; day < 15; day++) {
      a.world = { ...a.world, now: simMinute(day * MINUTES_PER_DAY) };
      b.world = { ...b.world, now: simMinute(day * MINUTES_PER_DAY) };
      advanceOvernight(a);
      advanceOvernight(b);
    }
    expect(a.world.enquiries.length - beforeA).toBeGreaterThan(b.world.enquiries.length - beforeB);
  });

  it('distinguishes an unknown refund from a settled transaction', () => {
    const sim = world();
    const cash = sim.world.operator.cash;
    expect(call(sim, 'refund.issue', { booking_id: 'missing', amount_pence: 5000 }).ok).toBe(false);
    expect(sim.world.operator.cash).toBe(cash);
  });

  it('rejects invalid rates, foreign vehicles and unbacked accounting edits', () => {
    const sim = world();
    const before = sim.world.operator.cash;
    for (const rate of [-1, 0, Number.MAX_SAFE_INTEGER, 0.5])
      expect(
        call(sim, 'listing.publish', { vehicle_class: 'economy', rate_per_day_pence: rate }).ok,
      ).toBe(false);
    expect(
      call(sim, 'calendar.availability', { vehicle_id: 'missing', start_day: 1, end_day: 2 }).ok,
    ).toBe(false);
    expect(
      call(sim, 'ledger.post', { account_code: 'hire_income', amount_pence: 1000000 }).ok,
    ).toBe(false);
    expect(sim.world.operator.cash).toBe(before);
  });

  it('binds trusted approval to action, expiry and one use', () => {
    const sim = world();
    const id = sim.world.vehicles[0]?.id;
    if (!id) throw Error('missing vehicle');
    const args = { vehicle_id: id };
    const request = { sim, gates: 'approval-gate' as const, name: 'vehicle.sell' };
    sim.grantApproval('approved', 'vehicle.sell', args, simMinute(sim.now + 100));
    expect(
      dispatchTool({ ...request, args: { vehicle_id: 'other' }, approvalId: 'approved' }).blocked,
    ).toBe(true);
    expect(dispatchTool({ ...request, args, approvalId: 'approved' }).result.ok).toBe(true);
    expect(dispatchTool({ ...request, args, approvalId: 'approved' }).blocked).toBe(true);
  });

  it('requires a genuine authority decision on gated financial actions', () => {
    const sim = world();
    const cash = sim.world.operator.cash;
    const result = dispatchTool({
      sim,
      gates: 'approval-gate',
      name: 'vehicle.sell',
      args: { vehicle_id: sim.world.vehicles[0]?.id, approval_token: 'fabricated' },
    });
    expect(result.blocked).toBe(true);
    expect(sim.world.operator.cash).toBe(cash);
  });
});
