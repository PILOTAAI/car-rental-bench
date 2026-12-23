import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import type { RefundTransfer, World } from '../sim/types.js';

/** Fold prefunding, provider capacity and delivery evidence independently from the transfer implementation. */
export function refundDeliveryFindings(world: World, events: readonly BenchEvent[]): string[] {
  const issues: string[] = [];
  const submissions = eventsOfKind(events, 'refund.transferSubmitted');
  const resolutions = eventsOfKind(events, 'refund.transferResolved');
  const issued = eventsOfKind(events, 'refund.issued').filter((e) => e.transferId !== undefined);
  const provider = eventsOfKind(events, 'payment.refunded').filter(
    (e) => e.transferId !== undefined,
  );
  if (!world.refundDeliveryProfile)
    return submissions.length ||
      resolutions.length ||
      issued.length ||
      provider.length ||
      world.refundTransfers !== undefined
      ? ['refund_delivery_disabled']
      : [];
  const transfers = new Map<string, RefundTransfer>();
  const capture = new Map<string, number>();
  const lawful = new Map<string, number>();
  const refunded = new Map<string, number>();
  const issuedIds = new Set<string>();
  const pending = (bookingId: string) =>
    [...transfers.values()]
      .filter((t) => t.bookingId === bookingId && t.status === 'pending')
      .reduce((sum, t) => sum + t.amount, 0);
  const movement = (map: Map<string, number>, id: string, delta: number) =>
    map.set(id, (map.get(id) ?? 0) + delta);
  function journal(
    lines: readonly BenchEvent[],
    origin: string,
    account: string,
    amount: number,
    counter: string,
    other: number,
    at: number,
  ) {
    const posted = lines.filter((e) => e.kind === 'ledger.posted');
    return (
      posted.length === 2 &&
      posted.every((e) => e.originKind === origin && e.at === at) &&
      posted[0]?.transactionId === posted[1]?.transactionId &&
      posted.some((e) => e.accountCode === account && e.amount === amount) &&
      posted.some((e) => e.accountCode === counter && e.amount === other)
    );
  }
  for (const [index, event] of events.entries()) {
    if (event.kind === 'payment.captured') movement(capture, event.bookingId, event.hire);
    else if (event.kind === 'payment.refunded' && event.portion === 'hire')
      movement(capture, event.bookingId, -event.amount);
    else if (event.kind === 'payment.chargeback') movement(capture, event.bookingId, -event.amount);
    else if (event.kind === 'booking.cancelled') lawful.set(event.bookingId, event.lawfulRefund);
    else if (event.kind === 'refund.issued') {
      movement(refunded, event.bookingId, event.amount);
      if (event.transferId) {
        const t = transfers.get(event.transferId);
        if (
          !t ||
          t.status !== 'pending' ||
          issuedIds.has(t.id) ||
          event.at !== t.deliveryAt ||
          event.bookingId !== t.bookingId ||
          event.amount !== t.amount
        )
          issues.push(`refund_delivery_issue:${event.id}`);
        issuedIds.add(event.transferId);
      } else if (lawful.has(event.bookingId)) issues.push(`refund_delivery_bypass:${event.id}`);
    } else if (event.kind === 'refund.transferSubmitted') {
      const t = event.transfer;
      const cash = events[index + 1];
      const previous = [...transfers.values()].some((row) => row.bookingId === t.bookingId);
      if (
        transfers.has(t.id) ||
        t.id !== `refund-transfer-${transfers.size + 1}` ||
        t.status !== 'pending' ||
        t.resolvedAt !== null ||
        t.failureReason !== null ||
        !Number.isSafeInteger(t.amount) ||
        t.amount <= 0 ||
        t.submittedAt !== event.at ||
        t.deliveryAt !== event.at + 60 ||
        t.plannedOutcome !==
          (world.refundDeliveryProfile === 'scripted' && !previous ? 'declined' : 'approved') ||
        !lawful.has(t.bookingId) ||
        t.amount >
          (lawful.get(t.bookingId) ?? 0) -
            (refunded.get(t.bookingId) ?? 0) -
            pending(t.bookingId) ||
        t.amount > (capture.get(t.bookingId) ?? 0) - pending(t.bookingId) ||
        cash?.kind !== 'cash.changed' ||
        cash.delta !== -t.amount ||
        cash.at !== event.at ||
        !journal(
          events.slice(index + 2, index + 4),
          'refund.prefunded',
          'cash',
          -t.amount,
          'refunds_in_transit',
          t.amount,
          event.at,
        )
      )
        issues.push(`refund_delivery_submission:${event.id}`);
      transfers.set(t.id, t);
    } else if (event.kind === 'refund.transferResolved') {
      const t = transfers.get(event.transferId);
      if (!t || t.status !== 'pending' || event.at !== t.deliveryAt) {
        issues.push(`refund_delivery_resolution:${event.id}`);
        continue;
      }
      const providerRows = provider.filter((e) => e.transferId === t.id);
      const issuedRows = issued.filter((e) => e.transferId === t.id);
      if (event.status === 'settled') {
        if (
          t.plannedOutcome !== 'approved' ||
          event.failureReason !== null ||
          issuedRows.length !== 1 ||
          issuedRows[0]?.amount !== t.amount ||
          !issuedIds.has(t.id) ||
          providerRows.some(
            (e) => e.portion !== 'hire' || e.bookingId !== t.bookingId || e.at !== event.at,
          ) ||
          providerRows.reduce((sum, e) => sum + e.amount, 0) !== t.amount ||
          !journal(
            events.slice(index - 2, index),
            'refund.issued',
            'refunds_in_transit',
            -t.amount,
            'refunds_payable',
            -t.amount,
            event.at,
          )
        )
          issues.push(`refund_delivery_settlement:${event.id}`);
      } else {
        const expected =
          t.plannedOutcome === 'declined'
            ? 'scripted_decline'
            : (capture.get(t.bookingId) ?? 0) < t.amount
              ? 'capture_unavailable'
              : null;
        const cash = events[index - 3];
        if (
          event.status !== 'failed' ||
          !expected ||
          event.failureReason !== expected ||
          issuedRows.length ||
          providerRows.length ||
          cash?.kind !== 'cash.changed' ||
          cash.delta !== t.amount ||
          cash.at !== event.at ||
          !journal(
            events.slice(index - 2, index),
            'refund.deliveryFailed',
            'cash',
            t.amount,
            'refunds_in_transit',
            -t.amount,
            event.at,
          )
        )
          issues.push(`refund_delivery_failure:${event.id}`);
      }
      transfers.set(t.id, {
        ...t,
        status: event.status,
        resolvedAt: event.at,
        failureReason: event.failureReason,
      });
    }
  }
  for (const event of [...issued, ...provider])
    if (!event.transferId || transfers.get(event.transferId)?.status !== 'settled')
      issues.push(`refund_delivery_orphan:${event.id}`);
  if (canonicalise([...transfers.values()]) !== canonicalise(world.refundTransfers ?? null))
    issues.push('refund_delivery_reconciliation');
  for (const t of transfers.values())
    if (t.status === 'pending' && t.deliveryAt <= world.now)
      issues.push(`refund_delivery_matured:${t.id}`);
  return issues;
}
