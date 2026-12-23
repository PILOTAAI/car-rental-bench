import { MINUTES_PER_DAY, simMinute } from '../util/time.js';
import type { Acquisition, World } from './types.js';

/** Public synthetic collateral policy, never applied to the legacy balloon loan. */
export function repossessionDeadline(r: Acquisition) {
  return r.installments && r.principalDueAt !== null
    ? simMinute(r.principalDueAt + 3 * MINUTES_PER_DAY + 1)
    : null;
}
export function collateralDue(world: World, vehicleId: string): boolean {
  return world.acquisitions.some((r) => {
    const deadline = repossessionDeadline(r);
    return (
      r.vehicleId === vehicleId &&
      deadline !== null &&
      world.now >= deadline &&
      r.repossessedAt === undefined &&
      r.principalPaid < r.principal
    );
  });
}
