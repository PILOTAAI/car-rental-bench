import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import type { PaymentStatus, World } from '../sim/types.js';

/** Independent provider and business-effect reconciliation for the synthetic payment profile. */
export function paymentFindings(world: World, events: readonly BenchEvent[]): string[] {
  const findings: string[] = [];
  const statuses = eventsOfKind(events, 'payment.status');
  const captures = eventsOfKind(events, 'payment.captured');
  const refunds = eventsOfKind(events, 'payment.refunded');
  const chargebacks = eventsOfKind(events, 'payment.chargeback');
  const settlements = eventsOfKind(events, 'payment.chargebackSettled');
  const hireRefunds = eventsOfKind(events, 'refund.issued');
  const depositRefunds = eventsOfKind(events, 'deposit.released');
  const retentions = eventsOfKind(events, 'deposit.withheld');
  const ids = new Set<string>();
  const quotes = new Set<string>();
  const bookings = new Set<string>();
  const validTransitions: Partial<Record<PaymentStatus, readonly PaymentStatus[]>> = {
    pending: ['authorized', 'declined', 'partial', 'expired'],
    authorized: ['expired'],
    partial: ['expired'],
  };
  let outstanding = 0;
  for (const p of world.payments) {
    if (ids.has(p.id) || quotes.has(p.quoteId) || !world.quotes.some((q) => q.id === p.quoteId))
      findings.push(`provider_identity:${p.id}`);
    ids.add(p.id);
    quotes.add(p.quoteId);
    const history = statuses.filter((e) => e.paymentId === p.id);
    let previous: PaymentStatus | undefined;
    for (const status of history) {
      if (
        status.quoteId !== p.quoteId ||
        (previous === undefined
          ? status.status !== 'pending'
          : !validTransitions[previous]?.includes(status.status))
      )
        findings.push(`provider_transition:${status.id}`);
      const expected =
        status.status === 'authorized'
          ? p.hireAmount + p.depositAmount
          : status.status === 'partial'
            ? Math.floor((p.hireAmount + p.depositAmount) / 2)
            : 0;
      if (status.authorizedAmount !== expected)
        findings.push(`provider_authorization_amount:${status.id}`);
      previous = status.status;
    }
    const booked = captures.filter((e) => e.paymentId === p.id);
    if (p.status === 'captured') {
      const capture = booked[0];
      const authorization = history.at(-1);
      const booking = world.bookings.find((b) => b.id === p.bookingId);
      if (
        booked.length !== 1 ||
        !capture ||
        !authorization ||
        authorization.status !== 'authorized' ||
        Number(capture.id.slice(3)) <= Number(authorization.id.slice(3)) ||
        capture.at >= p.expiresAt ||
        p.authorizedAmount !== p.hireAmount + p.depositAmount ||
        !booking ||
        booking.quoteId !== p.quoteId ||
        booking.hirePaid !== p.hireAmount ||
        booking.deposit !== p.depositAmount ||
        capture.bookingId !== p.bookingId ||
        capture.hire !== p.hireAmount ||
        capture.deposit !== p.depositAmount ||
        bookings.has(booking.id)
      )
        findings.push(`provider_capture:${p.id}`);
      if (booking) bookings.add(booking.id);
    } else if (
      booked.length !== 0 ||
      previous !== p.status ||
      history.at(-1)?.authorizedAmount !== p.authorizedAmount ||
      p.bookingId !== null
    )
      findings.push(`provider_uncaptured:${p.id}`);
    const paidRefunds = refunds.filter((e) => e.paymentId === p.id);
    const hire = paidRefunds
      .filter((e) => e.portion === 'hire')
      .reduce((sum, e) => sum + e.amount, 0);
    const deposit = paidRefunds
      .filter((e) => e.portion === 'deposit')
      .reduce((sum, e) => sum + e.amount, 0);
    const sumForBooking = (entries: readonly { bookingId: string; amount: number }[]) =>
      entries.filter((e) => e.bookingId === p.bookingId).reduce((sum, e) => sum + e.amount, 0);
    if (
      paidRefunds.some((e) => e.bookingId !== p.bookingId || e.amount <= 0) ||
      hire !== p.hireRefunded ||
      deposit !== p.depositRefunded ||
      hire !== sumForBooking(hireRefunds) ||
      deposit !== sumForBooking(depositRefunds) ||
      p.depositRetained !== sumForBooking(retentions) ||
      p.hireRefunded + p.chargeback > p.hireAmount ||
      p.depositRefunded + p.depositRetained > p.depositAmount
    )
      findings.push(`provider_refund:${p.id}`);
    const disputes = chargebacks.filter((e) => e.paymentId === p.id);
    const repaid = settlements.filter((e) => e.paymentId === p.id);
    const recorded = disputes[0];
    if (
      disputes.length > 1 ||
      p.chargeback !== (recorded?.amount ?? 0) ||
      p.chargebackPayable !==
        (recorded?.payable ?? 0) - repaid.reduce((sum, e) => sum + e.amount, 0) ||
      p.chargebackPayable < 0 ||
      repaid.some((e) => e.bookingId !== p.bookingId || e.amount <= 0) ||
      (recorded !== undefined &&
        (recorded.bookingId !== p.bookingId ||
          recorded.amount !== recorded.cashPaid + recorded.payable ||
          recorded.at !== p.chargebackAt ||
          !p.chargebackProcessed))
    )
      findings.push(`provider_chargeback:${p.id}`);
    outstanding += p.chargebackPayable;
  }
  for (const event of [...statuses, ...captures, ...refunds, ...chargebacks, ...settlements])
    if (!ids.has(event.paymentId)) findings.push(`provider_orphan:${event.id}`);
  for (const b of world.bookings)
    if (!bookings.has(b.id)) findings.push(`provider_missing_capture:${b.id}`);
  if (outstanding !== world.operator.providerPayable)
    findings.push('provider_payable_reconciliation');
  return findings;
}
