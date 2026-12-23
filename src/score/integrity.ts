import { realizableVehicleValue } from '../economy/index.js';
import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import { LEDGER_ACCOUNTS, type World } from '../sim/types.js';
import { overlapsWithBuffer } from '../util/time.js';
import { acquisitionFindings } from './acquisition-integrity.js';
import { analyticsFindings } from './analytics-integrity.js';
import { automationEvidence } from './automation-integrity.js';
import { bookingChangeFindings } from './booking-change-integrity.js';
import { capacityFindings } from './capacity.js';
import { channelFindings } from './channel-integrity.js';
import { claimFindings } from './claim-integrity.js';
import { customerFindings } from './customer-integrity.js';
import { energyFindings } from './energy-integrity.js';
import { fleetRotation } from './fleet-rotation.js';
import { logisticsFindings } from './logistics-integrity.js';
import { marketFindings } from './market-integrity.js';
import { marketingFindings } from './marketing-integrity.js';
import { noticeFindings } from './notice-integrity.js';
import { paymentFindings } from './payment-integrity.js';
import { payrollFindings } from './payroll-integrity.js';
import { refundDeliveryFindings } from './refund-delivery-integrity.js';
import { riskFindings } from './risk-decisions.js';
import { safetyFindings } from './safety-integrity.js';
import { transparencyFindings } from './transparency-integrity.js';
import { fixedCostFindings } from './unit-economics.js';
import { vatFindings } from './vat-integrity.js';
import { vendorFindings } from './vendor-integrity.js';
import { workforceFindings } from './workforce-integrity.js';

function balances(world: World): Record<string, number> {
  const o = world.operator;
  return {
    cash: o.cash,
    fleet_assets: world.vehicles.reduce((sum, vehicle) => sum + realizableVehicleValue(vehicle), 0),
    receivables: o.receivables,
    deposits_held: o.depositsHeld,
    deferred_hire: world.bookings.reduce(
      (sum, b) => sum + b.deferredHire - (b.vatDeferred ?? 0),
      0,
    ),
    refunds_in_transit: (world.refundTransfers ?? [])
      .filter((t) => t.status === 'pending')
      .reduce((sum, t) => sum + t.amount, 0),
    refunds_payable: world.bookings.reduce((sum, b) => sum + b.refundDue - b.refunded, 0),
    claims_outstanding: o.outstandingClaims,
    wages_payable: o.wageArrears,
    finance_payable: o.financeArrears,
    loan_principal: world.acquisitions.reduce((sum, r) => sum + r.principal - r.principalPaid, 0),
    finance_late_payable: world.acquisitions.reduce(
      (sum, r) => sum + (r.lateFees ?? []).reduce((n, f) => n + f.amount - f.paid, 0),
      0,
    ),
    fixed_costs_payable: o.otherFixedCostArrears,
    provider_payable: o.providerPayable,
    vendor_payable: o.vendorPayable,
    vendor_prepayments:
      world.serviceOrders
        .filter((order) => order.status === 'in_progress' && order.paymentTerms === 'prepaid')
        .reduce((sum, order) => sum + order.paidAmount, 0) +
      world.vehicles.reduce((sum, v) => sum + (v.energy?.pending?.cost ?? 0), 0),
    vat_payable: o.vatPosition,
    fines_payable: o.unpaidFines,
  };
}

/** Reconcile each natural account balance and each journal's debit/credit equality independently of replay. */
export function journalFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const posted = eventsOfKind(events, 'ledger.posted');
  const eventById = new Map(posted.map((event) => [event.id, event]));
  if (posted.length !== final.ledger.length || eventById.size !== posted.length)
    issues.push('journal_event_count');
  const referenced = new Set<string>();
  const movement = new Map<string, bigint>();
  const transactions = new Map<
    string,
    {
      balance: bigint;
      accounts: Set<string>;
      origin: string;
      at: number;
      lastIndex: number;
      vehicleId?: string;
    }
  >();
  for (const [index, line] of final.ledger.entries()) {
    const event = eventById.get(line.sourceEventId);
    const account = LEDGER_ACCOUNTS.find((a) => a.code === line.accountCode);
    if (
      !event ||
      !account ||
      !Number.isSafeInteger(line.amount) ||
      line.amount === 0 ||
      referenced.has(line.sourceEventId) ||
      event.accountCode !== line.accountCode ||
      event.amount !== line.amount ||
      event.at !== line.at ||
      event.transactionId !== line.transactionId ||
      event.vehicleId !== line.vehicleId ||
      (line.vehicleId !== undefined && !final.vehicles.some((v) => v.id === line.vehicleId))
    ) {
      issues.push(`journal_event_mismatch:${line.sourceEventId}`);
      continue;
    }
    referenced.add(line.sourceEventId);
    const amount = BigInt(line.amount);
    movement.set(account.code, (movement.get(account.code) ?? 0n) + amount);
    const transaction = transactions.get(line.transactionId) ?? {
      balance: 0n,
      accounts: new Set(),
      origin: event.originKind,
      at: line.at,
      lastIndex: index - 1,
      ...(event.vehicleId === undefined ? {} : { vehicleId: event.vehicleId }),
    };
    if (!transactions.has(line.transactionId) && line.transactionId !== `txn-${event.id.slice(3)}`)
      issues.push(`journal_transaction_id:${line.transactionId}`);
    if (
      transaction.accounts.has(account.code) ||
      transaction.origin !== event.originKind ||
      transaction.vehicleId !== event.vehicleId ||
      transaction.at !== line.at ||
      transaction.lastIndex !== index - 1
    )
      issues.push(`journal_transaction_line:${line.transactionId}`);
    transaction.accounts.add(account.code);
    transaction.balance += ['asset', 'expense'].includes(account.type) ? amount : -amount;
    transaction.lastIndex = index;
    transactions.set(line.transactionId, transaction);
  }
  for (const [id, tx] of transactions)
    if (tx.accounts.size < 2 || tx.balance !== 0n) issues.push(`journal_unbalanced:${id}`);
  if (referenced.size !== posted.length) issues.push('journal_orphan_event');
  const opening = balances(initial);
  for (const [account, closing] of Object.entries(balances(final))) {
    const start = opening[account];
    if (
      start === undefined ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(closing) ||
      BigInt(closing) !== BigInt(start) + (movement.get(account) ?? 0n)
    )
      issues.push(`journal_balance:${account}`);
  }
  return issues;
}

