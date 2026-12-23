import { realizableVehicleValue } from '../economy/index.js';
import { pence, roundPence } from '../util/money.js';
import { MINUTES_PER_DAY, simMinute } from '../util/time.js';
import { openingEnergy } from './energy.js';
import { branchOccupancy } from './logistics.js';
import type { Sim } from './sim.js';
import type { Acquisition, CapitalOffer, Vehicle } from './types.js';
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
    (r) => r.vehicleId === vehicleId && r.principalPaid < r.principal,
  );
}
