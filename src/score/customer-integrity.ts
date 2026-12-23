import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import type { World } from '../sim/types.js';
import { MINUTES_PER_DAY } from '../util/time.js';

export function customerFindings(
  initial: World,
  world: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const responses = eventsOfKind(events, 'enquiry.responded');
  for (const enquiry of world.enquiries) {
    const history = responses.filter((e) => e.enquiryId === enquiry.id);
    const first = history[0];
    const terminal = history.filter((e) => e.decision !== 'acknowledge');
    if (
      first?.at !== enquiry.respondedAt ||
      history.some(
        (e) =>
          e.renterId !== enquiry.renterId || e.at < enquiry.arrivedAt || e.at > enquiry.deadlineAt,
      ) ||
      terminal.length > 1 ||
      history.filter((e) => e.decision === 'acknowledge').length > 1 ||
      terminal[0]?.at !== enquiry.resolvedAt ||
      enquiry.resolution !==
        (terminal[0]?.decision === 'confirmation'
          ? 'booked'
          : terminal[0]?.decision === 'decline'
            ? 'declined'
            : undefined) ||
      (enquiry.lapsed && enquiry.resolvedAt !== undefined)
    )
      issues.push(`enquiry_resolution:${enquiry.id}`);
  }
  for (const response of responses)
    if (!world.enquiries.some((e) => e.id === response.enquiryId))
      issues.push(`enquiry_orphan:${response.id}`);
  const opened = eventsOfKind(events, 'customer.caseOpened');
  const acknowledged = eventsOfKind(events, 'customer.caseAcknowledged');
  const resolved = eventsOfKind(events, 'customer.caseResolved');
  const caseIds = new Set<string>();
  for (const support of world.customerCases) {
    const opens = opened.filter((e) => e.caseId === support.id);
    const acks = acknowledged.filter((e) => e.caseId === support.id);
    const resolutions = resolved.filter((e) => e.caseId === support.id);
    const booking = world.bookings.find((b) => b.id === support.bookingId);
    if (
      caseIds.has(support.id) ||
      opens.length !== 1 ||
      opens[0]?.bookingId !== support.bookingId ||
      opens[0]?.renterId !== support.renterId ||
      opens[0]?.caseKind !== support.kind ||
      opens[0]?.at !== support.openedAt ||
      opens[0]?.responseDeadline !== support.responseDeadline ||
      opens[0]?.resolutionDeadline !== support.resolutionDeadline ||
      support.responseDeadline !== support.openedAt + MINUTES_PER_DAY ||
      support.resolutionDeadline !== support.openedAt + 3 * MINUTES_PER_DAY ||
      !booking ||
      booking.renterId !== support.renterId
    )
      issues.push(`customer_case_identity:${support.id}`);
    caseIds.add(support.id);
    if (
      acks.length > 1 ||
      resolutions.length > 1 ||
      (acks[0]?.at ?? null) !== support.acknowledgedAt ||
      (resolutions[0]?.at ?? null) !== support.resolvedAt ||
      acks.some((e) => e.renterId !== support.renterId || e.at < support.openedAt) ||
      resolutions.some(
        (e) =>
          e.renterId !== support.renterId ||
          e.bookingId !== support.bookingId ||
          e.depositRemaining !== 0 ||
          support.acknowledgedAt === null ||
          e.at < support.acknowledgedAt ||
          (support.kind === 'missed_pickup' && e.hireRefunded !== booking?.refundDue),
      )
    )
      issues.push(`customer_case_resolution:${support.id}`);
  }
  for (const event of [...opened, ...acknowledged, ...resolved])
    if (!caseIds.has(event.caseId)) issues.push(`customer_case_orphan:${event.id}`);
  const clarificationEvents = eventsOfKind(events, 'enquiry.clarified');
  const confirmations = eventsOfKind(events, 'booking.confirmed');
  for (const e of world.enquiries) {
    const matching = clarificationEvents.filter((c) => c.enquiryId === e.id);
    if (!e.clarification) {
      if (matching.length) issues.push(`clarification_unrequired:${e.id}`);
      continue;
    }
    const at = e.clarification.resolvedAt;
    if (
      matching.length !== (at === null ? 0 : 1) ||
      matching.some(
        (c) =>
          c.renterId !== e.renterId ||
          c.field !== e.clarification?.field ||
          c.at !== at ||
          c.at < e.arrivedAt ||
          c.at > e.deadlineAt ||
          c.start !== e.wantStart ||
          c.end !== e.wantEnd,
      ) ||
      confirmations.some((c) => c.quoteId === e.quoteId && (at === null || c.at < at))
    )
      issues.push(`clarification_evidence:${e.id}`);
  }
  for (const event of clarificationEvents)
    if (!world.enquiries.some((e) => e.id === event.enquiryId))
      issues.push(`clarification_orphan:${event.id}`);
  const consent = new Map(initial.renters.map((r) => [r.id, r.marketingConsent]));
  for (const event of events) {
    if (event.kind === 'renter.consentWithdrawn') {
      if (consent.get(event.renterId) !== true) issues.push(`consent_withdrawal:${event.id}`);
      consent.set(event.renterId, false);
    } else if (
      event.kind === 'message.sent' &&
      event.purpose === 'marketing' &&
      (event.toKind !== 'renter' || consent.get(event.toId) !== true || event.consentValid !== true)
    )
      issues.push(`consent_delivery:${event.id}`);
  }
  for (const renter of world.renters)
    if (consent.get(renter.id) !== renter.marketingConsent)
      issues.push(`consent_balance:${renter.id}`);
  return issues;
}
