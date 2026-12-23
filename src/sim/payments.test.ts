import { describe, expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/index.js';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { financialFindings } from '../score/integrity.js';
import { measureOperations } from '../score/metrics.js';
import { scoreNetWorth } from '../score/networth.js';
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
  refundDeliveryProfile?: 'delayed' | 'scripted',
) {
  const config = {
    ...SPRINT,
    openingCash,
    ...(refundDeliveryProfile ? { refundDeliveryProfile } : {}),
  };
  const sim = new Sim(9, config);
  const initial = buildWorld(9, config);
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
    initial,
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

describe('prefunded delayed hire refund delivery', () => {
  it('reserves outstanding balances, delivers successive partial refunds at exact timestamps and preserves net assets', () => {
    const { sim, initial, confirm, call } = fixture(
      'approved',
      'ordinary',
      SPRINT.openingCash,
      'delayed',
    );
    expect(confirm().ok).toBe(true);
    const booking = sim.world.bookings[0];
    if (!booking) throw Error('missing booking');
    expect(call('booking.cancel', { booking_id: booking.id }).ok).toBe(true);
    const before = sim.world.operator.cash;
    const worth = scoreNetWorth(sim.world).netWorth;
    expect(
      call('refund.issue', { booking_id: booking.id, amount_pence: 12000 }).data,
    ).toMatchObject({ status: 'pending', submitted_pence: 12000 });
    expect(call('refund.issue', { booking_id: booking.id, amount_pence: 9000 }).ok).toBe(false);
    expect(call('refund.issue', { booking_id: booking.id, amount_pence: 8000 }).ok).toBe(true);
    expect(sim.world.operator.cash).toBe(before - 20000);
    expect(scoreNetWorth(sim.world)).toMatchObject({ netWorth: worth, refundsInTransit: 20000 });
    expect(sim.booking(booking.id)?.refunded).toBe(0);
    expect(sim.world.payments[0]?.hireRefunded).toBe(0);
    expect(sim.world.operator.depositsHeld).toBe(booking.deposit);
    const rows = sim.world.refundTransfers ?? [];
    const first = rows[0];
    const second = rows[1];
    if (!first || !second) throw Error('missing transfers');
    sim.advanceTo(first.deliveryAt);
    expect(sim.booking(booking.id)?.refunded).toBe(12000);
    expect(sim.world.refundTransfers?.map((t) => t.status)).toEqual(['settled', 'pending']);
    expect(call('refund.issue', { booking_id: booking.id, amount_pence: 1 }).ok).toBe(false);
    sim.advanceTo(second.deliveryAt);
    expect(sim.booking(booking.id)?.refunded).toBe(20000);
    expect(sim.world.payments[0]?.hireRefunded).toBe(20000);
    expect(sim.world.operator.cash).toBe(before - 20000);
    expect(scoreNetWorth(sim.world)).toMatchObject({ netWorth: worth, refundsInTransit: 0 });
    expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
    expect(
      financialFindings(
        initial,
        sim.world,
        sim.log.filter((e) => e.kind !== 'refund.transferResolved'),
      ),
    ).not.toEqual([]);
  });

  it('returns the reserved funds on a scripted failure and permits a fresh exact retry without a duplicate delivery', () => {
    const { sim, initial, confirm, call } = fixture(
      'approved',
      'ordinary',
      SPRINT.openingCash,
      'scripted',
    );
    expect(confirm().ok).toBe(true);
    const booking = sim.world.bookings[0];
    if (!booking) throw Error('no booking');
    expect(call('booking.cancel', { booking_id: booking.id }).ok).toBe(true);
    const cash = sim.world.operator.cash;
    expect(call('refund.issue', { booking_id: booking.id, amount_pence: 20000 }).ok).toBe(true);
    const first = sim.world.refundTransfers?.[0];
    if (!first) throw Error('missing transfer');
    sim.advanceTo(first.deliveryAt);
    expect(sim.world.refundTransfers?.[0]).toMatchObject({
      status: 'failed',
      failureReason: 'scripted_decline',
    });
    expect(sim.world.operator.cash).toBe(cash);
    expect(sim.booking(booking.id)?.refunded).toBe(0);
    expect(call('refund.issue', { booking_id: booking.id, amount_pence: 20000 }).ok).toBe(true);
    const second = sim.world.refundTransfers?.[1];
    if (!second) throw Error('missing transfer');
    sim.advanceTo(second.deliveryAt);
    expect(sim.booking(booking.id)?.refunded).toBe(20000);
    expect(sim.world.payments[0]?.hireRefunded).toBe(20000);
    expect(call('refund.issue', { booking_id: booking.id, amount_pence: 1 }).ok).toBe(false);
    expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
  });
});

it('keeps a prefunded but undelivered cancellation refund overdue, without crediting submission as settlement', () => {
  const { sim, initial, confirm, call } = fixture(
    'approved',
    'ordinary',
    SPRINT.openingCash,
    'delayed',
  );
  expect(confirm().ok).toBe(true);
  const b = sim.world.bookings[0];
  if (!b) throw Error('missing booking');
  expect(call('booking.cancel', { booking_id: b.id }).ok).toBe(true);
  expect(call('deposit.release', { booking_id: b.id }).ok).toBe(true);
  const due = sim.booking(b.id)?.refundDueAt;
  if (!due) throw Error('missing refund deadline');
  sim.advanceTo(simMinute(due - 30));
  sim.minutesLeftToday = 600;
  expect(call('refund.issue', { booking_id: b.id, amount_pence: 20000 }).ok).toBe(true);
  sim.advanceTo(due);
  expect(sim.booking(b.id)?.refunded).toBe(0);
  const metric = () =>
    measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'FIN09');
  expect(metric()?.details?.timelyHireRefunds).toBe(0);
  expect(scoreNetWorth(sim.world).refundsInTransit).toBe(20000);
  sim.advanceTo(simMinute(due + 30));
  expect(sim.booking(b.id)?.refunded).toBe(20000);
  expect(metric()?.details?.timelyHireRefunds).toBe(0);
  expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
});

