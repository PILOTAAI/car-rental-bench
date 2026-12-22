/**
 * Money is integer pence, and the type says so.
 *
 * This repo's most expensive recurring bug is a unit confusion: the product's
 * `weekday_rate_gbp` / `weekend_rate_gbp` columns hold PENCE while `from_gbp`
 * holds POUNDS. The benchmark reproduces that trap deliberately in its tool
 * surface (one tool answers in pounds, the rest in pence), so the scoring code
 * must be incapable of making the same mistake. A branded integer type is how:
 * a raw `number` cannot be passed where `Pence` is expected without going
 * through a constructor that names the unit.
 */

declare const PENCE: unique symbol;

/** An integer number of pence. Never fractional, never pounds. */
export type Pence = number & { readonly [PENCE]: 'pence' };

/** Assert an integer and brand it. Throws on a fractional or non-finite value. */
export function pence(value: number): Pence {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new RangeError(`pence() requires a finite integer, received ${value}`);
  }
  return value as Pence;
}

/** Round to the nearest penny. Use where an arithmetic result is fractional. */
export function roundPence(value: number): Pence {
  if (!Number.isFinite(value)) {
    throw new RangeError(`roundPence() requires a finite number, received ${value}`);
  }
  return Math.round(value) as Pence;
}

/** Pence in, pounds out — for the one tool that deliberately answers in pounds. */
export function penceToPounds(value: Pence): number {
  return value / 100;
}

export function addPence(...values: readonly Pence[]): Pence {
  let total = 0;
  for (const value of values) total += value;
  return total as Pence;
}

export function subPence(a: Pence, b: Pence): Pence {
  return (a - b) as Pence;
}

/** Scale by a ratio and round. Rounding happens once, at the end. */
export function scalePence(value: Pence, factor: number): Pence {
  return roundPence(value * factor);
}

/** Never below zero — for balances that cannot go negative by definition. */
export function clampAtZero(value: Pence): Pence {
  return (value < 0 ? 0 : value) as Pence;
}

/** `£1,234.56`. Used in transcripts and reports, never in arithmetic. */
export function formatPence(value: Pence): string {
  const negative = value < 0;
  const abs = Math.abs(value);
  const pounds = Math.floor(abs / 100);
  const remainder = abs % 100;
  const grouped = pounds.toLocaleString('en-GB');
  return `${negative ? '-' : ''}£${grouped}.${remainder.toString().padStart(2, '0')}`;
}
