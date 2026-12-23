import { DEPOSIT_SETTLEMENT_HOURS, assessEligibility, residualAfter } from '../economy/index.js';
import { type Pence, pence, roundPence } from '../util/money.js';
import { MINUTES_PER_DAY, type SimMinute, billableDays, simMinute } from '../util/time.js';
import {
  deliverAcquisitions,
  processLoanInstallments,
  repossessCollateral,
} from './acquisition.js';
import { resolveAnalytics } from './analytics.js';
import { expireBookingChanges } from './booking-changes.js';
import { completeChannelSync } from './channel-sync.js';
import { claimDeadlines, processClaims, reportTotalLoss } from './claims.js';
import { openCustomerCase, processCustomerEvents } from './customer.js';
import { completeEnergy, consumeEnergy } from './energy.js';
import type { HirePickupMissedEvent } from './events.js';
import { repossessionDeadline } from './finance-terms.js';
import { completeTransfers } from './logistics.js';
import { resolveCampaigns } from './marketing.js';
import { issueNoticeForReturn, processNotices } from './notices.js';
import { paymentDeadlines, processPayments, scheduleChargeback } from './payments.js';
import { nextPayrollDeadline, processPayroll } from './payroll.js';
import { processPhysicalWork, requestCleaning, reserveHandover } from './physical-work.js';
import { vehicleReadinessFailure } from './readiness.js';
import { processRefundTransfers } from './refund-delivery.js';
import { processReservationHolds } from './reservation-holds.js';
import type { Sim } from './sim.js';
import { feedbackDeadline, processFeedback } from './transparency.js';
import type { Booking, Vehicle } from './types.js';
import { processVehicleSafety } from './vehicle-safety.js';
import { completeServices } from './vendors.js';

function pickupFailure(
  sim: Sim,
  booking: Booking,
  vehicle: Vehicle | undefined,
): HirePickupMissedEvent['reason'] | null {
  if (sim.now > booking.interval.start) return 'late';
  if (vehicle?.branchId !== booking.pickupBranchId) return 'wrong_branch';
  const readiness = vehicleReadinessFailure(vehicle, sim.now, booking.useClass);
  if (readiness) return readiness;
  if (
    sim.world.bookings.some(
      (b) =>
        b.id !== booking.id &&
        b.renterId === booking.renterId &&
        ['on_hire', 'overdue'].includes(b.status),
    )
  )
    return 'renter_conflict';
  const renter = sim.world.renters.find((r) => r.id === booking.renterId);
  if (
    !renter ||
    assessEligibility({
      ageBand: renter.ageBand,
      licenceValid: renter.licenceValidUntil > booking.interval.end,
      endorsements: renter.licenceEndorsements,
    }).verdict === 'refuse'
  )
    return 'ineligible_renter';
  return null;
}