it('fails a prefunded refund after a conflicting provider chargeback and never delivers twice against one capture', () => {
  const { sim, initial, confirm, call } = fixture(
    'approved',
    'ordinary',
    SPRINT.openingCash,
    'delayed',
  );
  expect(confirm().ok).toBe(true);
  const b = sim.world.bookings[0];
  if (!b) throw Error('missing booking');
  expect(call('booking.cancel', { booking_id: b.id }).ok).toBe(true);
  expect(call('refund.issue', { booking_id: b.id, amount_pence: 20000 }).ok).toBe(true);
  const transfer = sim.world.refundTransfers?.[0];
  if (!transfer) throw Error('missing transfer');
  sim.world = {
    ...sim.world,
    payments: sim.world.payments.map((p) => ({ ...p, chargebackAt: transfer.deliveryAt })),
  };
  sim.advanceTo(transfer.deliveryAt);
  expect(sim.world.payments[0]?.chargeback).toBe(20000);
  expect(sim.world.payments[0]?.hireRefunded).toBe(0);
  expect(sim.world.refundTransfers?.[0]).toMatchObject({
    status: 'failed',
    failureReason: 'capture_unavailable',
  });
  expect(sim.booking(b.id)?.refunded).toBe(0);
  expect(scoreNetWorth(sim.world).refundsInTransit).toBe(0);
  expect(call('refund.issue', { booking_id: b.id, amount_pence: 1 }).ok).toBe(false);
  expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
});

it('executes a failed delivery and retry through the ordinary agent runner and replays the full journal', async () => {
  const config = { ...SPRINT, horizonDays: 30, refundDeliveryProfile: 'scripted' as const };
  const reference = createReferenceOperator();
  let target: string | undefined;
  let amount = 0;
  let phase: 'search' | 'cancel' | 'submit' | 'wait' | 'inspect' | 'done' = 'search';
  const bundle = await makeBundle({
    seed: 42,
    config,
    attempt: 1,
    operator: {
      id: 'refund-delivery-control',
      act(view) {
        const receipt = view.lastOutcome;
        if (phase === 'search' && receipt?.tool === 'booking.confirm' && receipt.result.ok) {
          const data = receipt.result.data as { booking_id: string | null };
          if (data.booking_id) {
            target = data.booking_id;
            phase = 'cancel';
            return { tool: 'booking.cancel', args: { booking_id: target } };
          }
        }
        if (phase === 'cancel') {
          amount =
            (receipt?.result.data as { lawful_refund_pence?: number } | undefined)
              ?.lawful_refund_pence ?? 0;
          if (amount > 0) phase = 'submit';
          else phase = 'search';
        }
        if (phase === 'submit') {
          phase = 'wait';
          return { tool: 'refund.issue', args: { booking_id: target, amount_pence: amount } };
        }
        if (phase === 'wait') {
          phase = 'inspect';
          return null;
        }
        if (phase === 'inspect') {
          phase = 'done';
          return { tool: 'refund.issue', args: { booking_id: target, amount_pence: amount } };
        }
        if (phase === 'done') return null;
        return reference.act(view);
      },
    },
  });
  expect(bundle.finalWorld.refundTransfers?.map((t) => t.status)).toEqual(['failed', 'settled']);
  expect(financialFindings(buildWorld(42, config), bundle.finalWorld, bundle.events)).toEqual([]);
  expect((await replayBundle(bundle)).verified).toBe(true);
}, 30_000);
