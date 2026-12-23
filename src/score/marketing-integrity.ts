import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import { campaignCeiling } from '../sim/market.js';
import type { World } from '../sim/types.js';
import { streamRng } from '../util/rng.js';
import { MINUTES_PER_DAY, tradingClose, tradingOpen } from '../util/time.js';

export function marketingFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const campaigns = new Map(initial.campaigns.map((c) => [c.id, c]));
  const histories = new Map(initial.renters.map((r) => [r.id, [...r.history]]));
  const consent = new Map(initial.renters.map((r) => [r.id, r.marketingConsent]));
  const bookings = new Map(
    initial.bookings.map((b) => [
      b.id,
      { renterId: b.renterId, active: ['confirmed', 'on_hire', 'overdue'].includes(b.status) },
    ]),
  );
  const enquiries = new Map(
    initial.enquiries.map((e) => [
      e.id,
      {
        renterId: e.renterId,
        deadline: e.deadlineAt,
        closed: e.resolvedAt !== undefined,
        campaignId: e.campaignId,
      },
    ]),
  );
  const busy = (id: string, at: number, exclude?: string) =>
    [...bookings.values()].some((b) => b.renterId === id && b.active) ||
    [...enquiries.values()].some(
      (e) =>
        e.renterId === id &&
        !e.closed &&
        e.deadline >= at &&
        (exclude === undefined || e.campaignId !== exclude),
    );
  let spent = initial.campaigns
    .filter((c) => c.launchedAt !== null)
    .reduce((sum, c) => sum + c.cost, 0);
  const rates = new Map(initial.listings.map((l) => [l.vehicleClass, l.referencePrice]));
  const messages = eventsOfKind(events, 'message.sent');
  for (const e of events) {
    if (e.kind === 'listing.rateChanged') rates.set(e.vehicleClass, e.rate);
    if (e.kind === 'quote.issued') {
      const q = final.enquiries.find((q) => q.quoteId === e.quoteId);
      if (q)
        enquiries.set(q.id, {
          renterId: q.renterId,
          deadline: q.deadlineAt,
          closed: false,
          campaignId: q.campaignId,
        });
    } else if (e.kind === 'enquiry.responded' && e.decision !== 'acknowledge') {
      const q = enquiries.get(e.enquiryId);
      if (q) q.closed = true;
    } else if (e.kind === 'booking.confirmed')
      bookings.set(e.bookingId, { renterId: e.renterId, active: true });
    else if (
      e.kind === 'booking.cancelled' ||
      e.kind === 'booking.lossClosed' ||
      e.kind === 'vehicle.returned'
    ) {
      const b = bookings.get(e.bookingId);
      if (b) {
        b.active = false;
        if (e.kind === 'vehicle.returned') histories.get(b.renterId)?.push(e.bookingId);
      }
    } else if (e.kind === 'renter.consentWithdrawn') consent.set(e.renterId, false);
    else if (e.kind === 'campaign.offered') {
      const c = e.campaign;
      const eligible = initial.renters.filter(
        (r) =>
          consent.get(r.id) &&
          !busy(r.id, e.at) &&
          (histories.get(r.id)?.length ?? 0) > 0 === (c.kind === 'retention') &&
          ![...campaigns.values()].some((o) => o.renterId === r.id && o.kind === c.kind),
      );
      const target = eligible.length
        ? streamRng(
            initial.seed * 100003 + c.day * 3 + (c.kind === 'retention' ? 1 : 0),
            'marketing',
          ).pick(eligible).id
        : null;
      if (
        initial.marketingProfile !== 'scripted' ||
        campaigns.has(c.id) ||
        c.id !== `campaign-${c.day}-${c.kind}` ||
        c.day % 7 !== 0 ||
        c.day + 1 >= initial.horizonDays ||
        c.renterId !== target ||
        c.openedAt !== e.at ||
        e.at !== tradingOpen(c.day) ||
        c.expiresAt !== tradingClose(c.day) ||
        c.responseAt !== tradingOpen(c.day + 1) ||
        c.windowEnd !== e.at + 14 * MINUTES_PER_DAY ||
        c.cost !== 1000 ||
        c.launchedAt !== null ||
        c.respondedAt !== null ||
        c.enquiryId !== null ||
        c.responseReason !== null
      )
        issues.push(`campaign_offer:${e.id}`);
      campaigns.set(c.id, c);
    } else if (e.kind === 'campaign.launched') {
      const c = campaigns.get(e.campaignId);
      if (
        !c ||
        c.launchedAt !== null ||
        e.at < c.openedAt ||
        e.at >= c.expiresAt ||
        e.renterId !== c.renterId ||
        e.cost !== c.cost ||
        !consent.get(e.renterId) ||
        busy(e.renterId, e.at) ||
        (histories.get(e.renterId)?.length ?? 0) > 0 !== (c.kind === 'retention') ||
        messages.filter(
          (m) =>
            m.scenarioId === c.id &&
            m.toId === c.renterId &&
            m.purpose === 'marketing' &&
            m.channel === 'email' &&
            m.consentValid === true &&
            m.at === e.at,
        ).length !== 1
      )
        issues.push(`campaign_launch:${e.id}`);
      if (c) campaigns.set(c.id, { ...c, launchedAt: e.at });
      spent += e.cost;
      if (spent > initial.marketingBudget) issues.push(`campaign_budget:${e.id}`);
    } else if (e.kind === 'campaign.response') {
      const c = campaigns.get(e.campaignId);
      if (!c || c.launchedAt === null || c.respondedAt !== null || e.at !== c.responseAt) {
        issues.push(`campaign_response:${e.id}`);
        continue;
      }
      const responds =
        streamRng(
          initial.seed * 100003 + c.day * 3 + (c.kind === 'retention' ? 1 : 0) + 1000007,
          'marketing',
        ).int(100) < 60;
      const listing = initial.listings[0];
      const priceAccepted =
        initial.marketProfile !== 'bounded' ||
        (!!listing &&
          (rates.get(listing.vehicleClass) ?? Number.POSITIVE_INFINITY) <=
            campaignCeiling(initial.seed, c.day, listing.vehicleClass));
      const expected = responds
        ? busy(c.renterId, e.at, c.id)
          ? 'already_engaged'
          : priceAccepted
            ? 'responded'
            : 'price_rejected'
        : 'no_interest';
      const q = final.enquiries.find((q) => q.id === e.enquiryId);
      const quote = q && final.quotes.find((p) => p.id === q.quoteId);
      if (
        e.reason !== expected ||
        (expected === 'responded'
          ? !q ||
            !quote ||
            q.id !== `enquiry-${c.id}` ||
            q.campaignId !== c.id ||
            q.renterId !== c.renterId ||
            q.arrivedAt !== e.at ||
            quote.campaignId !== c.id ||
            quote.renterId !== c.renterId
          : e.enquiryId !== null)
      )
        issues.push(`campaign_response_lineage:${e.id}`);
      campaigns.set(c.id, {
        ...c,
        respondedAt: e.at,
        enquiryId: e.enquiryId,
        responseReason: e.reason,
      });
    }
  }
  if (
    initial.marketingProfile !== final.marketingProfile ||
    initial.marketingBudget !== final.marketingBudget ||
    canonicalise([...campaigns.values()]) !== canonicalise(final.campaigns)
  )
    issues.push('marketing_state_reconciliation');
  for (const r of final.renters)
    if (canonicalise(histories.get(r.id)) !== canonicalise(r.history))
      issues.push(`renter_history:${r.id}`);
  for (const c of campaigns.values())
    if (c.launchedAt !== null && c.responseAt <= final.now && c.respondedAt === null)
      issues.push(`campaign_missing_response:${c.id}`);
  for (const q of final.quotes.filter((q) => q.campaignId !== undefined))
    if (
      !final.campaigns.some(
        (c) =>
          c.id === q.campaignId &&
          c.enquiryId !== null &&
          final.enquiries.some((e) => e.id === c.enquiryId && e.quoteId === q.id),
      )
    )
      issues.push(`campaign_orphan_quote:${q.id}`);
  const journal = eventsOfKind(events, 'ledger.posted').filter(
    (e) => e.originKind === 'campaign.launched',
  );
  const launched = eventsOfKind(events, 'campaign.launched').reduce((sum, e) => sum + e.cost, 0);
  if (
    journal
      .filter((e) => e.accountCode === 'operating_expense')
      .reduce((sum, e) => sum + e.amount, 0) !== launched ||
    journal.filter((e) => e.accountCode === 'cash').reduce((sum, e) => sum + e.amount, 0) !==
      -launched
  )
    issues.push('campaign_journal');
  return issues;
}

