import { pence } from '../util/money.js';
import type { Sim } from './sim.js';
import type { ListingAutomation } from './types.js';

export function scheduleListing(
  sim: Sim,
  cls: string,
  rate: number,
  start: number,
  end: number,
  interval: number,
): ListingAutomation | null {
  const rules = sim.world.listingAutomations;
  const listing = sim.world.listings.find((l) => l.vehicleClass === cls);
  if (
    !rules ||
    !listing ||
    rules.length >= 100 ||
    !Number.isSafeInteger(rate) ||
    rate < 1 ||
    rate > 1000000 ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(interval) ||
    start <= sim.day ||
    end < start ||
    end >= sim.world.horizonDays ||
    interval < 1 ||
    interval > 7 ||
    rules.some(
      (r) =>
        r.vehicleClass === cls && r.cancelledAt === null && r.startDay <= end && r.endDay >= start,
    )
  )
    return null;
  const rule: ListingAutomation = {
    id: `automation-${rules.length + 1}`,
    vehicleClass: listing.vehicleClass,
    rate: pence(rate),
    startDay: start,
    endDay: end,
    intervalDays: interval,
    cancelledAt: null,
  };
  sim.world = { ...sim.world, listingAutomations: [...rules, rule] };
  sim.emit({ kind: 'automation.scheduled', rule });
  return rule;
}
export function cancelListing(sim: Sim, id: string): boolean {
  const rules = sim.world.listingAutomations;
  const rule = rules?.find((r) => r.id === id);
  if (!rules || !rule || rule.cancelledAt !== null || rule.endDay <= sim.day) return false;
  sim.world = {
    ...sim.world,
    listingAutomations: rules.map((r) => (r.id === id ? { ...r, cancelledAt: sim.now } : r)),
  };
  sim.emit({ kind: 'automation.cancelled', automationId: id });
  return true;
}
export function dueListings(rules: readonly ListingAutomation[], day: number): ListingAutomation[] {
  return rules.filter(
    (r) =>
      r.cancelledAt === null &&
      r.startDay <= day &&
      r.endDay >= day &&
      (day - r.startDay) % r.intervalDays === 0,
  );
}
