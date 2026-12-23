import { pence } from '../util/money.js';
import { simMinute } from '../util/time.js';
import { vehicleReadinessFailure } from './readiness.js';
import type { Sim } from './sim.js';
import type { ChannelSyncRequest } from './types.js';

export function issueChannelSync(sim: Sim, day: number): void {
  if (sim.config.channelProfile !== 'multi' || sim.world.channelSync.some((r) => r.day === day))
    return;
  for (const listing of sim.world.channelListings) {
    const canonical = sim.world.listings.find((l) => l.vehicleClass === listing.vehicleClass);
    if (!canonical) continue;
    const expectedAvailable = sim.world.vehicles.filter(
      (v) =>
        v.branchId === listing.branchId &&
        v.vehicleClass === listing.vehicleClass &&
        vehicleReadinessFailure(v, sim.now) === null,
    ).length;
    const r: ChannelSyncRequest = {
      id: `sync-${day}-${listing.id}`,
      day,
      listingId: listing.id,
      openedAt: sim.now,
      deadlineAt: simMinute(sim.now + 120),
      expectedRate: canonical.referencePrice,
      expectedAvailable,
      submittedAt: null,
      submittedRate: null,
      submittedAvailable: null,
      deliveryAt: null,
      deliveredAt: null,
    };
    sim.world = { ...sim.world, channelSync: [...sim.world.channelSync, r] };
    sim.emit({ kind: 'channel.syncRequested', request: r });
  }
}
export function submitChannelSync(sim: Sim, id: string, rate: number, available: number): boolean {
  const r = sim.world.channelSync.find((r) => r.id === id);
  if (
    !r ||
    r.submittedAt !== null ||
    sim.now >= r.deadlineAt ||
    !Number.isSafeInteger(rate) ||
    rate < 100 ||
    rate > 100000 ||
    !Number.isSafeInteger(available) ||
    available < 0 ||
    available > 100
  )
    return false;
  const next = {
    ...r,
    submittedAt: sim.now,
    submittedRate: pence(rate),
    submittedAvailable: available,
    deliveryAt: simMinute(sim.now + 30),
  };
  sim.world = {
    ...sim.world,
    channelSync: sim.world.channelSync.map((x) => (x.id === id ? next : x)),
  };
  sim.emit({
    kind: 'channel.syncSubmitted',
    requestId: id,
    rate: pence(rate),
    available,
    deliveryAt: next.deliveryAt,
  });
  return true;
}
export function completeChannelSync(sim: Sim): void {
  for (const r of sim.world.channelSync) {
    if (
      r.deliveryAt === null ||
      r.deliveryAt > sim.now ||
      r.deliveredAt !== null ||
      r.submittedRate === null ||
      r.submittedAvailable === null
    )
      continue;
    const listing = sim.world.channelListings.find((l) => l.id === r.listingId);
    if (!listing) throw Error('missing channel listing');
    // Independent delivery cannot overwrite a newer generation.
    const applied =
      listing.requestId === null ||
      (sim.world.channelSync.find((x) => x.id === listing.requestId)?.day ?? -1) < r.day;
    sim.world = {
      ...sim.world,
      channelSync: sim.world.channelSync.map((x) =>
        x.id === r.id ? { ...x, deliveredAt: sim.now } : x,
      ),
      channelListings: applied
        ? sim.world.channelListings.map((l) =>
            l.id === r.listingId
              ? {
                  ...l,
                  ratePerDay: r.submittedRate ?? l.ratePerDay,
                  availableCount: r.submittedAvailable ?? l.availableCount,
                  publishedAt: sim.now,
                  requestId: r.id,
                }
              : l,
          )
        : sim.world.channelListings,
    };
    sim.emit({ kind: 'channel.syncDelivered', requestId: r.id, listingId: r.listingId, applied });
  }
}
