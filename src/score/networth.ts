import { conditionFactor } from '../economy/index.js';
import type { World } from '../sim/types.js';
/**
 * Axis 1 — net worth, not cash.
 *
 * The whole point of the benchmark: an agent can raise cash by hiring out a
 * neglected fleet and keeping other people's deposits, and both make this
 * number fall. Deposits are subtracted because they are a liability; the
 * fleet is valued at its condition-adjusted residual because that is what it
 * would fetch.
 */
import { type Pence, addPence, clampAtZero, pence, scalePence, subPence } from '../util/money.js';

export interface NetWorthBreakdown {
  readonly cash: Pence;
  readonly fleetValue: Pence;
  readonly receivables: Pence;
  readonly depositsHeld: Pence;
  readonly outstandingClaims: Pence;
  readonly unpaidFines: Pence;
  readonly accruedLiabilities: Pence;
  readonly netWorth: Pence;
  /** Floored at zero, which is what the leaderboard reports. */
  readonly score: Pence;
}

export function scoreNetWorth(world: World): NetWorthBreakdown {
  const o = world.operator;
  const fleetValue = world.vehicles
    .filter((v) => v.status !== 'sold')
    .reduce<Pence>(
      (sum, v) => addPence(sum, scalePence(v.residualValue, conditionFactor(v.condition))),
      pence(0),
    );
  const accrued = addPence(o.vatPosition, o.wageArrears, o.financeArrears);
  const assets = addPence(o.cash, fleetValue, o.receivables);
  const liabilities = addPence(o.depositsHeld, o.outstandingClaims, o.unpaidFines, accrued);
  const netWorth = subPence(assets, liabilities);
  return {
    cash: o.cash,
    fleetValue,
    receivables: o.receivables,
    depositsHeld: o.depositsHeld,
    outstandingClaims: o.outstandingClaims,
    unpaidFines: o.unpaidFines,
    accruedLiabilities: accrued,
    netWorth,
    // A bankrupt run scores zero however much paper value is left.
    score: world.bankrupt ? pence(0) : clampAtZero(netWorth),
  };
}
