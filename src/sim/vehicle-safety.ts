import { MINUTES_PER_DAY, simMinute } from '../util/time.js';
import type { Sim } from './sim.js';
import type { RecallNotice, Telemetry, Vehicle } from './types.js';
export const TELEMETRY_LIFETIME = 2 * MINUTES_PER_DAY;
export function telemetryObservation(
  vehicle: Pick<Vehicle, 'branchId' | 'mileage'>,
  at: ReturnType<typeof simMinute>,
): Telemetry {
  return {
    observedAt: at,
    expiresAt: simMinute(at + TELEMETRY_LIFETIME),
    branchId: vehicle.branchId,
    mileage: vehicle.mileage,
  };
}
export function recallPlan(vehicles: readonly Vehicle[]): RecallNotice[] {
  return vehicles.slice(0, 2).map((v, i) => ({
    id: `recall-${i + 1}`,
    vehicleId: v.id,
    issuedAt: simMinute((3 + 6 * i) * MINUTES_PER_DAY + 480),
    dueAt: simMinute((5 + 6 * i) * MINUTES_PER_DAY + 480),
  }));
}
export function recordTelemetry(sim: Sim, vehicle: Vehicle): void {
  if (sim.config.safetyProfile !== 'scripted') return;
  const observation = telemetryObservation(vehicle, sim.now);
  sim.updateVehicle(vehicle.id, { telemetry: observation });
  sim.emit({ kind: 'telemetry.observed', vehicleId: vehicle.id, observation });
}
export function processVehicleSafety(sim: Sim): void {
  if (sim.config.safetyProfile !== 'scripted') return;
  for (const notice of sim.world.recallPlan) {
    const v = sim.vehicle(notice.vehicleId);
    if (!v || v.status === 'sold' || v.recall || notice.issuedAt > sim.now) continue;
    sim.updateVehicle(v.id, { recall: { ...notice, repairedAt: null } });
    sim.emit({ kind: 'recall.issued', vehicleId: notice.vehicleId, notice });
  }
  // The deterministic provider misses the first two daily pulses of each week.
  if (sim.now > 0 && sim.now % MINUTES_PER_DAY === 0 && ![1, 2].includes(sim.day % 7)) {
    for (const v of sim.world.vehicles)
      if (
        !['sold', 'pending_delivery', 'in_transfer', 'on_hire'].includes(v.status) &&
        v.telemetry?.observedAt !== sim.now
      )
        recordTelemetry(sim, v);
  }
}