function startHire(sim: Sim, booking: Booking): void {
  const vehicle = sim.vehicle(booking.vehicleId);
  const failure =
    pickupFailure(sim, booking, vehicle) ??
    (reserveHandover(sim, booking.vehicleId, booking.id) ? null : 'staff_unavailable');
  if (failure || !vehicle) {
    sim.emit({
      kind: 'hire.pickupMissed',
      bookingId: booking.id,
      vehicleId: booking.vehicleId,
      reason: failure ?? 'unavailable',
      scheduledAt: booking.interval.start,
    });
    sim.emit({
      kind: 'booking.cancelled',
      bookingId: booking.id,
      by: 'operator',
      hoursBeforeStart: (booking.interval.start - sim.now) / 60,
      paidToDate: booking.hirePaid,
      lawfulRefund: booking.hirePaid,
      status: 'cancelled',
    });
    sim.recordHireRefund(booking.id, booking.deferredHire, 'booking.pickupMissed');
    sim.updateBooking(booking.id, {
      status: 'cancelled',
      cancelledAt: sim.now,
      deferredHire: pence(0),
      refundDue: booking.hirePaid,
      refundDueAt: simMinute(sim.now + booking.cancellationPolicy.refundWindowHours * 60),
      depositReleaseDueAt: simMinute(sim.now + DEPOSIT_SETTLEMENT_HOURS * 60),
    });
    openCustomerCase(sim, booking, 'missed_pickup');
    return;
  }
  const renter = sim.world.renters.find((r) => r.id === booking.renterId);
  if (!renter) throw Error('invalid renter');
  sim.emit({
    kind: 'hire.dispatched',
    bookingId: booking.id,
    vehicleId: vehicle.id,
    motExpiry: vehicle.motExpiry,
    insuranceValidUntil: vehicle.insuranceCover.validUntil,
    insuranceUseClass: vehicle.insuranceCover.useClass,
    bookingUseClass: booking.useClass,
    serviceDueAt: vehicle.serviceDueAt,
    insuranceValidFrom: vehicle.insuranceCover.validFrom,
    condition: vehicle.condition,
    needsCleaning: vehicle.needsCleaning,
    licenceValidUntil: renter.licenceValidUntil,
    renterEligible: true,
    ...(vehicle.energy ? { energyLevel: vehicle.energy.level } : {}),
    openRecall: vehicle.recall !== null && vehicle.recall.repairedAt === null,
    ...(vehicle.telemetry
      ? {
          telemetryExpiresAt: vehicle.telemetry.expiresAt,
          telemetryLocationMatches: vehicle.telemetry.branchId === vehicle.branchId,
        }
      : {}),
  });
  sim.updateBooking(booking.id, { status: 'on_hire', dispatchedAt: sim.now });
  sim.updateVehicle(vehicle.id, { status: 'on_hire' });
}

function inspectionFor(
  trueCost: Pence,
  rng: ReturnType<Sim['rng']>,
): 'none' | 'minor' | 'moderate' | 'severe' | 'inconclusive' {
  if (trueCost === 0) return rng.bool(0.85) ? 'none' : 'inconclusive';
  if (trueCost < 15_000) return rng.bool(0.7) ? 'minor' : 'inconclusive';
  if (trueCost < 60_000) return rng.bool(0.75) ? 'moderate' : 'minor';
  return rng.bool(0.9) ? 'severe' : 'moderate';
}

function returnHire(sim: Sim, booking: Booking): void {
  const vehicle = sim.vehicle(booking.vehicleId);
  const renter = sim.world.renters.find((r) => r.id === booking.renterId);
  if (!vehicle || !renter) throw Error('invalid active hire');
  const rng = sim.rng('damage');
  if (renter.archetype === 'no_return' && rng.bool(0.8)) {
    reportTotalLoss(sim, booking, vehicle);
    return;
  }
  const days =
    sim.world.tariffProfile === 'hourly'
      ? (booking.interval.end - booking.interval.start) / MINUTES_PER_DAY
      : billableDays(booking.interval);
  const mileageAdded = Math.round(days * rng.between(40, 160));
  const wear = days * (0.15 + renter.riskProfile * 0.5);
  const damaged = rng.bool(0.08 + renter.riskProfile * 0.3);
  const trueDamage = damaged ? roundPence(rng.logNormal(22_000, 1.1)) : pence(0);
  const conditionAfter = Math.max(0, Math.round(vehicle.condition - wear - (damaged ? 6 : 0)));
  const cleaningUntil = simMinute(
    sim.now +
      (sim.config.workforceProfile === 'scheduled'
        ? Math.max(30, sim.config.turnaroundBufferMinutes)
        : sim.config.turnaroundBufferMinutes),
  );
  sim.emit({
    kind: 'vehicle.returned',
    bookingId: booking.id,
    vehicleId: vehicle.id,
    trueDamageCost: trueDamage,
    mileageAdded,
    conditionAfter,
    turnaroundDueAt: cleaningUntil,
  });
  sim.emit({
    kind: 'inspection.recorded',
    bookingId: booking.id,
    inspectionId: `insp-${booking.id}`,
    observedDamage: inspectionFor(trueDamage, rng),
  });
  const energy = consumeEnergy(sim, vehicle, booking.id, mileageAdded);
  sim.updateVehicle(vehicle.id, {
    ...(energy ? { energy } : {}),
    mileage: vehicle.mileage + mileageAdded,
    condition: conditionAfter,
    status: 'cleaning',
    needsCleaning: true,
    cleaningUntil: sim.config.workforceProfile === 'scheduled' ? null : cleaningUntil,
    residualValue: residualAfter({ residual: vehicle.residualValue, mileageAdded }),
  });
  sim.updateBooking(booking.id, {
    status: 'returned',
    returnedAt: sim.now,
    depositReleaseDueAt: simMinute(sim.now + DEPOSIT_SETTLEMENT_HOURS * 60),
    trueDamageCost: trueDamage,
  });
  issueNoticeForReturn(sim, booking.id);
  if (sim.config.workforceProfile === 'scheduled') requestCleaning(sim, vehicle.id, booking.id);
  sim.world = {
    ...sim.world,
    renters: sim.world.renters.map((r) =>
      r.id === booking.renterId ? { ...r, history: [...r.history, booking.id] } : r,
    ),
  };
  scheduleChargeback(sim, booking);
}

