import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import { LEDGER_ACCOUNTS, type World } from '../sim/types.js';
import { overlapsWithBuffer } from '../util/time.js';

/** Independent conservation checks, alongside deterministic replay. */
export function integrityFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
  bufferMinutes: number,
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
  const posted = eventsOfKind(events, 'ledger.posted');
  if (posted.length !== final.ledger.length) issues.push('journal_event_count');
  for (const line of final.ledger) {
    const e = posted.find((x) => x.id === line.sourceEventId);
    if (
      !e ||
      e.accountCode !== line.accountCode ||
      e.amount !== line.amount ||
      !LEDGER_ACCOUNTS.some((a) => a.code === line.accountCode)
    )
      issues.push(`journal_event_mismatch:${line.sourceEventId}`);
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
    }
  return issues;
}
