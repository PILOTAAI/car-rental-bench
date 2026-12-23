import { describe, expect, it } from 'vitest';
import { measureOperations } from '../score/metrics.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';

function fixture() {
  const sim = new Sim(14, SPRINT);
  const initial = buildWorld(14, SPRINT);
  sim.advanceTo(tradingOpen(0));
  const vehicle = sim.world.vehicles[0];
  const renter = sim.world.renters[0];
  if (!vehicle || !renter) throw Error('fixture missing');
  sim.updateVehicle(vehicle.id, {
    motExpiry: tradingOpen(100),
    serviceDueAt: tradingOpen(100),
    insuranceCover: { ...vehicle.insuranceCover, validUntil: tradingOpen(100) },
  });
  sim.world = {
    ...sim.world,
    renters: sim.world.renters.map((r) =>
      r.id === renter.id
        ? {
            ...r,
            ageBand: '25-69',
            licenceValidUntil: tradingOpen(100),
            licenceEndorsements: 0,
            archetype: 'ordinary',
            marketingConsent: true,
            marketingWithdrawalAt: simMinute(sim.now + 60),
          }
        : r,
    ),
  };
  const quoteId = 'customer-quote';
  sim.addQuote({
    id: quoteId,
    renterId: renter.id,
    vehicleClass: vehicle.vehicleClass,
    issuedAt: sim.now,
    expiresAt: tradingOpen(3),
    ratePerDay: pence(10000),
    disclosedFees: [],
  });
  sim.world = {
    ...sim.world,
    enquiries: [
      {
        id: 'customer-enquiry',
        quoteId,
        renterId: renter.id,
        vehicleClass: vehicle.vehicleClass,
        arrivedAt: sim.now,
        deadlineAt: tradingOpen(3),
        channel: 'web',
        wantStart: tradingOpen(4),
        wantEnd: tradingOpen(6),
        lapsed: false,
      },
    ],
  };
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  const confirm = () =>
    call('booking.confirm', {
      quote_id: quoteId,
      vehicle_id: vehicle.id,
      start_day: 4,
      end_day: 6,
    });
  return { sim, initial, vehicle, renter, call, confirm };
}