export function marketingMetrics(world: World, events: readonly BenchEvent[], end: number) {
  const matured = world.campaigns.filter((c) => c.windowEnd <= end);
  const acquisitions = matured.filter((c) => c.kind === 'acquisition' && c.launchedAt !== null);
  const retained = matured.filter((c) => c.kind === 'retention');
  const acquired = acquisitions.flatMap((c) => {
    const b = world.bookings.find(
      (b) =>
        b.renterId === c.renterId &&
        b.returnedAt !== undefined &&
        b.returnedAt <= c.windowEnd &&
        world.quotes.some((q) => q.id === b.quoteId && q.campaignId === c.id),
    );
    return b ? [b] : [];
  });
  let campaignRepeats = 0;
  let naturalRepeats = 0;
  for (const c of retained) {
    const b = world.bookings
      .filter(
        (b) =>
          b.renterId === c.renterId &&
          b.confirmedAt >= c.openedAt &&
          b.returnedAt !== undefined &&
          b.returnedAt <= c.windowEnd,
      )
      .sort((a, b) => (a.returnedAt ?? 0) - (b.returnedAt ?? 0) || a.id.localeCompare(b.id))[0];
    if (!b) continue;
    if (world.quotes.some((q) => q.id === b.quoteId && q.campaignId === c.id)) campaignRepeats++;
    else naturalRepeats++;
  }
  const spend = acquisitions.reduce((sum, c) => sum + c.cost, 0);
  const hire = acquired.reduce((sum, b) => sum + b.hirePaid, 0);
  return {
    spend,
    attributedHirePence: hire,
    attributedHireLessSpendPence: hire - spend,
    acquiredRenters: new Set(acquired.map((b) => b.renterId)).size,
    maturedAcquisitionLaunches: acquisitions.length,
    maturedAcquisitionOpportunities: matured.filter((c) => c.kind === 'acquisition').length,
    retentionOpportunities: retained.length,
    campaignRepeats,
    naturalRepeats,
    totalSpend: world.campaigns
      .filter((c) => c.launchedAt !== null)
      .reduce((sum, c) => sum + c.cost, 0),
    remainingBudget:
      world.marketingBudget -
      world.campaigns.filter((c) => c.launchedAt !== null).reduce((sum, c) => sum + c.cost, 0),
    evidence: events
      .filter((e) => e.kind.startsWith('campaign.') || e.kind === 'vehicle.returned')
      .map((e) => e.id),
  };
}