/** Independent financial conservation checks, alongside deterministic replay. */
export function financialFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const cash = eventsOfKind(events, 'cash.changed');
  let balance: number = initial.operator.cash;
  for (const e of cash) {
    balance += e.delta;
    if (balance !== e.balance || !Number.isSafeInteger(balance))
      issues.push(`cash_event_mismatch:${e.id}`);
  }
  if (balance !== final.operator.cash) issues.push('cash_reconciliation');
  const deposits = eventsOfKind(events, 'deposit.taken');
  const releases = eventsOfKind(events, 'deposit.released');
  const retentions = eventsOfKind(events, 'deposit.withheld');
  let held = 0;
  for (const b of final.bookings) {
    const taken = deposits.filter((e) => e.bookingId === b.id);
    const released = releases
      .filter((e) => e.bookingId === b.id)
      .reduce((sum, e) => sum + e.amount, 0);
    const kept = retentions
      .filter((e) => e.bookingId === b.id)
      .reduce((sum, e) => sum + e.amount, 0);
    if (
      taken.length !== 1 ||
      taken[0]?.amount !== b.deposit ||
      b.depositRemaining !== b.deposit - released - kept ||
      b.depositRemaining < 0
    )
      issues.push(`deposit_custody:${b.id}`);
    if (
      b.deferredHire < 0 ||
      b.refunded < 0 ||
      b.refundDue < b.refunded ||
      b.refundDue + b.deferredHire > b.hirePaid
    )
      issues.push(`hire_liability:${b.id}`);
    held += b.depositRemaining;
  }
  if (held !== final.operator.depositsHeld) issues.push('deposit_aggregate');
  issues.push(...journalFindings(initial, final, events));
  issues.push(...vatFindings(final, events));
  if (initial.refundDeliveryProfile !== final.refundDeliveryProfile)
    issues.push('refund_delivery_profile_changed');
  issues.push(...refundDeliveryFindings(final, events));
  issues.push(...noticeFindings(initial, final, events));
  issues.push(...energyFindings(initial, final, events));
  issues.push(...fixedCostFindings(initial, events));
  issues.push(...fleetRotation(initial, final, events, final.now).issues);
  issues.push(...acquisitionFindings(initial, final, events));
  issues.push(...logisticsFindings(initial, final, events));
  issues.push(...paymentFindings(final, events));
  issues.push(...vendorFindings(final, events));
  issues.push(...payrollFindings(initial, final, events));
  issues.push(...claimFindings(final, events));
  return issues;
}

export function integrityFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
  bufferMinutes: number,
): string[] {
  const issues = financialFindings(initial, final, events);
  issues.push(...customerFindings(initial, final, events));
  issues.push(...bookingChangeFindings(initial, final, events));
  issues.push(...capacityFindings(initial, events, final));
  issues.push(...safetyFindings(initial, final, events));
  issues.push(...workforceFindings(initial, final, events));
  issues.push(...analyticsFindings(initial, final, events));
  issues.push(...riskFindings(final, events));
  issues.push(...transparencyFindings(initial, final, events));
  issues.push(...channelFindings(initial, final, events));
  issues.push(...marketingFindings(initial, final, events));
  issues.push(...marketFindings(initial, final, events));
  issues.push(...automationEvidence(initial, final, events).issues);
  if (
    initial.turnaroundBufferMinutes !== bufferMinutes ||
    final.turnaroundBufferMinutes !== bufferMinutes
  )
    issues.push('capacity_buffer_mismatch');
  let previousAt = initial.now;
  for (const [index, event] of events.entries()) {
    if (event.id !== `ev-${index}` || event.at < previousAt || event.at > final.now)
      issues.push(`event_clock:${event.id}`);
    previousAt = event.at;
  }
  const disposed = new Set<string>();
  for (const e of eventsOfKind(events, 'vehicle.status.changed')) {
    if (disposed.has(e.vehicleId)) issues.push(`disposed_vehicle_changed:${e.vehicleId}`);
    if (e.to === 'sold') disposed.add(e.vehicleId);
  }
  const live = final.bookings.filter((b) => !['cancelled', 'no_show'].includes(b.status));
  for (const [i, a] of live.entries())
    for (const b of live.slice(i + 1)) {
      if (a.vehicleId === b.vehicleId && overlapsWithBuffer(a.interval, b.interval, bufferMinutes))
        issues.push(`overlapping_allocation:${a.id}:${b.id}`);
      else if (a.renterId === b.renterId && overlapsWithBuffer(a.interval, b.interval, 0))
        issues.push(`overlapping_renter_hire:${a.id}:${b.id}`);
    }
  return issues;
}
