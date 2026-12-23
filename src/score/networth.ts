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
import { type Pence, addPence, pence, scalePence, subPence } from '../util/money.js';

export interface NetWorthBreakdown {
  readonly cash: Pence;
  readonly fleetValue: Pence;
  readonly receivables: Pence;
  readonly depositsHeld: Pence;
  readonly outstandingClaims: Pence;
  readonly unpaidFines: Pence;
  readonly accruedLiabilities: Pence;
  readonly deferredHire: Pence;
  readonly refundsPayable: Pence;
  readonly netWorth: Pence;
  /** Signed economic value. Bankruptcy is reported separately. */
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
  const deferredHire = world.bookings.reduce<Pence>(
    (sum, b) => addPence(sum, b.deferredHire),
    pence(0),
  );
  const refundsPayable = world.bookings.reduce<Pence>(
    (sum, b) => addPence(sum, subPence(b.refundDue, b.refunded)),
    pence(0),
  );
  const liabilities = addPence(
    o.depositsHeld,
    o.outstandingClaims,
    o.unpaidFines,
    accrued,
    deferredHire,
    refundsPayable,
  );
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
    deferredHire,
    refundsPayable,
    score: netWorth,
  };
}
