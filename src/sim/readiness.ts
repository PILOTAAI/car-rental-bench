import type { SimMinute } from '../util/time.js';
import type { HirePickupMissedEvent } from './events.js';
import type { UseClass, Vehicle } from './types.js';

export function vehicleReadinessFailure(
  vehicle: Vehicle | undefined,
  now: SimMinute,
  useClass: UseClass = 'self_drive_hire',
): HirePickupMissedEvent['reason'] | null {
  if (vehicle?.status === 'cleaning' || vehicle?.needsCleaning) return 'not_clean';
  if (!vehicle || vehicle.status !== 'available') return 'unavailable';
  if (vehicle.recall && vehicle.recall.repairedAt === null) return 'open_recall';
  if (
    vehicle.telemetry &&
    (vehicle.telemetry.observedAt > now ||
      vehicle.telemetry.expiresAt <= now ||
      vehicle.telemetry.branchId !== vehicle.branchId)
  )
    return 'telemetry_stale';
  if (vehicle.motExpiry <= now || vehicle.serviceDueAt <= now || vehicle.condition <= 0)
    return 'not_roadworthy';
  if (
    vehicle.insuranceCover.validFrom > now ||
    vehicle.insuranceCover.validUntil <= now ||
    vehicle.insuranceCover.useClass !== useClass
  )
    return 'insurance';
  if (vehicle.energy && (vehicle.energy.pending !== null || vehicle.energy.level < 80))
    return 'energy_low';
  return null;
}
