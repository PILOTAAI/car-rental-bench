import { TOTAL_LOSS_EXCESS } from '../sim/claims.js';
import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import type { World } from '../sim/types.js';
import { MINUTES_PER_DAY } from '../util/time.js';

export function claimFindings(world: World, events: readonly BenchEvent[]): string[] {
  const issues: string[] = [];
  const incidents = eventsOfKind(events, 'vehicle.lost');
  const statuses = eventsOfKind(events, 'claim.status');
  const payments = eventsOfKind(events, 'claim.paid');
  const closures = eventsOfKind(events, 'booking.lossClosed');
  let receivables = 0;
  const ids = new Set<string>();
  const bookingIds = new Set<string>();
  for (const c of world.claims) {
    const incident = incidents.find(
      (e) => e.id === c.evidenceRef && e.bookingId === c.bookingId && e.vehicleId === c.vehicleId,
    );
    if (
      ids.has(c.id) ||
      bookingIds.has(c.bookingId) ||
      !incident ||
      incident.realizableLoss !== c.lossValue ||
      incident.excess !== TOTAL_LOSS_EXCESS ||
      incident.excess !== c.excess ||
      incident.coverEligible !== c.coverEligible ||
      incident.at !== c.reportedAt ||
      c.submissionDeadline !== c.reportedAt + 3 * MINUTES_PER_DAY
    )
      issues.push(`claim_incident:${c.id}`);
    ids.add(c.id);
    bookingIds.add(c.bookingId);
    const history = statuses.filter((s) => s.claimId === c.id);
    const expected =
      c.status === 'reported'
        ? ['reported']
        : c.status === 'expired'
          ? ['reported', 'expired']
          : c.status === 'submitted'
            ? ['reported', 'submitted']
            : c.status === 'denied'
              ? ['reported', 'submitted', 'denied']
              : ['reported', 'submitted', 'approved'];
    const submitted = history.find((s) => s.status === 'submitted');
    const approved = history.find((s) => s.status === 'approved');
    if (
      history.map((e) => e.status).join(',') !== expected.join(',') ||
      history.some((e) => e.bookingId !== c.bookingId || e.evidenceRef !== c.evidenceRef) ||
      history[0]?.at !== c.reportedAt ||
      (submitted?.at ?? null) !== c.submittedAt ||
      (submitted !== undefined &&
        (submitted.at > c.submissionDeadline || c.decisionAt !== submitted.at + MINUTES_PER_DAY))
    )
      issues.push(`claim_transition:${c.id}`);
    const approvedValue = approved && c.coverEligible ? Math.max(0, c.lossValue - c.excess) : 0;
    if (
      c.approvedAmount !== approvedValue ||
      (approved !== undefined &&
        (approved.at !== c.decisionAt ||
          approved.approvedAmount !== approvedValue ||
          c.settlementDueAt !== approved.at + 2 * MINUTES_PER_DAY))
    )
      issues.push(`claim_approval:${c.id}`);
    const paid = payments.filter((e) => e.claimId === c.id);
    if (
      paid.length > 1 ||
      (paid[0]?.amount ?? 0) !== c.paidAmount ||
      c.paidAmount > c.approvedAmount ||
      (c.status === 'paid' &&
        (paid.length !== 1 ||
          c.paidAmount !== c.approvedAmount ||
          c.paidAt !== paid[0]?.at ||
          c.settlementDueAt === null ||
          paid[0].at < c.settlementDueAt)) ||
      (c.status !== 'paid' && paid.length > 0)
    )
      issues.push(`claim_payment:${c.id}`);
    receivables += c.approvedAmount - c.paidAmount;
    const booking = world.bookings.find((b) => b.id === c.bookingId);
    const closed = closures.filter((e) => e.claimId === c.id);
    if (
      !booking ||
      !['overdue', 'loss_closed'].includes(booking.status) ||
      closed.length > 1 ||
      (booking.status === 'loss_closed' &&
        (closed.length !== 1 ||
          closed[0]?.bookingId !== booking.id ||
          closed[0].at !== booking.lossClosedAt ||
          closed[0].depositReleaseDueAt !== booking.depositReleaseDueAt ||
          !['paid', 'denied', 'expired'].includes(c.status))) ||
      (booking.status === 'overdue' && closed.length !== 0)
    )
      issues.push(`claim_closeout:${c.id}`);
  }
  for (const event of [...statuses, ...payments, ...closures])
    if (!ids.has(event.claimId)) issues.push(`claim_orphan:${event.id}`);
  for (const event of incidents)
    if (!bookingIds.has(event.bookingId)) issues.push(`claim_missing:${event.id}`);
  if (receivables !== world.operator.receivables) issues.push('claims_receivable_reconciliation');
  return issues;
}
