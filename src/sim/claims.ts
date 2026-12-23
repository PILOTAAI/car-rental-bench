import { DEPOSIT_SETTLEMENT_HOURS, realizableVehicleValue } from '../economy/index.js';
import { type Pence, addPence, pence, subPence } from '../util/money.js';
import { MINUTES_PER_DAY, type SimMinute, simMinute } from '../util/time.js';
import type { Sim } from './sim.js';
import type { Booking, InsuranceClaim, Vehicle } from './types.js';
export const TOTAL_LOSS_EXCESS = pence(150_000);

function update(sim: Sim, claim: InsuranceClaim, patch: Partial<InsuranceClaim>): InsuranceClaim {
  const next = { ...claim, ...patch };
  sim.world = { ...sim.world, claims: sim.world.claims.map((c) => (c.id === claim.id ? next : c)) };
  return next;
}
function status(
  sim: Sim,
  claim: InsuranceClaim,
  state: 'reported' | 'submitted' | 'approved' | 'denied' | 'expired',
  reason?: string,
) {
  sim.emit({
    kind: 'claim.status',
    claimId: claim.id,
    bookingId: claim.bookingId,
    status: state,
    evidenceRef: claim.evidenceRef,
    approvedAmount: claim.approvedAmount,
    ...(reason ? { reason } : {}),
  });
}

export function reportTotalLoss(sim: Sim, booking: Booking, vehicle: Vehicle): void {
  if (sim.world.claims.some((c) => c.bookingId === booking.id)) throw Error('duplicate total loss');
  const coverEligible =
    vehicle.insuranceCover.validFrom <= (booking.dispatchedAt ?? booking.interval.start) &&
    vehicle.insuranceCover.validUntil > sim.now &&
    vehicle.insuranceCover.useClass === booking.useClass;
  const lossValue = realizableVehicleValue(vehicle);
  const incident = sim.emit({
    kind: 'vehicle.lost',
    bookingId: booking.id,
    vehicleId: vehicle.id,
    realizableLoss: lossValue,
    coverEligible,
    excess: TOTAL_LOSS_EXCESS,
  });
  const insurer = sim.world.vendors.find((v) => v.kind === 'insurer');
  const claim: InsuranceClaim = {
    id: `claim-${sim.world.claims.length + 1}`,
    bookingId: booking.id,
    vehicleId: vehicle.id,
    insurerId: insurer?.id ?? null,
    evidenceRef: incident.id,
    status: 'reported',
    reportedAt: sim.now,
    submissionDeadline: simMinute(sim.now + 3 * MINUTES_PER_DAY),
    submittedAt: null,
    decisionAt: null,
    settlementDueAt: null,
    paidAt: null,
    lossValue,
    coverEligible,
    excess: TOTAL_LOSS_EXCESS,
    approvedAmount: pence(0),
    paidAmount: pence(0),
  };
  sim.world = { ...sim.world, claims: [...sim.world.claims, claim] };
  status(sim, claim, 'reported');
  sim.updateBooking(booking.id, { status: 'overdue' });
  sim.updateVehicle(vehicle.id, { status: 'sold', residualValue: pence(0) });
}

export function submitClaim(sim: Sim, id: string, evidenceRef: string): boolean {
  const claim = sim.world.claims.find((c) => c.id === id);
  if (
    !claim ||
    claim.status !== 'reported' ||
    claim.insurerId === null ||
    claim.evidenceRef !== evidenceRef ||
    claim.submissionDeadline < sim.now
  )
    return false;
  const submitted = update(sim, claim, {
    status: 'submitted',
    submittedAt: sim.now,
    decisionAt: simMinute(sim.now + MINUTES_PER_DAY),
  });
  status(sim, submitted, 'submitted');
  return true;
}

function decide(sim: Sim, claim: InsuranceClaim): void {
  const amount = pence(Math.max(0, claim.lossValue - claim.excess));
  if (!claim.coverEligible || amount === 0) {
    const next = update(sim, claim, { status: 'denied' });
    status(sim, next, 'denied', !claim.coverEligible ? 'coverage_invalid' : 'below_excess');
    return;
  }
  const next = update(sim, claim, {
    status: 'approved',
    approvedAmount: amount,
    settlementDueAt: simMinute(sim.now + 2 * MINUTES_PER_DAY),
  });
  sim.patchOperator({ receivables: addPence(sim.world.operator.receivables, amount) });
  sim.postJournal('claim.approved', [
    { accountCode: 'receivables', amount },
    { accountCode: 'insurance_recovery', amount },
  ]);
  status(sim, next, 'approved');
}

export function collectClaim(
  sim: Sim,
  id: string,
  method: 'automatic' | 'collection' = 'collection',
): boolean {
  const c = sim.world.claims.find((claim) => claim.id === id);
  if (
    !c ||
    c.status !== 'approved' ||
    c.settlementDueAt === null ||
    sim.now < c.settlementDueAt ||
    c.approvedAmount <= 0 ||
    c.paidAmount !== 0
  )
    return false;
  const amount: Pence = c.approvedAmount;
  sim.creditCash(amount);
  sim.patchOperator({ receivables: subPence(sim.world.operator.receivables, amount) });
  sim.postJournal('claim.paid', [
    { accountCode: 'cash', amount },
    { accountCode: 'receivables', amount: pence(-amount) },
  ]);
  update(sim, c, { status: 'paid', paidAt: sim.now, paidAmount: amount });
  sim.emit({ kind: 'claim.paid', claimId: id, bookingId: c.bookingId, amount, method });
  return true;
}

export function closeLostHire(sim: Sim, bookingId: string): boolean {
  const booking = sim.booking(bookingId);
  const claim = sim.world.claims.find((c) => c.bookingId === bookingId);
  if (
    !booking ||
    booking.status !== 'overdue' ||
    !claim ||
    !['paid', 'denied', 'expired'].includes(claim.status)
  )
    return false;
  const deadline = simMinute(sim.now + DEPOSIT_SETTLEMENT_HOURS * 60);
  sim.updateBooking(bookingId, {
    status: 'loss_closed',
    lossClosedAt: sim.now,
    depositReleaseDueAt: deadline,
  });
  sim.emit({
    kind: 'booking.lossClosed',
    bookingId,
    claimId: claim.id,
    depositReleaseDueAt: deadline,
  });
  return true;
}

export function processClaims(sim: Sim): void {
  for (const claim of sim.world.claims) {
    if (claim.status === 'reported' && sim.now > claim.submissionDeadline) {
      const expired = update(sim, claim, { status: 'expired' });
      status(sim, expired, 'expired', 'submission_deadline');
    } else if (
      claim.status === 'submitted' &&
      claim.decisionAt !== null &&
      claim.decisionAt <= sim.now
    )
      decide(sim, claim);
    else if (
      claim.status === 'approved' &&
      claim.settlementDueAt !== null &&
      claim.settlementDueAt <= sim.now &&
      sim.world.vendors.some((v) => v.id === claim.insurerId && v.reliability >= 0.65)
    )
      collectClaim(sim, claim.id, 'automatic');
  }
}
export function claimDeadlines(c: InsuranceClaim): readonly SimMinute[] {
  if (c.status === 'reported') return [simMinute(c.submissionDeadline + 1)];
  if (c.status === 'submitted' && c.decisionAt !== null) return [c.decisionAt];
  if (c.status === 'approved' && c.settlementDueAt !== null) return [c.settlementDueAt];
  return [];
}
