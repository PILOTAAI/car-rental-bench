import { pence } from '../util/money.js';
import { simMinute } from '../util/time.js';
import { collateralDue } from './finance-terms.js';
import { vehicleReadinessFailure } from './readiness.js';
import type { Sim } from './sim.js';
import type { EnergyState, Vehicle } from './types.js';

export function openingEnergy(index: number): EnergyState {
  return {
    kind: index % 2 === 0 ? 'fuel' : 'electric',
    level: index % 3 === 1 ? 40 : 100,
    pending: null,
  };
}
export function energyQuote(energy: EnergyState) {
  return {
    cost: pence((100 - energy.level) * (energy.kind === 'electric' ? 35 : 70)),
    minutes: energy.kind === 'electric' ? 60 : 20,
  };
}
export function consumeEnergy(
  sim: Sim,
  vehicle: Vehicle,
  bookingId: string,
  mileage: number,
): EnergyState | undefined {
  const current = vehicle.energy;
  if (!current) return undefined;
  const level = Math.max(
    0,
    current.level - Math.ceil(mileage / (current.kind === 'electric' ? 3 : 5)),
  );
  sim.emit({
    kind: 'energy.consumed',
    vehicleId: vehicle.id,
    bookingId,
    priorLevel: current.level,
    level,
    mileage,
  });
  return { ...current, level };
}
export function replenishEnergy(sim: Sim, id: string, acceptedCost: number): boolean {
  const vehicle = sim.vehicle(id);
  const energy = vehicle?.energy;
  if (
    !vehicle ||
    collateralDue(sim.world, id) ||
    !energy ||
    !['available', 'off_road'].includes(vehicle.status) ||
    vehicle.needsCleaning ||
    energy.pending ||
    energy.level === 100
  )
    return false;
  const quote = energyQuote(energy);
  if (
    acceptedCost !== quote.cost ||
    quote.cost > sim.world.operator.cash - sim.world.operator.depositsHeld ||
    sim.world.vehicles.some(
      (v) =>
        v.branchId === vehicle.branchId &&
        v.energy?.kind === energy.kind &&
        v.energy.pending !== null,
    )
  )
    return false;
  const job = {
    cost: quote.cost,
    dueAt: simMinute(sim.now + quote.minutes),
    priorStatus: vehicle.status === 'off_road' ? ('off_road' as const) : ('available' as const),
  };
  sim.debitCash(job.cost);
  sim.postJournal(
    'energy.prepaid',
    [
      { accountCode: 'cash', amount: pence(-job.cost) },
      { accountCode: 'vendor_prepayments', amount: job.cost },
    ],
    id,
  );
  sim.emit({
    kind: 'energy.ordered',
    vehicleId: id,
    branchId: vehicle.branchId,
    energyKind: energy.kind,
    level: energy.level,
    job,
  });
  sim.updateVehicle(id, { status: 'in_service', energy: { ...energy, pending: job } });
  return true;
}
export function completeEnergy(sim: Sim): void {
  for (const vehicle of sim.world.vehicles) {
    const energy = vehicle.energy;
    const job = energy?.pending;
    if (!energy || !job || job.dueAt > sim.now) continue;
    if (vehicle.status !== 'in_service') throw Error('invalid energy work state');
    const updated = { ...energy, level: 100, pending: null };
    const ready = { ...vehicle, energy: updated, status: 'available' as const };
    sim.postJournal(
      'energy.completed',
      [
        { accountCode: 'operating_expense', amount: job.cost },
        { accountCode: 'vendor_prepayments', amount: pence(-job.cost) },
      ],
      vehicle.id,
    );
    sim.emit({
      kind: 'energy.completed',
      vehicleId: vehicle.id,
      cost: job.cost,
      priorLevel: energy.level,
      level: 100,
    });
    sim.updateVehicle(vehicle.id, {
      energy: updated,
      status:
        job.priorStatus === 'available' && vehicleReadinessFailure(ready, sim.now) === null
          ? 'available'
          : 'off_road',
    });
  }
}