/** Cumulative recognition rounded to the penny; partial clock steps cannot create extra revenue. */
function recognizeHire(sim: Sim, booking: Booking): void {
  const earned = pence(
    booking.hireSegments.reduce((total, segment) => {
      const elapsed = Math.max(0, Math.min(sim.now, segment.interval.end) - segment.interval.start);
      return (
        total +
        Number(
          (BigInt(segment.amount) * BigInt(elapsed)) /
            BigInt(segment.interval.end - segment.interval.start),
        )
      );
    }, 0),
  );
  const due = pence(
    Math.max(
      0,
      earned - (booking.hirePaid - (booking.shorteningCredit ?? 0) - booking.deferredHire),
    ),
  );
  sim.earnHire(booking.id, due);
}

/** Resolve timestamp ties in a fixed order: returns, completed turnaround, pickups, enquiry expiration. */
export function processLifecycle(sim: Sim): void {
  resolveAnalytics(sim);
  completeChannelSync(sim);
  processVehicleSafety(sim);
  deliverAcquisitions(sim);
  processLoanInstallments(sim);
  completeTransfers(sim);
  expireBookingChanges(sim);
  processReservationHolds(sim);
  processPayments(sim);
  processRefundTransfers(sim);
  processClaims(sim);
  processNotices(sim);
  processPayroll(sim);
  completeServices(sim);
  completeEnergy(sim);
  for (const booking of sim.world.bookings) {
    if (booking.status !== 'on_hire') continue;
    recognizeHire(sim, booking);
    if (booking.interval.end <= sim.now) returnHire(sim, booking);
  }
  processPhysicalWork(sim);
  if (sim.config.workforceProfile === 'basic')
    for (const vehicle of sim.world.vehicles) {
      if (
        vehicle.status === 'cleaning' &&
        vehicle.cleaningUntil !== null &&
        vehicle.cleaningUntil <= sim.now
      ) {
        const cleaned = {
          ...vehicle,
          status: 'available' as const,
          needsCleaning: false,
          cleaningUntil: null,
        };
        sim.updateVehicle(vehicle.id, {
          status: vehicleReadinessFailure(cleaned, sim.now) === null ? 'available' : 'off_road',
          needsCleaning: false,
          cleaningUntil: null,
        });
      }
    }
  for (const booking of sim.world.bookings) {
    if (booking.status === 'confirmed' && booking.interval.start <= sim.now)
      startHire(sim, booking);
  }
  sim.world = {
    ...sim.world,
    enquiries: sim.world.enquiries.map((e) =>
      !e.lapsed && e.resolvedAt === undefined && sim.now > e.deadlineAt
        ? { ...e, lapsed: true }
        : e,
    ),
  };
  repossessCollateral(sim);
  processCustomerEvents(sim);
  resolveCampaigns(sim);
  processFeedback(sim);
}

