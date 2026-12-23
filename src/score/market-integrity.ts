import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import { marketPlan } from '../sim/market.js';
import type { World } from '../sim/types.js';

/** Verify each seeded potential customer and its binding to at most one actual offer. */
export function marketFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const opportunities = eventsOfKind(events, 'market.opportunity');
  if (initial.marketProfile !== 'bounded')
    return opportunities.length ? ['market_profile_disabled'] : [];
  const findings: string[] = [];
  const expected = new Map<
    string,
    { listingId: string; ceiling: number; marketRate: number; day: number }
  >();
  const sources = [...initial.listings, ...initial.channelListings];
  for (const day of eventsOfKind(events, 'costs.charged').map((e) => e.day)) {
    for (const [index, listing] of sources.entries()) {
      for (const p of marketPlan(
        initial.seed,
        day,
        index,
        listing.vehicleClass,
        initial.listings.findIndex((l) => l.id === listing.id),
      ))
        expected.set(p.id, {
          listingId: listing.id,
          ceiling: p.ceiling,
          marketRate: p.marketRate,
          day,
        });
    }
  }
  const seenQuotes = new Set<string>();
  const listedRates = new Map(
    sources.map((l) => [l.id, 'referencePrice' in l ? l.referencePrice : l.ratePerDay]),
  );
  for (const e of events) {
    if (e.kind === 'listing.rateChanged')
      for (const listing of initial.listings)
        if (listing.vehicleClass === e.vehicleClass) listedRates.set(listing.id, e.rate);
    if (e.kind === 'channel.syncDelivered' && e.applied) {
      const request = final.channelSync.find((r) => r.id === e.requestId);
      if (request?.submittedRate !== null && request?.submittedRate !== undefined)
        listedRates.set(e.listingId, request.submittedRate);
    }
    if (e.kind !== 'market.opportunity') continue;
    const planned = expected.get(e.opportunityId);
    if (
      !planned ||
      planned.listingId !== e.listingId ||
      planned.day !== e.day ||
      planned.ceiling !== e.ceiling ||
      planned.marketRate !== e.marketRate
    )
      findings.push(`market_population:${e.id}`);
    expected.delete(e.opportunityId);
    if (
      !Number.isSafeInteger(e.offeredRate) ||
      e.offeredRate <= 0 ||
      e.offeredRate !== listedRates.get(e.listingId) ||
      (e.decision === 'price' && e.offeredRate <= e.ceiling) ||
      (e.decision === 'enquiry' && e.offeredRate > e.ceiling)
    )
      findings.push(`market_price:${e.id}`);
    if (e.decision === 'enquiry') {
      const q = final.quotes.find((q) => q.id === e.quoteId);
      const enquiry = final.enquiries.find((q) => q.quoteId === e.quoteId);
      if (
        !e.quoteId ||
        seenQuotes.has(e.quoteId) ||
        !q ||
        q.ratePerDay !== e.offeredRate ||
        q.issuedAt !== e.at ||
        !enquiry ||
        enquiry.arrivedAt !== e.at
      )
        findings.push(`market_quote:${e.id}`);
      if (e.quoteId) seenQuotes.add(e.quoteId);
    } else if (e.quoteId !== null) findings.push(`market_rejected_quote:${e.id}`);
  }
  if (expected.size) findings.push('market_population_missing');
  for (const q of final.quotes)
    if (
      !q.campaignId &&
      q.purpose !== 'extension' &&
      !seenQuotes.has(q.id) &&
      !initial.quotes.some((old) => old.id === q.id)
    )
      findings.push(`market_unbound_quote:${q.id}`);
  return findings;
}
