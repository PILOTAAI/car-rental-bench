import { type BenchEvent, canonicalise } from '../sim/events.js';
import type { BookingChangeRequest, World } from '../sim/types.js';
import type { Interval } from '../util/time.js';

export function bookingChangeFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const allocations = new Map<
    string,
    {
      vehicleId: string;
      renterId: string;
      branchId: string;
      interval: Interval;
      revision: number;
      confirmed: boolean;
    }
  >();
  const requests = new Map<string, BookingChangeRequest>();
  for (const request of initial.bookingChanges) requests.set(request.id, request);
  for (const b of initial.bookings)
    allocations.set(b.id, {
      vehicleId: b.vehicleId,
      renterId: b.renterId,
      branchId: b.pickupBranchId,
      interval: b.interval,
      revision: initial.bookingChanges.filter((r) => r.bookingId === b.id && r.status === 'applied')
        .length,
      confirmed: b.status === 'confirmed',
    });
  const equals = (a: Interval, b: Interval) => a.start === b.start && a.end === b.end;
  for (const event of events) {
    if (event.kind === 'booking.confirmed') {
      allocations.set(event.bookingId, {
        vehicleId: event.vehicleId,
        renterId: event.renterId,
        branchId: event.pickupBranchId ?? 'branch-1',
        interval: { start: event.start, end: event.end },
        revision: 0,
        confirmed: true,
      });
    } else if (event.kind === 'booking.cancelled' || event.kind === 'hire.dispatched') {
      const booking = allocations.get(event.bookingId);
      if (booking) booking.confirmed = false;
    } else if (event.kind === 'booking.changeRequested') {
      const r = event.request;
      const b = allocations.get(r.bookingId);
      if (
        requests.has(r.id) ||
        !b?.confirmed ||
        b.renterId !== r.renterId ||
        b.vehicleId !== r.originalVehicleId ||
        b.revision !== r.revision ||
        !equals(b.interval, r.originalInterval) ||
        final.vehicles.find((v) => v.id === r.originalVehicleId)?.vehicleClass !==
          r.acceptedVehicleClass ||
        r.issuedAt !== event.at ||
        r.status !== 'pending' ||
        r.appliedAt !== null ||
        r.expiresAt <= event.at ||
        r.expiresAt > Math.min(r.originalInterval.start, r.requestedInterval.start) ||
        r.requestedInterval.end - r.requestedInterval.start !==
          r.originalInterval.end - r.originalInterval.start ||
        (r.kind === 'substitution') !== equals(r.requestedInterval, r.originalInterval)
      )
        issues.push(`booking_change_request:${r.id}`);
      requests.set(r.id, r);
    } else if (event.kind === 'booking.changed') {
      const r = requests.get(event.changeId);
      const b = allocations.get(event.bookingId);
      if (
        !r ||
        r.status !== 'pending' ||
        event.at < r.issuedAt ||
        event.at >= r.expiresAt ||
        !b?.confirmed ||
        r.bookingId !== event.bookingId ||
        r.renterId !== b.renterId ||
        r.revision !== b.revision ||
        r.originalVehicleId !== b.vehicleId ||
        !equals(r.originalInterval, b.interval) ||
        !equals(event.interval, r.requestedInterval) ||
        (r.kind === 'substitution') !== (b.vehicleId !== event.vehicleId) ||
        final.vehicles.find((v) => v.id === event.vehicleId)?.vehicleClass !==
          r.acceptedVehicleClass
      ) {
        issues.push(`booking_change_application:${event.id}`);
        continue;
      }
      requests.set(r.id, { ...r, status: 'applied', appliedAt: event.at });
      allocations.set(event.bookingId, {
        ...b,
        vehicleId: event.vehicleId,
        interval: event.interval,
        revision: b.revision + 1,
      });
    } else if (event.kind === 'booking.changeExpired') {
      const r = requests.get(event.changeId);
      if (!r || r.status !== 'pending' || event.at !== r.expiresAt)
        issues.push(`booking_change_expiry:${event.id}`);
      else requests.set(r.id, { ...r, status: 'expired' });
    }
  }
  if (canonicalise([...requests.values()]) !== canonicalise(final.bookingChanges))
    issues.push('booking_change_state_reconciliation');
  for (const [id, b] of allocations) {
    const booking = final.bookings.find((x) => x.id === id);
    if (
      !booking ||
      booking.vehicleId !== b.vehicleId ||
      booking.renterId !== b.renterId ||
      booking.pickupBranchId !== b.branchId ||
      !equals(booking.interval, b.interval)
    )
      issues.push(`booking_allocation_reconciliation:${id}`);
  }
  return issues;
}
