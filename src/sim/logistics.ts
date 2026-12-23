import { pence } from '../util/money.js';
import { simMinute } from '../util/time.js';
import { collateralDue } from './finance-terms.js';
import { vehicleReadinessFailure } from './readiness.js';
import { activeHolds } from './reservation-holds.js';
import type { Sim } from './sim.js';
import type { Transfer, World } from './types.js';

/** Opening sites and their capacity are fixed scenario facts. Inbound transfers reserve a space. */
export function branchOccupancy(world: World, branchId: string): number {
  return world.vehicles.filter(
    (v) =>
      v.status !== 'sold' &&
      (v.status === 'in_transfer'
        ? world.transfers.find((t) => t.vehicleId === v.id && t.arrivedAt === null)?.toBranchId ===
          branchId
        : v.branchId === branchId),
  ).length;
}
export function transferVehicle(sim: Sim, vehicleId: string, toBranchId: string): Transfer | null {
  const v = sim.vehicle(vehicleId);
  const to = sim.world.branches.find((b) => b.id === toBranchId);
  const from = sim.world.branches.find((b) => b.id === v?.branchId);
  if (
    !v ||
    !to ||
    !from ||
    to.id === from.id ||
    v.status !== 'available' ||
    collateralDue(sim.world, vehicleId) ||
    vehicleReadinessFailure(v, sim.now) ||
    activeHolds(sim.world).some((h) => h.vehicleId === vehicleId) ||
    sim.world.bookings.some(
      (b) => b.vehicleId === vehicleId && ['confirmed', 'on_hire', 'overdue'].includes(b.status),
    ) ||
    branchOccupancy(sim.world, to.id) >= to.capacity
  )
    return null;
  const distance = Math.abs(to.ordinal - from.ordinal);
  const minutes = 90 * distance;
  const cost = pence(4500 * distance);
  if (sim.world.operator.cash - sim.world.operator.depositsHeld < cost) return null;
  const t: Transfer = {
    id: `transfer-${sim.world.transfers.length + 1}`,
    vehicleId,
    fromBranchId: from.id,
    toBranchId: to.id,
    startedAt: sim.now,
    dueAt: simMinute(sim.now + minutes),
    arrivedAt: null,
    cost,
  };
  sim.debitCash(cost);
  sim.postJournal(
    'fleet.transfer',
    [
      { accountCode: 'cash', amount: pence(-cost) },
      { accountCode: 'operating_expense', amount: cost },
    ],
    vehicleId,
  );
  sim.world = { ...sim.world, transfers: [...sim.world.transfers, t] };
  sim.updateVehicle(vehicleId, { status: 'in_transfer' });
  sim.emit({ kind: 'transfer.started', transfer: t });
  return t;
}
export function completeTransfers(sim: Sim): void {
  for (const t of sim.world.transfers) {
    if (t.arrivedAt !== null || t.dueAt > sim.now) continue;
    const v = sim.vehicle(t.vehicleId);
    if (!v || v.status !== 'in_transfer' || v.branchId !== t.fromBranchId)
      throw Error('invalid transfer state');
    const next = { ...v, status: 'available' as const, branchId: t.toBranchId };
    sim.updateVehicle(v.id, {
      branchId: next.branchId,
      status: vehicleReadinessFailure(next, sim.now) ? 'off_road' : 'available',
    });
    sim.world = {
      ...sim.world,
      transfers: sim.world.transfers.map((r) => (r.id === t.id ? { ...r, arrivedAt: sim.now } : r)),
    };
    sim.emit({
      kind: 'transfer.arrived',
      transferId: t.id,
      vehicleId: v.id,
      toBranchId: t.toBranchId,
    });
  }
}
