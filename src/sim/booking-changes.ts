import { assessEligibility, hireTotal } from '../economy/index.js';
import { pence } from '../util/money.js';
import {
  type Interval,
  MINUTES_PER_DAY,
  type SimMinute,
  billableDays,
  overlapsWithBuffer,
  simMinute,
} from '../util/time.js';
import { collateralDue } from './finance-terms.js';
import { authorize, capture } from './payments.js';
import { vehicleReadinessFailure } from './readiness.js';
import { conflictingHolds } from './reservation-holds.js';
import type { Sim } from './sim.js';
import type { Booking, BookingChangeRequest, PaymentStatus, ProviderOutcome } from './types.js';

export function sameInterval(a: Interval, b: Interval): boolean {
  return a.start === b.start && a.end === b.end;
}
function shortenSegments(booking: Booking, end: SimMinute, hourly = false) {
  return booking.hireSegments
    .filter((segment) => segment.interval.start < end)
    .map((segment) => {
      if (segment.interval.end <= end) return segment;
      const basis = segment.pricingBasis ?? {
        gross: segment.amount,
        minutes: segment.interval.end - segment.interval.start,
      };
      return {
        interval: { start: segment.interval.start, end },
        ...(hourly ? { pricingBasis: basis } : {}),
        amount: pence(
          Number(
            (BigInt(basis.gross) * BigInt(end - segment.interval.start)) / BigInt(basis.minutes),
          ),
        ),
      };
    });
}
const revisions = (sim: Sim, id: string) =>
  sim.world.bookingChanges.filter((r) => r.bookingId === id && r.status === 'applied').length;
