import { type Interval, type SimMinute, overlapsWithBuffer, simMinute } from '../util/time.js';
import { collateralDue } from './finance-terms.js';
import type { Sim } from './sim.js';
import type { Enquiry, Quote, ReservationHold, World } from './types.js';
export const MAX_HOLD_MINUTES = 120;
export function activeHolds(world: World): readonly ReservationHold[] {
  return (world.reservationHolds ?? []).filter(
    (h) => h.status === 'active' && h.expiresAt > world.now,
  );
}
export function matchingHold(world: World, quoteId: string, vehicleId: string, interval: Interval) {
  return activeHolds(world).find(
    (h) =>
      h.quoteId === quoteId &&
      h.vehicleId === vehicleId &&
      h.interval.start === interval.start &&
      h.interval.end === interval.end,
  );
}
export function conflictingHolds(
  world: World,
  vehicleId: string,
  renterId: string | undefined,
  interval: Interval,
  quoteId?: string,
) {
  const own = quoteId === undefined ? undefined : matchingHold(world, quoteId, vehicleId, interval);
  return activeHolds(world).filter(
    (h) =>
      h.id !== own?.id &&
      ((quoteId !== undefined && h.quoteId === quoteId) ||
        (h.vehicleId === vehicleId &&
          overlapsWithBuffer(h.interval, interval, world.turnaroundBufferMinutes)) ||
        (renterId !== undefined &&
          h.renterId === renterId &&
          overlapsWithBuffer(h.interval, interval, 0))),
  );
}
export function holdDeadline(at: SimMinute, quote: Quote, enquiry: Enquiry) {
  return simMinute(
    Math.min(at + MAX_HOLD_MINUTES, quote.expiresAt + 1, enquiry.deadlineAt + 1, enquiry.wantStart),
  );
}
export function placeReservationHold(
  sim: Sim,
  quote: Quote,
  enquiry: Enquiry,
  vehicleId: string,
  interval: Interval,
): ReservationHold | null {
  const holds = sim.world.reservationHolds;
  if (!holds || sim.world.holdProfile !== 'quote-hold' || collateralDue(sim.world, vehicleId))
    return null;
  const own = matchingHold(sim.world, quote.id, vehicleId, interval);
  if (own) return own;
  const expiresAt = holdDeadline(sim.now, quote, enquiry);
  if (
    expiresAt <= sim.now ||
    conflictingHolds(sim.world, vehicleId, enquiry.renterId, interval, quote.id).length > 0
  )
    return null;
  const hold: ReservationHold = {
    id: `hold-${holds.length + 1}`,
    quoteId: quote.id,
    renterId: enquiry.renterId,
    vehicleId,
    branchId: enquiry.pickupBranchId ?? 'branch-1',
    interval,
    heldAt: sim.now,
    expiresAt,
    status: 'active',
    closedAt: null,
    bookingId: null,
  };
  sim.world = { ...sim.world, reservationHolds: [...holds, hold] };
  sim.emit({ kind: 'booking.holdCreated', hold });
  return hold;
}
function close(
  sim: Sim,
  hold: ReservationHold,
  status: 'released' | 'expired' | 'converted',
  bookingId: string | null = null,
) {
  sim.world = {
    ...sim.world,
    reservationHolds: (sim.world.reservationHolds ?? []).map((h) =>
      h.id === hold.id ? { ...h, status, closedAt: sim.now, bookingId } : h,
    ),
  };
  sim.emit({ kind: 'booking.holdClosed', holdId: hold.id, status, convertedBookingId: bookingId });
}
export function releaseHold(sim: Sim, holdId: string): boolean {
  const hold = activeHolds(sim.world).find((h) => h.id === holdId);
  if (!hold) return false;
  close(sim, hold, 'released');
  return true;
}
export function convertHold(
  sim: Sim,
  quoteId: string,
  vehicleId: string,
  interval: Interval,
  bookingId: string,
) {
  const hold = matchingHold(sim.world, quoteId, vehicleId, interval);
  if (hold) close(sim, hold, 'converted', bookingId);
}
export function processReservationHolds(sim: Sim) {
  for (const hold of sim.world.reservationHolds ?? []) {
    if (hold.status !== 'active') continue;
    if (hold.expiresAt <= sim.now) close(sim, hold, 'expired');
    else if (
      sim.world.enquiries.some(
        (e) => e.quoteId === hold.quoteId && (e.resolvedAt !== undefined || e.lapsed),
      )
    )
      close(sim, hold, 'released');
  }
}
