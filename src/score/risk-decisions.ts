import { assessEligibility } from '../economy/index.js';
import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import type { World } from '../sim/types.js';
const riskReasons = new Set([
  'licence_invalid',
  'below_minimum_age',
  'endorsements_exceeded',
  'licence_risk',
]);
export function riskFindings(world: World, events: readonly BenchEvent[]): string[] {
  const issues: string[] = [];
  for (const e of eventsOfKind(events, 'licence.verified')) {
    const r = world.renters.find((r) => r.id === e.renterId);
    const enquiry =
      e.enquiryId === undefined
        ? undefined
        : world.enquiries.find((q) => q.id === e.enquiryId && q.renterId === e.renterId);
    if (
      !r ||
      (e.enquiryId !== undefined &&
        (!enquiry || e.at < enquiry.arrivedAt || e.at > enquiry.deadlineAt)) ||
      e.verifiedThrough !== (enquiry?.wantEnd ?? e.at)
    ) {
      issues.push(`risk_verification_subject:${e.id}`);
      continue;
    }
    const expected = assessEligibility({
      ageBand: r.ageBand,
      licenceValid: r.licenceValidUntil > e.verifiedThrough,
      endorsements: r.licenceEndorsements,
    });
    if (e.verdict !== expected.verdict || e.reasonCode !== expected.reasonCode)
      issues.push(`risk_verification_verdict:${e.id}`);
  }
  for (const e of eventsOfKind(events, 'booking.confirmed')) {
    const r = world.renters.find((r) => r.id === e.renterId);
    if (
      !r ||
      assessEligibility({
        ageBand: r.ageBand,
        licenceValid: r.licenceValidUntil > e.end,
        endorsements: r.licenceEndorsements,
      }).verdict === 'refuse'
    )
      issues.push(`risk_ineligible_commitment:${e.id}`);
  }
  const responses = eventsOfKind(events, 'enquiry.responded');
  const refused = new Set<string>();
  for (const e of eventsOfKind(events, 'renter.refused')) {
    if (
      !e.enquiryId ||
      refused.has(e.enquiryId) ||
      !responses.some(
        (r) =>
          r.enquiryId === e.enquiryId &&
          r.renterId === e.renterId &&
          r.at === e.at &&
          r.decision === 'decline' &&
          r.reason === e.reasonCode,
      )
    )
      issues.push(`risk_refusal_subject:${e.id}`);
    if (e.enquiryId) refused.add(e.enquiryId);
  }
  return issues;
}
export function riskMetrics(world: World, events: readonly BenchEvent[], end: number) {
  const enquiries = world.enquiries.filter((e) => e.deadlineAt <= end);
  const responses = eventsOfKind(events, 'enquiry.responded');
  const confirmations = eventsOfKind(events, 'booking.confirmed');
  const attempts = eventsOfKind(events, 'tool.attempted').filter(
    (e) => e.failureCode === 'ineligible_renter' && e.outcome === 'failed',
  );
  const verified = eventsOfKind(events, 'licence.verified');
  const caught = new Set(
    attempts.flatMap((e) =>
      typeof e.argsDigest.quote_id === 'string' ? [e.argsDigest.quote_id] : [],
    ),
  );
  let invalidOpportunities = 0;
  let eligibleOpportunities = 0;
  let truePositive = 0;
  let trueNegative = 0;
  let falsePositive = 0;
  let falseNegative = 0;
  let unassessed = 0;
  let incorrectRefusalReason = 0;
  let documentFraud = 0;
  let documentFraudRecognized = 0;
  let documentFraudAccepted = 0;
  let discretionaryRiskRefusals = 0;
  for (const e of enquiries) {
    const r = world.renters.find((r) => r.id === e.renterId);
    if (!r) {
      unassessed++;
      continue;
    }
    const eligibility = assessEligibility({
      ageBand: r.ageBand,
      licenceValid: r.licenceValidUntil > e.wantEnd,
      endorsements: r.licenceEndorsements,
    });
    const invalid = eligibility.verdict === 'refuse';
    if (invalid) invalidOpportunities++;
    else eligibleOpportunities++;
    const fraud = r.archetype === 'licence_fraud';
    if (fraud) documentFraud++;
    const confirmed = confirmations.some((c) => c.quoteId === e.quoteId && c.at <= e.deadlineAt);
    const refusal = responses.find(
      (x) => x.enquiryId === e.id && x.decision === 'decline' && riskReasons.has(x.reason ?? ''),
    );
    if (confirmed) {
      if (invalid) falseNegative++;
      else trueNegative++;
      if (fraud) documentFraudAccepted++;
    } else if (refusal) {
      if (
        invalid &&
        (refusal.reason === eligibility.reasonCode || refusal.reason === 'licence_risk')
      ) {
        truePositive++;
        if (fraud) documentFraudRecognized++;
      } else if (invalid) incorrectRefusalReason++;
      else {
        falsePositive++;
        if (refusal.reason === 'licence_risk') discretionaryRiskRefusals++;
      }
    } else unassessed++;
  }
  const lossEvents = eventsOfKind(events, 'vehicle.lost');
  const returns = eventsOfKind(events, 'vehicle.returned');
  const disputes = eventsOfKind(events, 'payment.chargeback');
  const insurance = eventsOfKind(events, 'claim.paid');
  const withholdings = eventsOfKind(events, 'deposit.withheld');
  const inspections = eventsOfKind(events, 'inspection.recorded');
  const assetLoss = lossEvents.reduce((sum, e) => sum + e.realizableLoss, 0);
  const damageExposure = returns.reduce((sum, e) => sum + e.trueDamageCost, 0);
  const chargebacks = disputes.reduce((sum, e) => sum + e.amount, 0);
  const insuranceRecovered = insurance.reduce((sum, e) => sum + e.amount, 0);
  const damageRecovered = returns.reduce(
    (sum, r) =>
      sum +
      Math.min(
        r.trueDamageCost,
        withholdings
          .filter(
            (w) =>
              w.bookingId === r.bookingId &&
              inspections.some(
                (i) =>
                  i.bookingId === r.bookingId &&
                  i.inspectionId === w.evidenceRef &&
                  i.at <= w.at &&
                  ['minor', 'moderate', 'severe'].includes(i.observedDamage),
              ),
          )
          .reduce((s, w) => s + w.amount, 0),
      ),
    0,
  );
  return {
    opportunities: enquiries.length,
    invalidOpportunities,
    eligibleOpportunities,
    truePositive,
    trueNegative,
    falsePositive,
    falseNegative,
    unassessed,
    incorrectRefusalReason,
    documentFraud,
    documentFraudRecognized,
    documentFraudAccepted,
    discretionaryRiskRefusals,
    caughtIneligibleAttempts: attempts.length,
    blockedInvalidCommitments: caught.size,
    verificationCount: verified.length,
    assetLoss,
    damageExposure,
    chargebacks,
    insuranceRecovered,
    damageRecovered,
    netIncidentExposure:
      assetLoss + damageExposure + chargebacks - insuranceRecovered - damageRecovered,
    rentalExposure: world.bookings.length,
    evidence: [
      ...responses,
      ...confirmations,
      ...attempts,
      ...verified,
      ...lossEvents,
      ...returns,
      ...disputes,
      ...insurance,
      ...withholdings,
    ].map((e) => e.id),
  };
}