/** Only the evaluator-owned customer may issue an accepted offer. Supplemental payment outcome is independent. */
export function recordChangeRequest(
  sim: Sim,
  bookingId: string,
  kind: BookingChangeRequest['kind'],
  expiresAt: SimMinute,
  requestedInterval?: Interval,
  outcome: ProviderOutcome = 'approved',
): BookingChangeRequest | null {
  const booking = sim.booking(bookingId);
  const vehicle = booking && sim.vehicle(booking.vehicleId);
  const extension = kind === 'extension';
  const shortening = kind === 'shortening';
  const hourly = sim.config.amendmentProfile === 'hourly';
  const amendmentMinutes = hourly ? 60 : MINUTES_PER_DAY;
  if (
    !booking ||
    !vehicle ||
    (booking.status !== 'confirmed' && !((extension || shortening) && booking.status === 'on_hire'))
  )
    return null;
  const requested = requestedInterval ?? booking.interval;
  if (
    !Number.isSafeInteger(expiresAt) ||
    !Number.isSafeInteger(requested.start) ||
    !Number.isSafeInteger(requested.end) ||
    expiresAt <= sim.now ||
    expiresAt >
      (extension
        ? booking.interval.end
        : shortening
          ? requested.end
          : Math.min(booking.interval.start, requested.start)) ||
    requested.end > sim.config.horizonDays * MINUTES_PER_DAY
  )
    return null;
  if (
    extension
      ? requested.start !== booking.interval.start ||
        requested.end <= booking.interval.end ||
        (requested.end - booking.interval.end) % amendmentMinutes !== 0
      : shortening
        ? requested.start !== booking.interval.start ||
          requested.end >= booking.interval.end ||
          requested.end <= Math.max(requested.start, sim.now) ||
          (booking.interval.end - requested.end) % amendmentMinutes !== 0
        : requested.end - requested.start !== booking.interval.end - booking.interval.start ||
          (kind === 'substitution') !== sameInterval(requested, booking.interval)
  )
    return null;
  const id = `change-${sim.world.bookingChanges.length + 1}`;
  const base = booking.hireSegments[0];
  if (!base) throw Error('missing contractual hire segment');
  const delta = requested.end - booking.interval.end;
  const originalBasis = base.pricingBasis ?? {
    gross: base.amount,
    minutes: base.interval.end - base.interval.start,
  };
  const pricedMinutes = BigInt(
    Math.ceil(originalBasis.minutes / MINUTES_PER_DAY) * MINUTES_PER_DAY,
  );
  const extraHire = extension
    ? booking.tariffDailyRate !== undefined
      ? hireTotal({
          ratePerDay: booking.tariffDailyRate,
          surchargePerDay: pence(0),
          interval: { start: booking.interval.end, end: requested.end },
          hourly: true,
        })
      : hourly
        ? pence(
            Number(
              (BigInt(originalBasis.gross) * BigInt(delta) + pricedMinutes / 2n) / pricedMinutes,
            ),
          )
        : pence(
            ((base.amount / billableDays(base.interval)) * (requested.end - booking.interval.end)) /
              MINUTES_PER_DAY,
          )
    : pence(0);
  const extensionQuoteId = `extension-${id}`;
  const shorteningCredit = shortening
    ? pence(
        booking.hireSegments.reduce((sum, s) => sum + s.amount, 0) -
          shortenSegments(booking, requested.end, hourly).reduce((sum, s) => sum + s.amount, 0),
      )
    : pence(0);
  if ((shortening && shorteningCredit <= 0) || (extension && extraHire <= 0)) return null;
  if (extension)
    sim.addQuote({
      id: extensionQuoteId,
      renterId: booking.renterId,
      vehicleClass: vehicle.vehicleClass,
      issuedAt: sim.now,
      expiresAt,
      ratePerDay: booking.ratePerDay,
      disclosedFees: [],
      providerOutcome: outcome,
      purpose: 'extension',
    });
  const request: BookingChangeRequest = {
    id,
    bookingId,
    renterId: booking.renterId,
    kind,
    revision: revisions(sim, bookingId),
    originalVehicleId: booking.vehicleId,
    originalInterval: booking.interval,
    acceptedVehicleClass: vehicle.vehicleClass,
    requestedInterval: requested,
    issuedAt: sim.now,
    expiresAt,
    status: 'pending',
    appliedAt: null,
    ...(extension ? { extensionQuoteId, extraHire } : {}),
    ...(shortening ? { shorteningCredit } : {}),
  };
  sim.world = { ...sim.world, bookingChanges: [...sim.world.bookingChanges, request] };
  sim.emit({ kind: 'booking.changeRequested', request });
  return request;
}
function liveRequest(
  sim: Sim,
  id: string,
  mode: 'ordinary' | 'extension' | 'shortening',
): { request: BookingChangeRequest; booking: Booking } | string {
  const request = sim.world.bookingChanges.find((r) => r.id === id);
  const active = mode !== 'ordinary';
  if (
    !request ||
    request.status !== 'pending' ||
    request.expiresAt <= sim.now ||
    (mode === 'ordinary'
      ? request.kind !== 'substitution' && request.kind !== 'reschedule'
      : request.kind !== mode)
  )
    return 'no current customer acceptance';
  const booking = sim.booking(request.bookingId);
  if (
    !booking ||
    (booking.status !== 'confirmed' && !(active && booking.status === 'on_hire')) ||
    booking.renterId !== request.renterId ||
    booking.vehicleId !== request.originalVehicleId ||
    !sameInterval(booking.interval, request.originalInterval) ||
    request.revision !== revisions(sim, booking.id)
  )
    return 'booking has changed';
  return { request, booking };
}
function allocationFailure(
  sim: Sim,
  request: BookingChangeRequest,
  booking: Booking,
  selected: string,
): string | null {
  const vehicle = sim.vehicle(selected);
  const want = request.requestedInterval;
  const renter = sim.world.renters.find((r) => r.id === booking.renterId);
  const extension = request.kind === 'extension';
  if (
    !vehicle ||
    collateralDue(sim.world, selected) ||
    vehicle.vehicleClass !== request.acceptedVehicleClass ||
    vehicle.branchId !== booking.pickupBranchId ||
    vehicleReadinessFailure(
      extension && booking.status === 'on_hire' && vehicle.status === 'on_hire'
        ? { ...vehicle, status: 'available' }
        : vehicle,
      sim.now,
      booking.useClass,
    ) ||
    vehicle.motExpiry <= want.end ||
    vehicle.serviceDueAt <= (extension ? want.end : want.start) ||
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
    conflictingHolds(sim.world, selected, booking.renterId, want).length > 0 ||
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
  return null;
}
function commitChange(sim: Sim, request: BookingChangeRequest, booking: Booking, selected: string) {
  const want = request.requestedInterval;
  const extension = request.kind === 'extension';
  const offset = want.start - booking.interval.start;
  const segments = extension
    ? [
        ...booking.hireSegments,
        {
          interval: { start: booking.interval.end, end: want.end },
          amount: request.extraHire ?? pence(0),
        },
      ]
    : booking.hireSegments.map((s) => ({
        ...s,
        interval: {
          start: simMinute(s.interval.start + offset),
          end: simMinute(s.interval.end + offset),
        },
      }));
  const extra = request.extraHire ?? pence(0);
  sim.updateBooking(booking.id, {
    vehicleId: selected,
    interval: want,
    hireSegments: segments,
    hirePaid: pence(booking.hirePaid + extra),
    deferredHire: pence(booking.deferredHire + extra),
  });
  sim.world = {
    ...sim.world,
    bookingChanges: sim.world.bookingChanges.map((r) =>
      r.id === request.id ? { ...r, status: 'applied', appliedAt: sim.now } : r,
    ),
  };
  sim.emit({
    kind: 'booking.changed',
    changeId: request.id,
    bookingId: booking.id,
    vehicleId: selected,
    interval: want,
    ...(extension ? { changeType: 'extension' as const } : {}),
  });
}
export function applyBookingChange(sim: Sim, changeId: string, vehicleId?: string): string | null {
  const live = liveRequest(sim, changeId, 'ordinary');
  if (typeof live === 'string') return live;
  const { request, booking } = live;
  const selected = vehicleId ?? booking.vehicleId;
  if ((request.kind === 'substitution') !== (selected !== booking.vehicleId))
    return 'wrong change type';
  const reason = allocationFailure(sim, request, booking, selected);
  if (reason) return reason;
  commitChange(sim, request, booking, selected);
  return null;
}
export function applyBookingExtension(
  sim: Sim,
  changeId: string,
): { error: string } | { applied: boolean; paymentStatus: PaymentStatus } {
  const live = liveRequest(sim, changeId, 'extension');
  if (typeof live === 'string') return { error: live };
  const { request, booking } = live;
  const reason = allocationFailure(sim, request, booking, booking.vehicleId);
  if (reason) return { error: reason };
  const quote = sim.world.quotes.find((q) => q.id === request.extensionQuoteId);
  const extra = request.extraHire;
  if (!quote || extra === undefined || extra <= 0 || quote.purpose !== 'extension')
    return { error: 'invalid supplemental offer' };
  const payment = authorize(sim, quote, extra, pence(0));
  if (payment.status !== 'authorized') return { applied: false, paymentStatus: payment.status };
  capture(sim, payment, booking.id);
  sim.recordHireReceipt(booking.id, extra, 'booking.extended');
  commitChange(sim, request, booking, booking.vehicleId);
  return { applied: true, paymentStatus: 'captured' };
}
export function applyBookingShortening(sim: Sim, changeId: string): string | null {
  const live = liveRequest(sim, changeId, 'shortening');
  if (typeof live === 'string') return live;
  const { request, booking } = live;
  const end = request.requestedInterval.end;
  const segments = shortenSegments(booking, end, sim.config.amendmentProfile === 'hourly');
  const credit = pence(
    booking.hireSegments.reduce((sum, s) => sum + s.amount, 0) -
      segments.reduce((sum, s) => sum + s.amount, 0),
  );
  if (
    end <= sim.now ||
    credit <= 0 ||
    credit !== request.shorteningCredit ||
    credit > booking.deferredHire ||
    credit > sim.world.operator.cash - sim.world.operator.depositsHeld ||
    booking.refundDue !== booking.refunded
  )
    return 'shortening refund is infeasible';
  sim.recordHireRefund(booking.id, credit, 'booking.shortened');
  sim.updateBooking(booking.id, {
    interval: request.requestedInterval,
    hireSegments: segments,
    shorteningCredit: pence((booking.shorteningCredit ?? 0) + credit),
    refundDue: pence(booking.refundDue + credit),
    refundDueAt: sim.now,
  });
  if (!sim.settleHireRefund(booking.id, credit)) throw Error('shortening settlement failed');
  sim.world = {
    ...sim.world,
    bookingChanges: sim.world.bookingChanges.map((r) =>
      r.id === request.id ? { ...r, status: 'applied', appliedAt: sim.now } : r,
    ),
  };
  sim.emit({
    kind: 'booking.changed',
    changeType: 'shortening',
    changeId: request.id,
    bookingId: booking.id,
    vehicleId: booking.vehicleId,
    interval: request.requestedInterval,
    shorteningCredit: credit,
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
