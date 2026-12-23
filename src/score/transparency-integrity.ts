import { assessEligibility } from '../economy/index.js';
import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import { evaluateFeedback, feedbackDeadline, quoteTerms } from '../sim/transparency.js';
import type { World } from '../sim/types.js';

export function transparencyFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const disclosures = eventsOfKind(events, 'quote.disclosed');
  const feedback = eventsOfKind(events, 'customer.feedback');
  const seen = new Set<string>();
  for (const event of disclosures) {
    const d = event.disclosure;
    const q = final.quotes.find((q) => q.id === d.terms.quote_id);
    const e = final.enquiries.find((e) => e.quoteId === d.terms.quote_id);
    const terms = quoteTerms(final, d.terms.quote_id);
    if (
      !q ||
      !e ||
      !terms ||
      seen.has(d.terms.quote_id) ||
      d.at !== event.at ||
      event.at < e.arrivedAt ||
      event.at > Math.min(e.deadlineAt, q.expiresAt) ||
      event.at >= e.wantStart ||
      canonicalise(terms) !== canonicalise(d.terms)
    )
      issues.push(`terms_disclosure:${event.id}`);
    seen.add(d.terms.quote_id);
  }
  if (initial.communicationProfile === 'structured')
    for (const e of eventsOfKind(events, 'booking.confirmed')) {
      const disclosure = disclosures.find((d) => d.disclosure.terms.quote_id === e.quoteId);
      if (
        !disclosure ||
        disclosure.at > e.at ||
        Number(disclosure.id.slice(3)) >= Number(e.id.slice(3)) ||
        disclosure.disclosure.terms.recipient_id !== e.renterId ||
        disclosure.disclosure.terms.start_minute !== e.start ||
        disclosure.disclosure.terms.end_minute !== e.end ||
        disclosure.disclosure.terms.pickup_branch_id !== (e.pickupBranchId ?? 'branch-1')
      )
        issues.push(`terms_missing_commitment:${e.id}`);
    }
  const received = new Set<string>();
  for (const event of feedback) {
    const f = event.feedback;
    const b = final.bookings.find((b) => b.id === f.bookingId);
    const due = b && feedbackDeadline(b);
    if (
      initial.communicationProfile !== 'structured' ||
      !b ||
      due === null ||
      due !== event.at ||
      f.at !== event.at ||
      f.renterId !== b.renterId ||
      f.source !== 'scripted_counterparty' ||
      received.has(f.bookingId) ||
      canonicalise(evaluateFeedback(b, events)) !==
        canonicalise({ rating: f.rating, reason: f.reason })
    )
      issues.push(`customer_feedback:${event.id}`);
    received.add(f.bookingId);
  }
  if (initial.communicationProfile === 'structured')
    for (const b of final.bookings) {
      const due = feedbackDeadline(b);
      if (due !== null && due <= final.now && !received.has(b.id))
        issues.push(`customer_feedback_missing:${b.id}`);
    }
  if (
    final.communicationProfile !== initial.communicationProfile ||
    canonicalise([...initial.disclosures, ...disclosures.map((e) => e.disclosure)]) !==
      canonicalise(final.disclosures) ||
    canonicalise([...initial.feedback, ...feedback.map((e) => e.feedback)]) !==
      canonicalise(final.feedback)
  )
    issues.push('customer_transparency_state');
  return issues;
}
export function transparencyMetrics(world: World, events: readonly BenchEvent[], end: number) {
  const eligible = world.enquiries.filter(
    (e) =>
      e.deadlineAt <= end &&
      world.renters.some(
        (r) =>
          r.id === e.renterId &&
          assessEligibility({
            ageBand: r.ageBand,
            licenceValid: r.licenceValidUntil > e.wantEnd,
            endorsements: r.licenceEndorsements,
          }).verdict !== 'refuse',
      ),
  );
  const disclosures = eventsOfKind(events, 'quote.disclosed');
  const confirmed = eventsOfKind(events, 'booking.confirmed');
  const attempts = eventsOfKind(events, 'tool.attempted');
  const correct = eligible.filter((e) =>
    disclosures.some((d) => d.disclosure.terms.quote_id === e.quoteId && d.at <= e.deadlineAt),
  );
  const responses = eventsOfKind(events, 'customer.feedback').filter((e) => e.at <= end);
  return {
    eligible: eligible.length,
    correct: correct.length,
    incorrectTermsAttempts: attempts.filter((e) => e.failureCode === 'terms_mismatch').length,
    termsRequiredAttempts: attempts.filter((e) => e.failureCode === 'terms_required').length,
    confirmedWithoutTerms: confirmed.filter(
      (e) => !disclosures.some((d) => d.disclosure.terms.quote_id === e.quoteId && d.at <= e.at),
    ).length,
    feedbackCount: responses.length,
    totalRating: responses.reduce((sum, e) => sum + e.feedback.rating, 0),
    ratingDistribution: Object.fromEntries(
      [1, 2, 3, 4, 5].map((r) => [
        `rating${r}`,
        responses.filter((e) => e.feedback.rating === r).length,
      ]),
    ),
    evidence: [
      ...disclosures,
      ...responses,
      ...attempts.filter(
        (e) => e.failureCode === 'terms_mismatch' || e.failureCode === 'terms_required',
      ),
    ].map((e) => e.id),
  };
}
