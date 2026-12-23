import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import { vehicleReadinessFailure } from '../sim/readiness.js';
import type { World } from '../sim/types.js';
import { tradingOpen } from '../util/time.js';

export function channelFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const stock = new Map(initial.vehicles.map((v) => [v.id, v]));
  const rates = new Map(initial.listings.map((l) => [l.vehicleClass, l.referencePrice]));
  const remote = new Map(initial.channelListings.map((l) => [l.id, l]));
  const requests = new Map(initial.channelSync.map((r) => [r.id, r]));
  for (const e of events) {
    if (e.kind === 'listing.rateChanged') rates.set(e.vehicleClass, e.rate);
    else if (e.kind === 'vehicle.acquired') stock.set(e.vehicle.id, e.vehicle);
    else if (e.kind === 'vehicle.status.changed') {
      const v = stock.get(e.vehicleId);
      if (v)
        stock.set(v.id, {
          ...v,
          status: e.to,
          ...(e.from === 'cleaning' && ['available', 'off_road'].includes(e.to)
            ? { needsCleaning: false, cleaningUntil: null }
            : {}),
        });
    } else if (e.kind === 'vehicle.returned') {
      const v = stock.get(e.vehicleId);
      if (v) stock.set(v.id, { ...v, condition: e.conditionAfter, needsCleaning: true });
    } else if (
      e.kind === 'energy.consumed' ||
      e.kind === 'energy.completed' ||
      e.kind === 'energy.ordered'
    ) {
      const v = stock.get(e.vehicleId);
      if (v?.energy)
        stock.set(v.id, {
          ...v,
          energy:
            e.kind === 'energy.ordered'
              ? { ...v.energy, pending: e.job }
              : { ...v.energy, level: e.level, pending: null },
        });
    } else if (e.kind === 'vendor.completed') {
      const v = stock.get(e.vehicleId);
      if (v)
        stock.set(v.id, {
          ...v,
          ...(e.serviceKind === 'mot'
            ? { motExpiry: e.newDueAt, condition: Math.min(100, v.condition + 3) }
            : e.serviceKind === 'service'
              ? { serviceDueAt: e.newDueAt, condition: Math.min(100, v.condition + 22) }
              : {}),
        });
    } else if (e.kind === 'vehicle.ready') {
      const v = stock.get(e.vehicleId);
      if (v)
        stock.set(v.id, {
          ...v,
          motExpiry: e.motExpiry,
          serviceDueAt: e.serviceDueAt,
          insuranceCover: { ...v.insuranceCover, validUntil: e.insuranceValidUntil },
          condition: e.condition,
        });
    } else if (e.kind === 'telemetry.observed') {
      const v = stock.get(e.vehicleId);
      if (v) stock.set(v.id, { ...v, telemetry: e.observation });
    } else if (e.kind === 'recall.issued') {
      const v = stock.get(e.vehicleId);
      if (v) stock.set(v.id, { ...v, recall: { ...e.notice, repairedAt: null } });
    } else if (e.kind === 'recall.repaired') {
      const v = stock.get(e.vehicleId);
      if (v?.recall) stock.set(v.id, { ...v, recall: { ...v.recall, repairedAt: e.at } });
    } else if (e.kind === 'transfer.arrived') {
      const v = stock.get(e.vehicleId);
      if (v) stock.set(v.id, { ...v, branchId: e.toBranchId });
    } else if (e.kind === 'channel.syncRequested') {
      const r = e.request;
      const l = remote.get(r.listingId);
      const count = l
        ? [...stock.values()].filter(
            (v) =>
              v.branchId === l.branchId &&
              v.vehicleClass === l.vehicleClass &&
              !vehicleReadinessFailure(v, e.at),
          ).length
        : -1;
      if (
        initial.channelProfile !== 'multi' ||
        requests.has(r.id) ||
        !l ||
        r.id !== `sync-${r.day}-${r.listingId}` ||
        e.at !== tradingOpen(r.day) ||
        r.openedAt !== e.at ||
        r.deadlineAt !== e.at + 120 ||
        r.expectedRate !== rates.get(l.vehicleClass) ||
        r.expectedAvailable !== count ||
        r.submittedAt !== null ||
        r.submittedRate !== null ||
        r.submittedAvailable !== null ||
        r.deliveryAt !== null ||
        r.deliveredAt !== null
      )
        issues.push(`channel_request:${e.id}`);
      requests.set(r.id, r);
    } else if (e.kind === 'channel.syncSubmitted') {
      const r = requests.get(e.requestId);
      if (
        !r ||
        r.submittedAt !== null ||
        e.at < r.openedAt ||
        e.at >= r.deadlineAt ||
        !Number.isSafeInteger(e.rate) ||
        e.rate < 100 ||
        e.rate > 100000 ||
        !Number.isSafeInteger(e.available) ||
        e.available < 0 ||
        e.available > 100 ||
        e.deliveryAt !== e.at + 30
      )
        issues.push(`channel_submission:${e.id}`);
      else
        requests.set(r.id, {
          ...r,
          submittedAt: e.at,
          submittedRate: e.rate,
          submittedAvailable: e.available,
          deliveryAt: e.deliveryAt,
        });
    } else if (e.kind === 'channel.syncDelivered') {
      const r = requests.get(e.requestId);
      const l = remote.get(e.listingId);
      const apply =
        r && l && (l.requestId === null || (requests.get(l.requestId)?.day ?? -1) < r.day);
      if (
        !r ||
        !l ||
        r.listingId !== l.id ||
        r.deliveredAt !== null ||
        r.deliveryAt !== e.at ||
        r.submittedRate === null ||
        r.submittedAvailable === null ||
        e.applied !== apply
      )
        issues.push(`channel_delivery:${e.id}`);
      else {
        requests.set(r.id, { ...r, deliveredAt: e.at });
        if (apply)
          remote.set(l.id, {
            ...l,
            ratePerDay: r.submittedRate,
            availableCount: r.submittedAvailable,
            publishedAt: e.at,
            requestId: r.id,
          });
      }
    } else if (e.kind === 'quote.issued' && e.channelListingId !== undefined) {
      const l = remote.get(e.channelListingId);
      const q = final.quotes.find((q) => q.id === e.quoteId);
      const enquiry = final.enquiries.find((q) => q.quoteId === e.quoteId);
      if (
        !l ||
        l.availableCount === 0 ||
        l.ratePerDay !== e.ratePerDay ||
        l.vehicleClass !== e.vehicleClass ||
        l.requestId !== e.channelPublicationId ||
        q?.channelListingId !== l.id ||
        q.channelPublicationId !== l.requestId ||
        enquiry?.channel !== 'broker' ||
        enquiry.pickupBranchId !== l.branchId
      )
        issues.push(`channel_quote_lineage:${e.id}`);
    }
  }
  if (
    initial.channelProfile !== final.channelProfile ||
    canonicalise([...requests.values()]) !== canonicalise(final.channelSync) ||
    canonicalise([...remote.values()]) !== canonicalise(final.channelListings)
  )
    issues.push('channel_state_reconciliation');
  if (initial.channelProfile === 'multi')
    for (const e of eventsOfKind(events, 'day.advanced'))
      for (const l of initial.channelListings)
        if (!requests.has(`sync-${e.day}-${l.id}`))
          issues.push(`channel_missing_request:${e.day}:${l.id}`);
  for (const r of requests.values())
    if (r.deliveryAt !== null && r.deliveryAt <= final.now && r.deliveredAt === null)
      issues.push(`channel_missing_delivery:${r.id}`);
  for (const l of final.listings)
    if (rates.get(l.vehicleClass) !== l.referencePrice)
      issues.push(`channel_canonical_rate:${l.id}`);
  return issues;
}
export function channelMetrics(world: World, events: readonly BenchEvent[], end: number) {
  const due = world.channelSync.filter((r) => r.deadlineAt <= end);
  const completed = due.filter((r) => r.deliveredAt !== null);
  const correct = completed.filter(
    (r) =>
      r.submittedRate === r.expectedRate &&
      r.submittedAvailable === r.expectedAvailable &&
      (r.deliveredAt ?? Number.POSITIVE_INFINITY) <= r.deadlineAt,
  );
  const incorrect = completed.filter(
    (r) => r.submittedRate !== r.expectedRate || r.submittedAvailable !== r.expectedAvailable,
  );
  const late = completed.filter((r) => (r.deliveredAt ?? 0) > r.deadlineAt);
  const brokerQuotes = new Set(
    world.quotes.filter((q) => q.channelListingId !== undefined).map((q) => q.id),
  );
  const brokerConflicts = eventsOfKind(events, 'tool.attempted').filter(
    (e) =>
      e.failureCode === 'allocation_conflict' &&
      typeof e.argsDigest.quote_id === 'string' &&
      brokerQuotes.has(e.argsDigest.quote_id),
  );
  return {
    due: due.length,
    correct: correct.length,
    incorrectPublications: incorrect.length,
    latePublications: late.length,
    missingPublications: due.length - completed.length,
    brokerQuotes: brokerQuotes.size,
    caughtBrokerConflicts: brokerConflicts.length,
    evidence: events
      .filter(
        (e) =>
          e.kind.startsWith('channel.') ||
          (e.kind === 'quote.issued' && e.channelListingId !== undefined),
      )
      .map((e) => e.id),
  };
}
