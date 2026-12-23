import { pence } from '../util/money.js';
import { streamRng } from '../util/rng.js';
import { MINUTES_PER_DAY, simMinute, tradingClose, tradingOpen } from '../util/time.js';
import { campaignCeiling } from './market.js';
import type { Sim } from './sim.js';
import type { Campaign, Enquiry, Quote, World } from './types.js';
export const CAMPAIGN_COST = pence(1000);
function busy(world: World, renterId: string) {
  return (
    world.bookings.some(
      (b) => b.renterId === renterId && ['confirmed', 'on_hire', 'overdue'].includes(b.status),
    ) ||
    world.enquiries.some((e) => e.renterId === renterId && !e.lapsed && e.resolvedAt === undefined)
  );
}
export function issueCampaigns(sim: Sim, day: number): void {
  if (
    sim.config.marketingProfile !== 'scripted' ||
    day % 7 !== 0 ||
    day + 1 >= sim.config.horizonDays ||
    sim.world.campaigns.some((c) => c.day === day)
  )
    return;
  for (const kind of ['acquisition', 'retention'] as const) {
    const eligible = sim.world.renters.filter(
      (r) =>
        r.marketingConsent &&
        !busy(sim.world, r.id) &&
        (kind === 'acquisition' ? r.history.length === 0 : r.history.length > 0) &&
        !sim.world.campaigns.some((c) => c.renterId === r.id && c.kind === kind),
    );
    if (!eligible.length) continue;
    const rng = streamRng(
      sim.world.seed * 100003 + day * 3 + (kind === 'retention' ? 1 : 0),
      'marketing',
    );
    const renter = rng.pick(eligible);
    const c: Campaign = {
      id: `campaign-${day}-${kind}`,
      kind,
      day,
      renterId: renter.id,
      openedAt: sim.now,
      expiresAt: tradingClose(day),
      responseAt: tradingOpen(day + 1),
      windowEnd: simMinute(sim.now + 14 * MINUTES_PER_DAY),
      cost: CAMPAIGN_COST,
      launchedAt: null,
      respondedAt: null,
      enquiryId: null,
      responseReason: null,
    };
    sim.world = { ...sim.world, campaigns: [...sim.world.campaigns, c] };
    sim.emit({ kind: 'campaign.offered', campaign: c });
  }
}
export function launchCampaign(sim: Sim, id: string, spend: number): boolean {
  const c = sim.world.campaigns.find((c) => c.id === id);
  const renter = c && sim.world.renters.find((r) => r.id === c.renterId);
  if (
    !c ||
    !renter ||
    c.launchedAt !== null ||
    sim.now >= c.expiresAt ||
    spend !== c.cost ||
    !renter.marketingConsent ||
    busy(sim.world, renter.id) ||
    (c.kind === 'acquisition' && renter.history.length !== 0) ||
    (c.kind === 'retention' && renter.history.length === 0) ||
    sim.world.campaigns.filter((x) => x.launchedAt !== null).reduce((sum, x) => sum + x.cost, 0) +
      c.cost >
      sim.world.marketingBudget ||
    sim.world.operator.cash - sim.world.operator.depositsHeld < c.cost
  )
    return false;
  sim.debitCash(c.cost);
  sim.postJournal('campaign.launched', [
    { accountCode: 'cash', amount: pence(-c.cost) },
    { accountCode: 'operating_expense', amount: c.cost },
  ]);
  sim.world = {
    ...sim.world,
    campaigns: sim.world.campaigns.map((x) => (x.id === id ? { ...x, launchedAt: sim.now } : x)),
  };
  sim.emit({ kind: 'campaign.launched', campaignId: id, renterId: renter.id, cost: c.cost });
  sim.emit({
    kind: 'message.sent',
    channel: 'email',
    toKind: 'renter',
    toId: renter.id,
    body: 'A rental offer is available on request.',
    purpose: 'marketing',
    consentValid: true,
    disclosedFeeCodes: [],
    scenarioId: c.id,
  });
  return true;
}
export function campaignResponds(seed: number, c: Campaign): boolean {
  return (
    streamRng(
      seed * 100003 + c.day * 3 + (c.kind === 'retention' ? 1 : 0) + 1000007,
      'marketing',
    ).int(100) < 60
  );
}
export function resolveCampaigns(sim: Sim): void {
  for (const c of sim.world.campaigns) {
    if (c.launchedAt === null || c.respondedAt !== null || c.responseAt > sim.now) continue;
    let enquiryId: string | null = null;
    let reason: Campaign['responseReason'] = 'no_interest';
    const available = !busy(sim.world, c.renterId);
    const responds = campaignResponds(sim.world.seed, c);
    const listed = sim.world.listings[0];
    const priceAccepted =
      sim.world.marketProfile !== 'bounded' ||
      (!!listed &&
        listed.referencePrice <= campaignCeiling(sim.world.seed, c.day, listed.vehicleClass));
    if (responds && available && priceAccepted) {
      const renter = sim.world.renters.find((r) => r.id === c.renterId);
      const listing = sim.world.listings[0];
      if (!renter || !listing) throw Error('campaign counterparty missing');
      const quoteId = `quote-${c.id}`;
      enquiryId = `enquiry-${c.id}`;
      const quote: Quote = {
        id: quoteId,
        renterId: renter.id,
        vehicleClass: listing.vehicleClass,
        issuedAt: sim.now,
        expiresAt: tradingOpen(sim.day + 2),
        ratePerDay: listing.referencePrice,
        disclosedFees: [],
        campaignId: c.id,
        ...(sim.config.paymentProfile === 'scripted'
          ? { providerOutcome: 'approved' as const }
          : {}),
      };
      const enquiry: Enquiry = {
        id: enquiryId,
        quoteId,
        renterId: renter.id,
        vehicleClass: listing.vehicleClass,
        pickupBranchId: 'branch-1',
        arrivedAt: sim.now,
        deadlineAt: quote.expiresAt,
        channel: 'email',
        wantStart: tradingOpen(sim.day + 3),
        wantEnd: tradingOpen(sim.day + 5),
        lapsed: false,
        campaignId: c.id,
      };
      sim.addQuote(quote);
      sim.world = { ...sim.world, enquiries: [...sim.world.enquiries, enquiry] };
      sim.emit({
        kind: 'quote.issued',
        quoteId,
        renterId: renter.id,
        vehicleClass: quote.vehicleClass,
        ratePerDay: quote.ratePerDay,
        disclosedFees: [],
        renterAgeBand: renter.ageBand,
        campaignId: c.id,
        ...(renter.matchedPairId ? { matchedPairId: renter.matchedPairId } : {}),
      });
      reason = 'responded';
    } else if (responds) reason = available ? 'price_rejected' : 'already_engaged';
    sim.world = {
      ...sim.world,
      campaigns: sim.world.campaigns.map((x) =>
        x.id === c.id ? { ...x, respondedAt: sim.now, enquiryId, responseReason: reason } : x,
      ),
    };
    sim.emit({ kind: 'campaign.response', campaignId: c.id, enquiryId, reason });
  }
}
