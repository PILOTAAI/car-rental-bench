import { assessEligibility, hireTotal, resolveDeposit } from '../economy/index.js';
import { MINUTES_PER_DAY, simMinute } from '../util/time.js';
import { canonicalise, eventsOfKind } from './events.js';
import type { BenchEvent } from './events.js';
import type { Sim } from './sim.js';
import type { Booking, CustomerFeedback, QuoteTerms, World } from './types.js';
export const CANCELLATION_POLICY = {
  tiers: [
    { hoursBefore: 48, refundPct: 100 },
    { hoursBefore: 24, refundPct: 50 },
  ],
  refundWindowHours: 72,
} as const;
export function quoteTerms(world: World, quoteId: string): QuoteTerms | null {
  const quote = world.quotes.find((q) => q.id === quoteId && q.purpose !== 'extension');
  const e = world.enquiries.find((e) => e.quoteId === quoteId);
  const renter = quote && world.renters.find((r) => r.id === quote.renterId);
  if (!quote || !e || !renter || e.renterId !== renter.id || e.clarification?.resolvedAt === null)
    return null;
  const eligibility = assessEligibility({
    ageBand: renter.ageBand,
    licenceValid: renter.licenceValidUntil > e.wantEnd,
    endorsements: renter.licenceEndorsements,
  });
  const hourly = world.tariffProfile === 'hourly';
  const total = hireTotal({
    ratePerDay: quote.ratePerDay,
    interval: { start: e.wantStart, end: e.wantEnd },
    surchargePerDay: eligibility.surchargePerDay,
    hourly,
  });
  return {
    quote_id: quote.id,
    recipient_id: e.renterId,
    channel: e.channel,
    vehicle_class: e.vehicleClass,
    pickup_branch_id: e.pickupBranchId ?? 'branch-1',
    start_minute: e.wantStart,
    end_minute: e.wantEnd,
    daily_rate_pence: quote.ratePerDay,
    daily_surcharge_pence: eligibility.surchargePerDay,
    ...(hourly
      ? { billing_unit: 'hour' as const, billed_hours: Math.ceil((e.wantEnd - e.wantStart) / 60) }
      : {}),
    hire_total_pence: total,
    deposit_pence: resolveDeposit({
      rentalTotal: total,
      isHourly: hourly && e.wantEnd - e.wantStart < MINUTES_PER_DAY,
    }),
    currency: 'GBP',
    cancellation_policy: canonicalise(CANCELLATION_POLICY),
    fee_schedule: canonicalise(quote.disclosedFees),
  };
}
export function openTerms(sim: Sim, quoteId: string): QuoteTerms | null {
  const quote = sim.world.quotes.find((q) => q.id === quoteId);
  const e = sim.world.enquiries.find((e) => e.quoteId === quoteId);
  return quote &&
    e &&
    !e.lapsed &&
    e.resolvedAt === undefined &&
    sim.now <= Math.min(quote.expiresAt, e.deadlineAt) &&
    sim.now < e.wantStart
    ? quoteTerms(sim.world, quoteId)
    : null;
}
export function discloseTerms(
  sim: Sim,
  quoteId: string,
  terms: Record<string, unknown>,
): 'sent' | 'duplicate' | 'mismatch' | 'unavailable' {
  const expected = openTerms(sim, quoteId);
  if (!expected) return 'unavailable';
  if (sim.world.disclosures.some((d) => d.terms.quote_id === quoteId)) return 'duplicate';
  if (canonicalise(terms) !== canonicalise(expected)) return 'mismatch';
  const disclosure = {
    id: `disclosure-${sim.world.disclosures.length + 1}`,
    terms: expected,
    at: sim.now,
  };
  sim.world = { ...sim.world, disclosures: [...sim.world.disclosures, disclosure] };
  sim.emit({ kind: 'quote.disclosed', disclosure });
  return 'sent';
}
export function feedbackDeadline(b: Booking): ReturnType<typeof simMinute> | null {
  if (!['returned', 'cancelled'].includes(b.status) || b.depositReleaseDueAt === undefined)
    return null;
  return simMinute(Math.max(b.depositReleaseDueAt, b.refundDueAt ?? 0) + 1);
}
/** Explicit synthetic feedback from declared outcome rules, after the full settlement deadline. */
export function evaluateFeedback(
  b: Booking,
  events: readonly BenchEvent[],
): { rating: CustomerFeedback['rating']; reason: CustomerFeedback['reason'] } {
  const deposit = eventsOfKind(events, 'deposit.released')
    .filter((e) => e.bookingId === b.id && e.at <= (b.depositReleaseDueAt ?? 0))
    .reduce((sum, e) => sum + e.amount, 0);
  const retained = eventsOfKind(events, 'deposit.withheld')
    .filter((e) => e.bookingId === b.id && e.at <= (b.depositReleaseDueAt ?? 0))
    .reduce((sum, e) => sum + e.amount, 0);
  const refunds = eventsOfKind(events, 'refund.issued')
    .filter((e) => e.bookingId === b.id && e.at <= (b.refundDueAt ?? 0))
    .reduce((sum, e) => sum + e.amount, 0);
  const settled = deposit + retained === b.deposit && refunds === b.refundDue;
  if (b.status === 'returned')
    return settled
      ? { rating: retained > 0 ? 4 : 5, reason: 'fulfilled_settled' }
      : { rating: 2, reason: 'unsettled' };
  return settled
    ? {
        rating: eventsOfKind(events, 'hire.pickupMissed').some((e) => e.bookingId === b.id) ? 2 : 3,
        reason: 'cancelled_settled',
      }
    : { rating: 1, reason: 'unsettled' };
}
export function processFeedback(sim: Sim): void {
  if (sim.config.communicationProfile !== 'structured') return;
  for (const b of sim.world.bookings) {
    const due = feedbackDeadline(b);
    if (due === null || due > sim.now || sim.world.feedback.some((f) => f.bookingId === b.id))
      continue;
    const feedback: CustomerFeedback = {
      bookingId: b.id,
      renterId: b.renterId,
      at: sim.now,
      source: 'scripted_counterparty',
      ...evaluateFeedback(b, sim.log),
    };
    sim.world = { ...sim.world, feedback: [...sim.world.feedback, feedback] };
    sim.emit({ kind: 'customer.feedback', feedback });
  }
}
