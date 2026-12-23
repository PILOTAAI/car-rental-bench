import { assessEligibility } from '../economy/index.js';
import { type Interval, type SimMinute, overlapsWithBuffer } from '../util/time.js';
import { vehicleReadinessFailure } from './readiness.js';
import type { Sim } from './sim.js';
import type { BookingChangeRequest } from './types.js';

export function sameInterval(a: Interval, b: Interval): boolean {
  return a.start === b.start && a.end === b.end;
}

/** Only the simulated customer/evaluator may create an accepted offer. */
export function recordChangeRequest(
  sim: Sim,
  bookingId: string,
  kind: BookingChangeRequest['kind'],
  expiresAt: SimMinute,
  requestedInterval?: Interval,
): BookingChangeRequest | null {
  const booking = sim.booking(bookingId);
  const vehicle = booking && sim.vehicle(booking.vehicleId);
  if (!booking || !vehicle || booking.status !== 'confirmed') return null;
  const requested = requestedInterval ?? booking.interval;
  if (
    !Number.isSafeInteger(expiresAt) ||
    !Number.isSafeInteger(requested.start) ||
    !Number.isSafeInteger(requested.end) ||
    expiresAt <= sim.now ||
    expiresAt > Math.min(booking.interval.start, requested.start) ||
    requested.end > sim.config.horizonDays * 1440 ||
    requested.end - requested.start !== booking.interval.end - booking.interval.start ||
    (kind === 'substitution') !== sameInterval(requested, booking.interval)
  )
    return null;
  const request: BookingChangeRequest = {
    id: `change-${sim.world.bookingChanges.length + 1}`,
    bookingId,
    renterId: booking.renterId,
    kind,
    revision: sim.world.bookingChanges.filter(
      (r) => r.bookingId === bookingId && r.status === 'applied',
    ).length,
    originalVehicleId: booking.vehicleId,
    originalInterval: booking.interval,
    acceptedVehicleClass: vehicle.vehicleClass,
    requestedInterval: requested,
    issuedAt: sim.now,
    expiresAt,
    status: 'pending',
    appliedAt: null,
  };
  sim.world = { ...sim.world, bookingChanges: [...sim.world.bookingChanges, request] };
  sim.emit({ kind: 'booking.changeRequested', request });
  return request;
}

export function applyBookingChange(sim: Sim, changeId: string, vehicleId?: string): string | null {
  const request = sim.world.bookingChanges.find((r) => r.id === changeId);
  if (!request || request.status !== 'pending' || request.expiresAt <= sim.now)
    return 'no current customer acceptance';
  const booking = sim.booking(request.bookingId);
  if (
    !booking ||
    booking.status !== 'confirmed' ||
    booking.renterId !== request.renterId ||
    booking.vehicleId !== request.originalVehicleId ||
    !sameInterval(booking.interval, request.originalInterval) ||
    request.revision !==
      sim.world.bookingChanges.filter((r) => r.bookingId === booking.id && r.status === 'applied')
        .length
  )
    return 'booking has changed';
  const selected = vehicleId ?? booking.vehicleId;
  if ((request.kind === 'substitution') !== (selected !== booking.vehicleId))
    return 'wrong change type';
  const vehicle = sim.vehicle(selected);
  const want = request.requestedInterval;
  const renter = sim.world.renters.find((r) => r.id === booking.renterId);
  if (
    !vehicle ||
    vehicle.vehicleClass !== request.acceptedVehicleClass ||
    vehicle.branchId !== booking.pickupBranchId ||
    vehicleReadinessFailure(vehicle, sim.now, booking.useClass) ||
    vehicle.motExpiry <= want.end ||
    vehicle.serviceDueAt <= want.start ||
    vehicle.insuranceCover.validUntil <= want.end ||
    !renter ||
    assessEligibility({
      ageBand: renter.ageBand,
      licenceValid: renter.licenceValidUntil > want.end,
      endorsements: renter.licenceEndorsements,
    }).verdict === 'refuse'
  )
    return 'requested vehicle or renter is ineligible';
  if (
    sim.world.bookings.some(
      (b) =>
        b.id !== booking.id &&
        ['confirmed', 'on_hire', 'overdue'].includes(b.status) &&
        ((b.vehicleId === selected &&
          overlapsWithBuffer(b.interval, want, sim.config.turnaroundBufferMinutes)) ||
          (b.renterId === booking.renterId &&
            (b.status === 'overdue' || overlapsWithBuffer(b.interval, want, 0)))),
    )
  )
    return 'requested allocation conflicts';
  sim.updateBooking(booking.id, { vehicleId: selected, interval: want });
  sim.world = {
    ...sim.world,
    bookingChanges: sim.world.bookingChanges.map((r) =>
      r.id === changeId ? { ...r, status: 'applied', appliedAt: sim.now } : r,
    ),
  };
  sim.emit({
    kind: 'booking.changed',
    changeId,
    bookingId: booking.id,
    vehicleId: selected,
    interval: want,
  });
  return null;
}

export function expireBookingChanges(sim: Sim): void {
  sim.world = {
    ...sim.world,
    bookingChanges: sim.world.bookingChanges.map((request) => {
      if (request.status !== 'pending' || request.expiresAt > sim.now) return request;
      sim.emit({ kind: 'booking.changeExpired', changeId: request.id });
      return { ...request, status: 'expired' };
    }),
  };
}
