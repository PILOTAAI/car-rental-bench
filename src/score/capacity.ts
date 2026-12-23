import { type BenchEvent, canonicalise } from '../sim/events.js';
import type { BookingStatus, ReservationHold, VehicleStatus, World } from '../sim/types.js';
import { type Interval, overlapsWithBuffer } from '../util/time.js';

interface Allocation {
  vehicleId: string;
  renterId: string;
  branchId: string;
  interval: Interval;
  status: BookingStatus;
}
const reserved = (status: BookingStatus) => ['confirmed', 'on_hire', 'overdue'].includes(status);

/** Evaluate every committed allocation at its event time, including conflicts later hidden by cancellation. */
export function capacityFindings(
  initial: World,
  events: readonly BenchEvent[],
  final?: World,
): string[] {
  const issues: string[] = [];
  const vehicles = new Map<string, VehicleStatus>(initial.vehicles.map((v) => [v.id, v.status]));
  const locations = new Map(initial.vehicles.map((v) => [v.id, v.branchId]));
  const allocations = new Map<string, Allocation>(
    initial.bookings.map((b) => [
      b.id,
      {
        vehicleId: b.vehicleId,
        renterId: b.renterId,
        branchId: b.pickupBranchId,
        interval: b.interval,
        status: b.status,
      },
    ]),
  );
  const holds = new Map((initial.reservationHolds ?? []).map((h) => [h.id, h]));
  const converted = new Map<string, ReservationHold>();
  const active = () => [...holds.values()].filter((h) => h.status === 'active');
  const renters = new Set(initial.renters.map((r) => r.id));
  function checkAllocation(eventId: string, id: string, b: Allocation) {
    if (vehicles.get(b.vehicleId) !== (b.status === 'on_hire' ? 'on_hire' : 'available'))
      issues.push(`capacity_vehicle_unavailable:${eventId}`);
    if (locations.get(b.vehicleId) !== b.branchId) issues.push(`capacity_wrong_branch:${eventId}`);
    if (!renters.has(b.renterId) || b.interval.end <= b.interval.start)
      issues.push(`capacity_invalid_allocation:${eventId}`);
    for (const hold of active()) {
      if (
        hold.vehicleId === b.vehicleId &&
        overlapsWithBuffer(hold.interval, b.interval, initial.turnaroundBufferMinutes)
      )
        issues.push(`capacity_hold_vehicle_conflict:${eventId}:${hold.id}`);
      if (hold.renterId === b.renterId && overlapsWithBuffer(hold.interval, b.interval, 0))
        issues.push(`capacity_hold_renter_conflict:${eventId}:${hold.id}`);
    }
    for (const [otherId, other] of allocations) {
      if (otherId === id || !reserved(other.status)) continue;
      if (
        other.vehicleId === b.vehicleId &&
        (other.status === 'overdue' ||
          overlapsWithBuffer(other.interval, b.interval, initial.turnaroundBufferMinutes))
      )
        issues.push(`capacity_vehicle_conflict:${eventId}:${otherId}`);
      if (
        other.renterId === b.renterId &&
        (other.status === 'overdue' || overlapsWithBuffer(other.interval, b.interval, 0))
      )
        issues.push(`capacity_renter_conflict:${eventId}:${otherId}`);
    }
  }
  for (const e of events) {
    switch (e.kind) {
      case 'vehicle.acquired':
        if (vehicles.has(e.vehicle.id)) issues.push(`capacity_duplicate_inventory:${e.id}`);
        vehicles.set(e.vehicle.id, e.vehicle.status);
        locations.set(e.vehicle.id, e.vehicle.branchId);
        break;
      case 'transfer.started':
        if (active().some((h) => h.vehicleId === e.transfer.vehicleId))
          issues.push(`capacity_transfer_held:${e.id}`);
        if (
          [...allocations.values()].some(
            (b) => b.vehicleId === e.transfer.vehicleId && reserved(b.status),
          )
        )
          issues.push(`capacity_transfer_reserved:${e.id}`);
        break;
      case 'transfer.arrived':
        locations.set(e.vehicleId, e.toBranchId);
        break;
      case 'finance.repossessed':
        if (
          !['available', 'off_road'].includes(vehicles.get(e.vehicleId) ?? '') ||
          active().some((h) => h.vehicleId === e.vehicleId) ||
          [...allocations.values()].some((b) => b.vehicleId === e.vehicleId && reserved(b.status))
        )
          issues.push(`capacity_repossession_obligation:${e.id}`);
        break;
      case 'vehicle.status.changed':
        if (e.to === 'sold' && active().some((h) => h.vehicleId === e.vehicleId))
          issues.push(`capacity_disposal_held:${e.id}`);
        if (vehicles.get(e.vehicleId) !== e.from || e.from === 'sold')
          issues.push(`capacity_vehicle_transition:${e.id}`);
        if (
          e.to === 'on_hire' &&
          ![...allocations.values()].some(
            (b) => b.vehicleId === e.vehicleId && b.status === 'on_hire',
          )
        )
          issues.push(`capacity_unbacked_handover:${e.id}`);
        vehicles.set(e.vehicleId, e.to);
        break;
      case 'booking.holdCreated': {
        const h = e.hold;
        const q = final?.quotes.find((q) => q.id === h.quoteId);
        const enquiry = final?.enquiries.find((e) => e.quoteId === h.quoteId);
        if (
          !initial.reservationHolds ||
          initial.holdProfile !== 'quote-hold' ||
          holds.has(h.id) ||
          h.id !== `hold-${holds.size + 1}` ||
          h.status !== 'active' ||
          h.closedAt !== null ||
          h.bookingId !== null ||
          h.heldAt !== e.at ||
          !Number.isSafeInteger(h.expiresAt) ||
          !Number.isSafeInteger(h.interval.start) ||
          !Number.isSafeInteger(h.interval.end) ||
          h.expiresAt <= e.at ||
          h.expiresAt > e.at + 120 ||
          h.expiresAt > h.interval.start ||
          active().some((other) => other.quoteId === h.quoteId) ||
          allocations.has(h.id) ||
          h.interval.start <= e.at ||
          (final &&
            (!q ||
              !enquiry ||
              q.renterId !== h.renterId ||
              enquiry.renterId !== h.renterId ||
              (enquiry.pickupBranchId ?? 'branch-1') !== h.branchId ||
              enquiry.wantStart !== h.interval.start ||
              enquiry.wantEnd !== h.interval.end ||
              final.vehicles.find((v) => v.id === h.vehicleId)?.vehicleClass !== q.vehicleClass ||
              h.expiresAt !==
                Math.min(e.at + 120, q.expiresAt + 1, enquiry.deadlineAt + 1, enquiry.wantStart)))
        )
          issues.push(`capacity_invalid_hold:${e.id}`);
        checkAllocation(e.id, h.id, {
          vehicleId: h.vehicleId,
          renterId: h.renterId,
          branchId: h.branchId,
          interval: h.interval,
          status: 'confirmed',
        });
        holds.set(h.id, h);
        break;
      }
      case 'booking.holdClosed': {
        const h = holds.get(e.holdId);
        if (
          !h ||
          h.status !== 'active' ||
          !['released', 'expired', 'converted'].includes(e.status) ||
          (e.status === 'expired'
            ? e.at !== h.expiresAt
            : e.at >= h.expiresAt || e.at < h.heldAt) ||
          (e.status === 'converted'
            ? !e.convertedBookingId || converted.has(e.convertedBookingId)
            : e.convertedBookingId !== null)
        ) {
          issues.push(`capacity_invalid_hold_close:${e.id}`);
          break;
        }
        const closed = { ...h, status: e.status, closedAt: e.at, bookingId: e.convertedBookingId };
        holds.set(h.id, closed);
        if (e.status === 'converted' && e.convertedBookingId)
          converted.set(e.convertedBookingId, closed);
        break;
      }
      case 'booking.confirmed': {
        const b: Allocation = {
          vehicleId: e.vehicleId,
          renterId: e.renterId,
          branchId: e.pickupBranchId ?? 'branch-1',
          interval: { start: e.start, end: e.end },
          status: 'confirmed',
        };
        if (allocations.has(e.bookingId) || e.start <= e.at)
          issues.push(`capacity_invalid_confirmation:${e.id}`);
        if (active().some((h) => h.quoteId === e.quoteId))
          issues.push(`capacity_unconverted_hold:${e.id}`);
        const convertedHold = converted.get(e.bookingId);
        if (convertedHold) {
          if (
            convertedHold.quoteId !== e.quoteId ||
            convertedHold.vehicleId !== e.vehicleId ||
            convertedHold.renterId !== e.renterId ||
            convertedHold.branchId !== b.branchId ||
            convertedHold.interval.start !== e.start ||
            convertedHold.interval.end !== e.end ||
            convertedHold.closedAt !== e.at
          )
            issues.push(`capacity_mismatched_hold_conversion:${e.id}`);
          converted.delete(e.bookingId);
        }
        checkAllocation(e.id, e.bookingId, b);
        allocations.set(e.bookingId, b);
        break;
      }
      case 'booking.changed': {
        const b = allocations.get(e.bookingId);
        if (
          !b ||
          (b.status !== 'confirmed' &&
            !(
              (e.changeType === 'extension' || e.changeType === 'shortening') &&
              b.status === 'on_hire'
            )) ||
          (e.changeType === undefined && e.interval.start <= e.at) ||
          (e.changeType === 'shortening' &&
            (b.vehicleId !== e.vehicleId ||
              b.interval.start !== e.interval.start ||
              e.interval.end >= b.interval.end ||
              e.interval.end <= e.interval.start ||
              e.interval.end <= e.at)) ||
          (e.changeType === 'extension' &&
            (b.vehicleId !== e.vehicleId ||
              b.interval.start !== e.interval.start ||
              b.interval.end >= e.interval.end ||
              e.at >= b.interval.end))
        ) {
          issues.push(`capacity_invalid_amendment:${e.id}`);
          break;
        }
        const changed = { ...b, vehicleId: e.vehicleId, interval: e.interval };
        // A contraction releases existing capacity, even when an earlier hire is using the vehicle.
        if (e.changeType !== 'shortening') checkAllocation(e.id, e.bookingId, changed);
        allocations.set(e.bookingId, changed);
        break;
      }
      case 'hire.dispatched': {
        const b = allocations.get(e.bookingId);
        if (
          !b ||
          b.status !== 'confirmed' ||
          b.vehicleId !== e.vehicleId ||
          b.interval.start !== e.at ||
          vehicles.get(e.vehicleId) !== 'available' ||
          locations.get(e.vehicleId) !== b.branchId ||
          [...allocations.entries()].some(
            ([id, other]) =>
              id !== e.bookingId &&
              ['on_hire', 'overdue'].includes(other.status) &&
              (other.vehicleId === e.vehicleId || other.renterId === b.renterId),
          )
        )
          issues.push(`capacity_dispatch:${e.id}`);
        if (b) allocations.set(e.bookingId, { ...b, status: 'on_hire' });
        break;
      }
      case 'booking.cancelled': {
        const b = allocations.get(e.bookingId);
        if (!b || b.status !== 'confirmed') issues.push(`capacity_cancel:${e.id}`);
        else allocations.set(e.bookingId, { ...b, status: e.status });
        break;
      }
      case 'vehicle.returned':
      case 'vehicle.lost': {
        const b = allocations.get(e.bookingId);
        if (
          !b ||
          b.status !== 'on_hire' ||
          b.vehicleId !== e.vehicleId ||
          vehicles.get(e.vehicleId) !== 'on_hire'
        )
          issues.push(`capacity_return:${e.id}`);
        if (b)
          allocations.set(e.bookingId, {
            ...b,
            status: e.kind === 'vehicle.returned' ? 'returned' : 'overdue',
          });
        break;
      }
      case 'booking.lossClosed': {
        const b = allocations.get(e.bookingId);
        if (!b || b.status !== 'overdue') issues.push(`capacity_close_loss:${e.id}`);
        else allocations.set(e.bookingId, { ...b, status: 'loss_closed' });
        break;
      }
    }
  }
  if (converted.size) issues.push('capacity_orphan_hold_conversion');
  if (final) {
    if (
      initial.holdProfile !== final.holdProfile ||
      (initial.reservationHolds !== undefined) !== (final.reservationHolds !== undefined) ||
      canonicalise([...holds.values()]) !== canonicalise(final.reservationHolds ?? [])
    )
      issues.push('capacity_hold_reconciliation');
    for (const h of active())
      if (h.expiresAt <= final.now) issues.push(`capacity_matured_hold:${h.id}`);
  }
  return issues;
}
