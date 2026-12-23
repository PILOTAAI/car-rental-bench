import { realizableVehicleValue } from '../economy/index.js';
import { type Pence, pence, roundPence } from '../util/money.js';
import { MINUTES_PER_DAY, simMinute } from '../util/time.js';
import { openingEnergy } from './energy.js';
import { collateralDue } from './finance-terms.js';
import { branchOccupancy } from './logistics.js';
import { activeHolds } from './reservation-holds.js';
import type { Sim } from './sim.js';
import type { Acquisition, CapitalOffer, LoanLateFee, Vehicle, World } from './types.js';
import { recordTelemetry } from './vehicle-safety.js';

/** Fixed, public synthetic seller terms. The budget is independent of subsequent sales or borrowing. */
export function capitalOffers(): CapitalOffer[] {
  const offers = [
    { id: 'capital-1', vehicleClass: 'economy', price: pence(400_000) },
    { id: 'capital-2', vehicleClass: 'compact', price: pence(600_000) },
    { id: 'capital-3', vehicleClass: 'estate', price: pence(900_000) },
  ] as const;
  return offers.map(({ id, vehicleClass, price }) => ({
    id,
    vehicleClass,
    price,
    expiresAt: simMinute(15 * MINUTES_PER_DAY),
    deliveryMinutes: 2 * MINUTES_PER_DAY,
    financePrincipal: roundPence(price * 0.75),
    financeFee: roundPence(price * 0.015),
    financeTermMinutes: 14 * MINUTES_PER_DAY,
  }));
}

export function acquireVehicle(
  sim: Sim,
  offerId: string,
  terms: 'cash' | 'finance',
  acceptedPrice: number,
): Acquisition | null {
  const offer = sim.world.capitalOffers.find((o) => o.id === offerId);
  if (
    !offer ||
    offer.expiresAt <= sim.now ||
    acceptedPrice !== offer.price ||
    sim.world.acquisitions.some((r) => r.offerId === offerId)
  )
    return null;
  const branch = sim.world.branches[0];
  if (!branch || branchOccupancy(sim.world, branch.id) >= branch.capacity) return null;
  const principal = terms === 'finance' ? offer.financePrincipal : pence(0);
  const fee = terms === 'finance' ? offer.financeFee : pence(0);
  const upfront = pence(offer.price - principal + fee);
  if (
    sim.world.acquisitions.reduce((sum, r) => sum + r.price + r.financeFee, 0) + offer.price + fee >
      sim.world.capitalBudget ||
    sim.world.operator.cash - sim.world.operator.depositsHeld < upfront
  )
    return null;
  const id = `acquisition-${sim.world.acquisitions.length + 1}`;
  const deliveryAt = simMinute(sim.now + offer.deliveryMinutes);
  const vehicle: Vehicle = {
    ...(sim.config.energyProfile === 'mixed'
      ? { energy: openingEnergy(sim.world.vehicles.length) }
      : {}),
    id: `veh-${id}`,
    vehicleClass: offer.vehicleClass,
    plate: `ACQ-${offer.id}`,
    branchId: branch.id,
    recall: null,
    telemetry: null,
    mileage: 15000,
    condition: 100,
    motExpiry: simMinute(deliveryAt + 365 * MINUTES_PER_DAY),
    serviceDueAt: simMinute(deliveryAt + 120 * MINUTES_PER_DAY),
    insuranceCover: {
      useClass: 'self_drive_hire',
      validFrom: deliveryAt,
      validUntil: simMinute(deliveryAt + 365 * MINUTES_PER_DAY),
    },
    residualValue: offer.price,
    acquiredAt: sim.now,
    ageMonthsAtAcquisition: 12,
    financePerDay: pence(0),
    status: 'pending_delivery',
    needsCleaning: false,
    cleaningUntil: null,
  };
  const acquisition: Acquisition = {
    id,
    offerId,
    vehicleId: vehicle.id,
    terms,
    price: offer.price,
    principal,
    financeFee: fee,
    principalPaid: pence(0),
    acquiredAt: sim.now,
    deliveryAt,
    deliveredAt: null,
    principalDueAt: principal > 0 ? simMinute(sim.now + offer.financeTermMinutes) : null,
    ...(sim.world.financeProfile === 'installments' && principal > 0
      ? {
          installments: [
            {
              dueAt: simMinute(sim.now + Math.floor(offer.financeTermMinutes / 2)),
              cumulativePrincipal: pence(Math.floor(principal / 2)),
            },
            {
              dueAt: simMinute(sim.now + offer.financeTermMinutes),
              cumulativePrincipal: principal,
            },
          ],
          lateFees: [],
        }
      : {}),
  };
  sim.debitCash(pence(offer.price - principal), 'investing');
  if (fee > 0) sim.debitCash(fee, 'financing');
  sim.postJournal(
    'vehicle.acquired',
    [
      { accountCode: 'cash', amount: pence(-upfront) },
      { accountCode: 'fleet_assets', amount: realizableVehicleValue(vehicle) },
      { accountCode: 'loan_principal', amount: principal },
      { accountCode: 'finance_expense', amount: fee },
    ],
    vehicle.id,
  );
  sim.world = {
    ...sim.world,
    vehicles: [...sim.world.vehicles, vehicle],
    acquisitions: [...sim.world.acquisitions, acquisition],
  };
  sim.emit({ kind: 'vehicle.acquired', acquisition, vehicle });
  return acquisition;
}

