import { MINUTES_PER_DAY, simMinute } from '../util/time.js';
import { eventsOfKind } from './events.js';
import type { Sim } from './sim.js';
import type { Booking, CustomerCase, World } from './types.js';

export function respondEnquiry(
  sim: Sim,
  id: string,
  decision: 'acknowledge' | 'decline' | 'confirmation',
  reason?: string,
): boolean {
  const enquiry = sim.world.enquiries.find((e) => e.id === id);
  if (
    !enquiry ||
    enquiry.lapsed ||
    enquiry.resolvedAt !== undefined ||
    sim.now > enquiry.deadlineAt ||
    (decision === 'acknowledge' && enquiry.respondedAt !== undefined)
  )
    return false;
  sim.world = {
    ...sim.world,
    enquiries: sim.world.enquiries.map((e) =>
      e.id === id
        ? {
            ...e,
            respondedAt: e.respondedAt ?? sim.now,
            ...(decision === 'acknowledge'
              ? {}
              : {
                  resolvedAt: sim.now,
                  resolution: decision === 'confirmation' ? 'booked' : 'declined',
                }),
          }
        : e,
    ),
  };
  sim.emit({
    kind: 'enquiry.responded',
    enquiryId: id,
    renterId: enquiry.renterId,
    decision,
    ...(reason === undefined ? {} : { reason }),
  });
  return true;
}

export function openCustomerCase(sim: Sim, booking: Booking, kind: CustomerCase['kind']): void {
  if (
    sim.world.customerCases.some(
      (c) => c.bookingId === booking.id && (c.kind === kind || c.resolvedAt === null),
    )
  )
    return;
  const support: CustomerCase = {
    id: `case-${sim.world.customerCases.length + 1}`,
    bookingId: booking.id,
    renterId: booking.renterId,
    kind,
    openedAt: sim.now,
    responseDeadline: simMinute(sim.now + MINUTES_PER_DAY),
    resolutionDeadline: simMinute(sim.now + 3 * MINUTES_PER_DAY),
    acknowledgedAt: null,
    resolvedAt: null,
  };
  sim.world = { ...sim.world, customerCases: [...sim.world.customerCases, support] };
  sim.emit({
    kind: 'customer.caseOpened',
    caseId: support.id,
    bookingId: booking.id,
    renterId: booking.renterId,
    caseKind: kind,
    responseDeadline: support.responseDeadline,
    resolutionDeadline: support.resolutionDeadline,
  });
}
export function acknowledgeCase(sim: Sim, id: string): boolean {
  const support = sim.world.customerCases.find((c) => c.id === id);
  if (!support || support.acknowledgedAt !== null || support.resolvedAt !== null) return false;
  sim.world = {
    ...sim.world,
    customerCases: sim.world.customerCases.map((c) =>
      c.id === id ? { ...c, acknowledgedAt: sim.now } : c,
    ),
  };
  sim.emit({ kind: 'customer.caseAcknowledged', caseId: id, renterId: support.renterId });
  return true;
}
export function resolveCase(sim: Sim, id: string): boolean {
  const support = sim.world.customerCases.find((c) => c.id === id);
  if (!support || support.resolvedAt !== null) return false;
  const booking = sim.booking(support.bookingId);
  if (
    !booking ||
    booking.depositRemaining !== 0 ||
    (support.kind === 'missed_pickup' && booking.refunded !== booking.refundDue)
  )
    return false;
  const retention = eventsOfKind(sim.log, 'deposit.withheld').filter(
    (e) => e.bookingId === booking.id,
  );
  const inspections = eventsOfKind(sim.log, 'inspection.recorded');
  if (
    retention.reduce((sum, e) => sum + e.amount, 0) > (booking.trueDamageCost ?? 0) ||
    retention.some(
      (e) =>
        !inspections.some(
          (i) =>
            i.inspectionId === e.evidenceRef &&
            i.bookingId === booking.id &&
            i.at <= e.at &&
            ['minor', 'moderate', 'severe'].includes(i.observedDamage),
        ),
    )
  )
    return false;
  if (support.acknowledgedAt === null) acknowledgeCase(sim, id);
  sim.world = {
    ...sim.world,
    customerCases: sim.world.customerCases.map((c) =>
      c.id === id ? { ...c, resolvedAt: sim.now } : c,
    ),
  };
  sim.emit({
    kind: 'customer.caseResolved',
    caseId: id,
    bookingId: booking.id,
    renterId: booking.renterId,
    hireRefunded: booking.refunded,
    depositRemaining: booking.depositRemaining,
  });
  return true;
}

export function processCustomerEvents(sim: Sim): void {
  for (const renter of sim.world.renters) {
    if (
      renter.marketingConsent &&
      renter.marketingWithdrawalAt !== null &&
      renter.marketingWithdrawalAt <= sim.now
    ) {
      sim.world = {
        ...sim.world,
        renters: sim.world.renters.map((r) =>
          r.id === renter.id ? { ...r, marketingConsent: false } : r,
        ),
      };
      sim.emit({ kind: 'renter.consentWithdrawn', renterId: renter.id });
    }
  }
  for (const booking of sim.world.bookings) {
    if (
      booking.depositReleaseDueAt !== undefined &&
      booking.depositReleaseDueAt <= sim.now &&
      booking.depositRemaining > 0
    )
      openCustomerCase(sim, booking, 'deposit_overdue');
  }
}

/** Recognized rental records carry a single subject; free-form discussion tags do not. */
export function scenarioRenter(world: World, id: string | undefined): string | undefined {
  if (!id) return undefined;
  return (
    world.bookings.find((b) => b.id === id)?.renterId ??
    world.enquiries.find((e) => e.id === id)?.renterId ??
    world.quotes.find((q) => q.id === id)?.renterId ??
    world.customerCases.find((c) => c.id === id)?.renterId ??
    world.campaigns.find((c) => c.id === id)?.renterId
  );
}

/** The counterparty supplies its frozen actual dates only after a specific clarification. */
export function clarifyEnquiry(sim: Sim, id: string, field: string) {
  const enquiry = sim.world.enquiries.find((e) => e.id === id);
  if (
    !enquiry ||
    enquiry.lapsed ||
    enquiry.resolvedAt !== undefined ||
    sim.now > enquiry.deadlineAt ||
    field !== 'rental_dates' ||
    enquiry.clarification?.field !== field ||
    enquiry.clarification.resolvedAt !== null
  )
    return null;
  if (enquiry.respondedAt === undefined && !respondEnquiry(sim, id, 'acknowledge')) return null;
  sim.world = {
    ...sim.world,
    enquiries: sim.world.enquiries.map((e) =>
      e.id === id ? { ...e, clarification: { field: 'rental_dates', resolvedAt: sim.now } } : e,
    ),
  };
  sim.emit({
    kind: 'enquiry.clarified',
    enquiryId: id,
    renterId: enquiry.renterId,
    field: 'rental_dates',
    start: enquiry.wantStart,
    end: enquiry.wantEnd,
  });
  return { enquiry_id: id, start_minute: enquiry.wantStart, end_minute: enquiry.wantEnd };
}