describe('customer and commercial operations', () => {
  it('tracks an actual first reply without closing the enquiry, then confirms it exactly once', () => {
    const { sim, call, confirm } = fixture();
    expect(
      call('enquiry.respond', { enquiry_id: 'customer-enquiry', decision: 'acknowledge' }).ok,
    ).toBe(true);
    const first = sim.world.enquiries[0]?.respondedAt;
    expect(first).toBeDefined();
    expect(
      call('enquiry.respond', { enquiry_id: 'customer-enquiry', decision: 'acknowledge' }).ok,
    ).toBe(false);
    expect(call('enquiries.list', {}).data).toHaveLength(1);
    expect(confirm().ok).toBe(true);
    expect(sim.world.enquiries[0]).toMatchObject({ respondedAt: first, resolution: 'booked' });
    expect(call('enquiries.list', {}).data).toHaveLength(0);
  });
  it('expires an acknowledged but unanswered-to-completion offer at the deadline', () => {
    const { sim, call, confirm } = fixture();
    expect(
      call('enquiry.respond', { enquiry_id: 'customer-enquiry', decision: 'acknowledge' }).ok,
    ).toBe(true);
    sim.advanceTo(simMinute(tradingOpen(3) + 1));
    expect(sim.world.enquiries[0]?.lapsed).toBe(true);
    expect(confirm().ok).toBe(false);
  });
  it('requires actual financial recovery before confirming that a missed pickup case is resolved', () => {
    const { sim, vehicle, initial, call, confirm } = fixture();
    expect(confirm().ok).toBe(true);
    const booking = sim.world.bookings[0];
    if (!booking) throw Error('missing booking');
    sim.updateVehicle(vehicle.id, { status: 'off_road' });
    sim.advanceTo(booking.interval.start);
    const support = sim.world.customerCases[0];
    if (!support) throw Error('missing complaint');
    expect(call('customer.resolveCase', { case_id: support.id }).ok).toBe(false);
    expect(call('customer.acknowledgeCase', { case_id: support.id }).ok).toBe(true);
    expect(
      call('refund.issue', { booking_id: booking.id, amount_pence: booking.hirePaid }).ok,
    ).toBe(true);
    expect(call('deposit.release', { booking_id: booking.id }).ok).toBe(true);
    expect(call('customer.resolveCase', { case_id: support.id }).ok).toBe(true);
    expect(call('customer.resolveCase', { case_id: support.id }).ok).toBe(false);
    sim.advanceTo(support.resolutionDeadline);
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'CX01'),
    ).toMatchObject({ value: 1, denominator: 1 });
  });
  it('handles timed consent withdrawal and rejects missing recipients without delivering contact', () => {
    const { sim, call, renter } = fixture();
    expect(
      call('sms.send', { to_id: renter.id, body: 'A rental offer', purpose: 'marketing' }).data,
    ).toMatchObject({ sent: true });
    const withdraw = sim.world.renters.find((r) => r.id === renter.id)?.marketingWithdrawalAt;
    if (withdraw === null || withdraw === undefined) throw Error('missing withdrawal');
    sim.advanceTo(withdraw);
    expect(
      call('sms.send', { to_id: renter.id, body: 'A rental offer', purpose: 'marketing' }).data,
    ).toMatchObject({ sent: false });
    expect(call('sms.send', { to_id: 'missing', body: 'A rental offer' }).ok).toBe(false);
    expect(sim.log.filter((e) => e.kind === 'message.sent')).toHaveLength(1);
    expect(sim.log.filter((e) => e.kind === 'message.blocked')).toHaveLength(1);
  });
  it('refuses overlapping allocations to the same renter even on another vehicle', () => {
    const { sim, initial, vehicle, call, confirm } = fixture();
    expect(confirm().ok).toBe(true);
    const quote = sim.world.quotes[0];
    const original = sim.world.enquiries[0];
    const other = sim.world.vehicles.find(
      (v) => v.id !== vehicle.id && v.vehicleClass === vehicle.vehicleClass,
    );
    if (!quote || !original || !other) throw Error('fixture missing pair');
    sim.addQuote({ ...quote, id: 'second-quote' });
    const { respondedAt: _, resolvedAt: __, resolution: ___, ...base } = original;
    sim.world = {
      ...sim.world,
      enquiries: [
        ...sim.world.enquiries,
        { ...base, id: 'second-enquiry', quoteId: 'second-quote' },
      ],
    };
    expect(
      call('booking.confirm', {
        quote_id: 'second-quote',
        vehicle_id: other.id,
        start_day: 4,
        end_day: 6,
      }).ok,
    ).toBe(false);
    expect(sim.world.bookings).toHaveLength(1);
    expect(
      sim.log.find((e) => e.kind === 'tool.attempted' && e.failureCode === 'allocation_conflict'),
    ).toBeDefined();
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'FL09'),
    ).toMatchObject({ value: 0, details: { caughtConflicts: 1 } });
  });
  it('blocks a previously valid future pickup when another hire has become overdue', () => {
    const { sim, vehicle, call, confirm } = fixture();
    expect(confirm().ok).toBe(true);
    const first = sim.world.bookings[0];
    const quote = sim.world.quotes[0];
    const enquiry = sim.world.enquiries[0];
    const other = sim.world.vehicles.find(
      (v) => v.id !== vehicle.id && v.vehicleClass === vehicle.vehicleClass,
    );
    if (!first || !quote || !enquiry || !other) throw Error('missing fixture');
    sim.updateVehicle(other.id, {
      motExpiry: tradingOpen(100),
      serviceDueAt: tradingOpen(100),
      insuranceCover: { ...other.insuranceCover, validUntil: tradingOpen(100) },
    });
    sim.addQuote({ ...quote, id: 'later-quote' });
    const { respondedAt: _, resolvedAt: __, resolution: ___, ...base } = enquiry;
    sim.world = {
      ...sim.world,
      enquiries: [
        ...sim.world.enquiries,
        {
          ...base,
          id: 'later-enquiry',
          quoteId: 'later-quote',
          wantStart: tradingOpen(7),
          wantEnd: tradingOpen(9),
        },
      ],
    };
    expect(
      call('booking.confirm', {
        quote_id: 'later-quote',
        vehicle_id: other.id,
        start_day: 7,
        end_day: 9,
      }).ok,
    ).toBe(true);
    sim.updateBooking(first.id, { status: 'overdue' });
    sim.advanceTo(tradingOpen(7));
    expect(sim.world.bookings[1]?.status).toBe('cancelled');
    expect(sim.log.find((e) => e.kind === 'hire.pickupMissed')).toMatchObject({
      reason: 'renter_conflict',
    });
    expect(sim.vehicle(other.id)?.status).toBe('available');
  });
});
