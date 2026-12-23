import { CLASS_BASE_RATE_PER_DAY } from '../economy/index.js';
import { type Pence, roundPence } from '../util/money.js';
import { streamRng } from '../util/rng.js';
import { isWeekend } from '../util/time.js';
import type { VehicleClass } from './types.js';

/** Fixed exogenous opportunity population: pricing cannot create customers or their budgets. */
export function marketPlan(
  seed: number,
  day: number,
  sourceIndex: number,
  vehicleClass: VehicleClass,
  marketIndex: number,
): readonly { id: string; ceiling: Pence; attention: number; marketRate: Pence }[] {
  const rng = streamRng(seed * 100003 + day * 997 + sourceIndex, 'demand');
  const pricing = streamRng(seed * 100003 + day * 31 + marketIndex, 'market');
  const marketRate = roundPence(
    CLASS_BASE_RATE_PER_DAY[vehicleClass] * (0.9 + pricing.next() * 0.25),
  );
  const event = streamRng(seed * 100003 + Math.floor(day / 7), 'interrupts');
  const shock = event.next();
  const factor = shock < 0.1 ? 0.6 : shock > 0.9 ? 1.5 : 1;
  const seasonal = 1 + 0.35 * Math.sin((2 * Math.PI * (day - 40)) / 365);
  const count = Math.min(12, rng.poisson(1.35 * seasonal * (isWeekend(day) ? 1.45 : 1) * factor));
  return Array.from({ length: count }, (_, ordinal) => ({
    id: `market-${day}-${sourceIndex}-${ordinal}`,
    ceiling: roundPence(marketRate * (0.65 + rng.next() * 0.95)),
    attention: rng.next(),
    marketRate,
  }));
}

/** Campaign responses are subject to a separate bounded customer willingness draw. */
export function campaignCeiling(seed: number, day: number, vehicleClass: VehicleClass): Pence {
  const rng = streamRng(seed * 100003 + day * 997 + 1300007, 'marketing');
  return roundPence(CLASS_BASE_RATE_PER_DAY[vehicleClass] * (0.85 + rng.next() * 0.75));
}