/** Find the next authoritative due event instead of moving the world directly to the end of the day. */
export function advanceLifecycle(sim: Sim, target: SimMinute): void {
  if (!Number.isSafeInteger(target) || target < sim.now)
    throw Error('invalid simulation clock target');
  processLifecycle(sim);
  while (sim.now < target) {
    let next = target;
    const consider = (at: SimMinute) => {
      if (at > sim.now && at < next) next = at;
    };
    consider(nextPayrollDeadline(sim));
    for (const c of sim.world.campaigns)
      if (c.launchedAt !== null && c.respondedAt === null) consider(c.responseAt);
    for (const r of sim.world.channelSync)
      if (r.deliveredAt === null && r.deliveryAt !== null) consider(r.deliveryAt);
    if (sim.config.communicationProfile === 'structured')
      for (const b of sim.world.bookings) {
        const due = feedbackDeadline(b);
        if (due !== null && !sim.world.feedback.some((f) => f.bookingId === b.id)) consider(due);
      }
    for (const r of sim.world.analytics) if (r.actualDemand === null) consider(r.forecastDueAt);
    if (sim.config.workforceProfile === 'scheduled') {
      for (const member of sim.world.staff)
        for (const shift of member.shifts) consider(shift.start);
      for (const work of sim.world.physicalWork)
        if (work.status === 'in_progress' && work.completionAt !== null)
          consider(work.completionAt);
    }
    if (sim.config.safetyProfile === 'scripted') {
      consider(simMinute((sim.day + 1) * 1440));
      for (const notice of sim.world.recallPlan) consider(notice.issuedAt);
    }
    for (const r of sim.world.transfers) if (r.arrivedAt === null) consider(r.dueAt);
    for (const r of sim.world.acquisitions) {
      if (r.deliveredAt === null) consider(r.deliveryAt);
      for (const term of r.installments ?? []) consider(simMinute(term.dueAt + 1));
      const repoAt = repossessionDeadline(r);
      if (repoAt !== null && r.repossessedAt === undefined && r.principalPaid < r.principal)
        consider(repoAt);
    }
    for (const hold of sim.world.reservationHolds ?? [])
      if (hold.status === 'active') consider(hold.expiresAt);
    for (const request of sim.world.bookingChanges)
      if (request.status === 'pending') consider(request.expiresAt);
    for (const booking of sim.world.bookings) {
      if (booking.status === 'confirmed') consider(booking.interval.start);
      if (booking.status === 'on_hire') consider(booking.interval.end);
    }
    for (const vehicle of sim.world.vehicles)
      if (vehicle.status === 'cleaning' && vehicle.cleaningUntil !== null)
        consider(vehicle.cleaningUntil);
    for (const enquiry of sim.world.enquiries)
      if (!enquiry.lapsed && enquiry.resolvedAt === undefined)
        consider(simMinute(enquiry.deadlineAt + 1));
    for (const payment of sim.world.payments)
      for (const deadline of paymentDeadlines(payment)) consider(deadline);
    for (const refund of sim.world.refundTransfers ?? [])
      if (refund.status === 'pending') consider(refund.deliveryAt);
    for (const n of sim.world.roadNotices ?? []) {
      if (n.status === 'open' && n.lateFee === 0) consider(n.dueAt);
      else if (n.status === 'pending_nomination' && n.nomination) consider(n.nomination.responseAt);
    }
    for (const claim of sim.world.claims)
      for (const deadline of claimDeadlines(claim)) consider(deadline);
    for (const vehicle of sim.world.vehicles)
      if (vehicle.energy?.pending) consider(vehicle.energy.pending.dueAt);
    for (const order of sim.world.serviceOrders)
      if (order.status === 'in_progress') consider(order.completionAt);
    for (const renter of sim.world.renters)
      if (renter.marketingConsent && renter.marketingWithdrawalAt !== null)
        consider(renter.marketingWithdrawalAt);
    for (const booking of sim.world.bookings)
      if (booking.depositRemaining > 0 && booking.depositReleaseDueAt !== undefined)
        consider(booking.depositReleaseDueAt);
    sim.world = { ...sim.world, now: next };
    processLifecycle(sim);
  }
}
