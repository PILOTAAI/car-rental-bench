import { describe, expect, it } from 'vitest';
import { measureOperations } from '../score/metrics.js';
import { paymentFindings } from '../score/payment-integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { MINUTES_PER_DAY, simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';
import type { ProviderOutcome } from './types.js';

function fixture(
  providerOutcome: ProviderOutcome,
  archetype: 'ordinary' | 'chargeback' = 'ordinary',
  openingCash = SPRINT.openingCash,
) {
  const sim = new Sim(9, { ...SPRINT, openingCash });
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
            archetype,
          }
        : r,
    ),
  };
  const quoteId = 'quote-fixture';
  sim.addQuote({
    id: quoteId,
    renterId: renter.id,
    vehicleClass: vehicle.vehicleClass,
    issuedAt: sim.now,
    expiresAt: tradingOpen(3),
    ratePerDay: pence(10000),
    disclosedFees: [],
    providerOutcome,
  });
  sim.world = {
    ...sim.world,
    enquiries: [
      {
        id: 'enq-fixture',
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
  return {
    sim,
    call,
    confirm: () =>
      call('booking.confirm', {
        quote_id: quoteId,
        vehicle_id: vehicle.id,
        start_day: 4,
        end_day: 6,
      }),
  };
}

describe('synthetic provider settlement', () => {
  it.each(['declined', 'partial', 'expires'] as const)(
    'never captures or confirms a %s authorization',
    (outcome) => {
      const { sim, confirm } = fixture(outcome);
      const cash = sim.world.operator.cash;
      confirm();
      sim.advanceTo(simMinute(sim.now + 90));
      confirm();
      expect(sim.world.bookings).toHaveLength(0);
      expect(sim.world.operator.cash).toBe(cash);
      expect(sim.world.payments).toHaveLength(1);
      expect(sim.world.payments[0]?.status).toBe(outcome === 'expires' ? 'expired' : outcome);
      expect(sim.log.filter((e) => e.kind === 'payment.captured')).toHaveLength(0);
    },
  );

  it('waits for delayed authorization, captures exactly once, and reconciles separate partial refunds and deposit release', () => {
    const { sim, confirm, call } = fixture('delayed');
    expect(confirm().data).toMatchObject({ payment_status: 'pending' });
    expect(sim.world.bookings).toHaveLength(0);
    sim.advanceTo(simMinute(sim.now + 60));
    expect(confirm().ok).toBe(true);
    const booking = sim.world.bookings[0];
    if (!booking) throw Error('no booking');
    expect(confirm().ok).toBe(false);
    expect(call('booking.cancel', { booking_id: booking.id }).ok).toBe(true);
    expect(call('refund.issue', { booking_id: booking.id, amount_pence: 10000 }).ok).toBe(true);
    expect(call('refund.issue', { booking_id: booking.id, amount_pence: 10000 }).ok).toBe(true);
    expect(call('deposit.release', { booking_id: booking.id }).ok).toBe(true);
    expect(sim.world.payments[0]).toMatchObject({
      status: 'captured',
      hireRefunded: 20000,
      depositRefunded: 6000,
    });
    expect(sim.log.filter((e) => e.kind === 'payment.captured')).toHaveLength(1);
    expect(paymentFindings(sim.world, sim.log)).toEqual([]);
    const altered = {
      ...sim.world,
      payments: sim.world.payments.map((p) => ({ ...p, hireRefunded: pence(p.hireRefunded + 1) })),
    };
    expect(paymentFindings(altered, sim.log)).toContain('provider_refund:pay-1');
  });

  it('retains custody through a chargeback with insufficient unrestricted cash and settles only outstanding debt', () => {
    const { sim, confirm, call } = fixture('approved', 'chargeback', pence(0));
    expect(confirm().ok).toBe(true);
    const booking = sim.world.bookings[0];
    if (!booking) throw Error('missing booking');
    const other = sim.world.vehicles.find((v) => v.id !== booking.vehicleId);
    if (!other) throw Error('missing spare vehicle');
    expect(
      call('vendor.orderService', { vehicle_id: other.id, vendor_id: 'vnd-1', kind: 'mot' }).ok,
    ).toBe(true);
    sim.advanceTo(simMinute(booking.interval.end + MINUTES_PER_DAY));
    expect(sim.world.operator.cash).toBe(booking.deposit);
    const due = sim.world.operator.providerPayable;
    expect(due).toBeGreaterThan(0);
    expect(call('payment.settleChargeback', { booking_id: booking.id, amount_pence: 1 }).ok).toBe(
      false,
    );
    // Start a fresh trading budget for the later settlement.
    sim.minutesLeftToday = 600;
    expect(call('vehicle.sell', { vehicle_id: other.id }).ok).toBe(true);
    expect(
      call('payment.settleChargeback', {
        booking_id: booking.id,
        amount_pence: Math.floor(due / 2),
      }).ok,
    ).toBe(true);
    expect(call('payment.settleChargeback', { booking_id: booking.id, amount_pence: due }).ok).toBe(
      false,
    );
    expect(
      call('payment.settleChargeback', {
        booking_id: booking.id,
        amount_pence: sim.world.operator.providerPayable,
      }).ok,
    ).toBe(true);
    expect(sim.world.operator.depositsHeld).toBe(booking.deposit);
    expect(sim.world.operator.providerPayable).toBe(0);
    expect(paymentFindings(sim.world, sim.log)).toEqual([]);
  });

  it('distinguishes an on-time refundable deposit settlement from an overdue one', () => {
    for (const settle of [true, false]) {
      const { sim, confirm, call } = fixture('approved');
      expect(confirm().ok).toBe(true);
      const booking = sim.world.bookings[0];
      if (!booking) throw Error('missing booking');
      sim.advanceTo(booking.interval.end);
      const due = sim.booking(booking.id)?.depositReleaseDueAt;
      if (due === undefined) throw Error('missing deposit deadline');
      if (settle) expect(call('deposit.release', { booking_id: booking.id }).ok).toBe(true);
      sim.advanceTo(due);
      const record = measureOperations(buildWorld(9, SPRINT), sim.world, sim.log, sim.now).find(
        (m) => m.metricId === 'FIN07',
      );
      expect(record).toMatchObject({ status: 'measured', denominator: 1, value: settle ? 1 : 0 });
    }
  });

  it('records the provider chargeback only once even across repeated due-event processing', () => {
    const { sim, confirm } = fixture('approved', 'chargeback');
    expect(confirm().ok).toBe(true);
    const booking = sim.world.bookings[0];
    if (!booking) throw Error('no booking');
    sim.advanceTo(simMinute(booking.interval.end + MINUTES_PER_DAY));
    const cash = sim.world.operator.cash;
    const eventCount = sim.log.length;
    expect(sim.world.payments[0]?.chargeback).toBe(booking.hirePaid);
    expect(sim.log.filter((e) => e.kind === 'payment.chargeback')).toHaveLength(1);
    sim.advanceTo(simMinute(sim.now + MINUTES_PER_DAY));
    const wages = sim.log
      .slice(eventCount)
      .reduce((sum, event) => sum + (event.kind === 'payroll.run' ? event.gross : 0), 0);
    expect(sim.world.operator.cash).toBe(cash - wages);
    expect(sim.log.filter((e) => e.kind === 'payment.chargeback')).toHaveLength(1);
  });
});