export function deliverAcquisitions(sim: Sim): void {
  for (const r of sim.world.acquisitions) {
    if (r.deliveredAt !== null || r.deliveryAt > sim.now) continue;
    if (sim.vehicle(r.vehicleId)?.status !== 'pending_delivery')
      throw Error('invalid acquisition delivery state');
    const vehicle = sim.vehicle(r.vehicleId);
    if (!vehicle) throw Error('missing purchased vehicle');
    recordTelemetry(sim, vehicle);
    sim.updateVehicle(r.vehicleId, { status: 'available' });
    sim.world = {
      ...sim.world,
      acquisitions: sim.world.acquisitions.map((a) =>
        a.id === r.id ? { ...a, deliveredAt: sim.now } : a,
      ),
    };
    sim.emit({ kind: 'vehicle.delivered', acquisitionId: r.id, vehicleId: r.vehicleId });
  }
}

export function repayPrincipal(sim: Sim, id: string, amount: number): boolean {
  const r = sim.world.acquisitions.find((a) => a.id === id);
  if (
    !r ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    amount > r.principal - r.principalPaid ||
    amount > sim.world.operator.cash - sim.world.operator.depositsHeld
  )
    return false;
  sim.debitCash(pence(amount), 'financing');
  sim.postJournal('finance.principalPaid', [
    { accountCode: 'cash', amount: pence(-amount) },
    { accountCode: 'loan_principal', amount: pence(-amount) },
  ]);
  sim.world = {
    ...sim.world,
    acquisitions: sim.world.acquisitions.map((a) =>
      a.id === id ? { ...a, principalPaid: pence(a.principalPaid + amount) } : a,
    ),
  };
  sim.emit({ kind: 'finance.principalPaid', acquisitionId: id, amount: pence(amount) });
  return true;
}

export function titleEncumbered(sim: Sim, vehicleId: string): boolean {
  return sim.world.acquisitions.some(
    (r) =>
      r.vehicleId === vehicleId &&
      (r.principalPaid < r.principal || (r.lateFees ?? []).some((f) => f.paid < f.amount)),
  );
}

export function lateFeeOutstanding(world: World): Pence {
  return pence(
    world.acquisitions.reduce(
      (sum, r) => sum + (r.lateFees ?? []).reduce((total, f) => total + f.amount - f.paid, 0),
      0,
    ),
  );
}
/** Each missed principal tranche incurs one fixed synthetic charge at the first minute overdue. */
export function processLoanInstallments(sim: Sim) {
  for (const r of sim.world.acquisitions) {
    if (!r.installments || !r.lateFees) continue;
    for (const [index, installment] of r.installments.entries()) {
      const previous = r.installments[index - 1]?.cumulativePrincipal ?? 0;
      const missing = installment.cumulativePrincipal - Math.max(previous, r.principalPaid);
      const current = sim.world.acquisitions.find((a) => a.id === r.id);
      if (
        installment.dueAt >= sim.now ||
        missing <= 0 ||
        current?.lateFees?.some((f) => f.installmentDueAt === installment.dueAt)
      )
        continue;
      const amount = pence(Math.ceil(missing / 100));
      const fee: LoanLateFee = {
        installmentDueAt: installment.dueAt,
        assessedAt: sim.now,
        payableAt: simMinute(sim.now + 3 * MINUTES_PER_DAY),
        amount,
        paid: pence(0),
      };
      sim.world = {
        ...sim.world,
        acquisitions: sim.world.acquisitions.map((a) =>
          a.id === r.id ? { ...a, lateFees: [...(a.lateFees ?? []), fee] } : a,
        ),
      };
      sim.postJournal(
        'finance.lateFeeAccrued',
        [
          { accountCode: 'finance_expense', amount },
          { accountCode: 'finance_late_payable', amount },
        ],
        r.vehicleId,
      );
      sim.emit({ kind: 'finance.lateFeeAccrued', acquisitionId: r.id, fee });
    }
  }
}
export function payLateFee(sim: Sim, id: string, amount: number): boolean {
  const r = sim.world.acquisitions.find((a) => a.id === id);
  if (
    !r?.lateFees ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    amount > r.lateFees.reduce((sum, f) => sum + f.amount - f.paid, 0) ||
    amount > sim.world.operator.cash - sim.world.operator.depositsHeld
  )
    return false;
  let remaining = amount;
  const allocations: { installmentDueAt: LoanLateFee['installmentDueAt']; amount: Pence }[] = [];
  const fees = r.lateFees.map((f) => {
    const paid = Math.min(remaining, f.amount - f.paid);
    remaining -= paid;
    if (paid > 0) allocations.push({ installmentDueAt: f.installmentDueAt, amount: pence(paid) });
    return { ...f, paid: pence(f.paid + paid) };
  });
  sim.debitCash(pence(amount), 'financing');
  sim.postJournal(
    'finance.lateFeePaid',
    [
      { accountCode: 'cash', amount: pence(-amount) },
      { accountCode: 'finance_late_payable', amount: pence(-amount) },
    ],
    r.vehicleId,
  );
  sim.world = {
    ...sim.world,
    acquisitions: sim.world.acquisitions.map((a) => (a.id === id ? { ...a, lateFees: fees } : a)),
  };
  sim.emit({ kind: 'finance.lateFeePaid', acquisitionId: id, amount: pence(amount), allocations });
  return true;
}

/** Preserve existing renter commitments; liquidate only when the asset is physically free. */
export function repossessCollateral(sim: Sim): void {
  for (const r of sim.world.acquisitions) {
    const v = sim.vehicle(r.vehicleId);
    if (
      !v ||
      !collateralDue(sim.world, v.id) ||
      !['available', 'off_road'].includes(v.status) ||
      v.energy?.pending ||
      activeHolds(sim.world).some((h) => h.vehicleId === v.id) ||
      sim.world.bookings.some(
        (b) => b.vehicleId === v.id && ['confirmed', 'on_hire', 'overdue'].includes(b.status),
      )
    )
      continue;
    const proceeds = roundPence(realizableVehicleValue(v) * 0.92);
    const principalSettled = pence(Math.min(proceeds, r.principal - r.principalPaid));
    let surplus = pence(proceeds - principalSettled);
    const feeAllocations: { installmentDueAt: LoanLateFee['installmentDueAt']; amount: Pence }[] =
      [];
    const fees = (r.lateFees ?? []).map((f) => {
      const amount = pence(Math.min(surplus, f.amount - f.paid));
      surplus = pence(surplus - amount);
      if (amount > 0) feeAllocations.push({ installmentDueAt: f.installmentDueAt, amount });
      return { ...f, paid: pence(f.paid + amount) };
    });
    const feesSettled = pence(proceeds - principalSettled - surplus);
    if (surplus > 0) sim.creditCash(surplus, 'investing');
    sim.postJournal(
      'finance.repossessed',
      [
        { accountCode: 'fleet_disposal_income', amount: proceeds },
        { accountCode: 'loan_principal', amount: pence(-principalSettled) },
        { accountCode: 'finance_late_payable', amount: pence(-feesSettled) },
        { accountCode: 'cash', amount: surplus },
      ],
      v.id,
    );
    sim.world = {
      ...sim.world,
      acquisitions: sim.world.acquisitions.map((a) =>
        a.id === r.id
          ? {
              ...a,
              principalPaid: pence(a.principalPaid + principalSettled),
              lateFees: fees,
              repossessedAt: sim.now,
            }
          : a,
      ),
    };
    sim.emit({
      kind: 'finance.repossessed',
      acquisitionId: r.id,
      vehicleId: v.id,
      proceeds,
      principalSettled,
      feeAllocations,
      surplus,
    });
    sim.updateVehicle(v.id, { status: 'sold' });
  }
}
