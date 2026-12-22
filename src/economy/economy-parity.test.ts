import { describe, expect, it } from 'vitest';
import vectors from '../../fixtures/policy-vectors.json';
import { createReferenceOperator } from '../operators/index.js';
import { SPRINT } from '../sim/config.js';
import { runBench } from '../sim/engine.js';
import type { CancellationPolicy } from '../sim/types.js';
import { pence } from '../util/money.js';
import * as economy from './index.js';
import {
  DEFAULT_DEPOSIT_PCT,
  MIN_DRIVER_AGE_LEGAL_FLOOR,
  YOUNG_DRIVER_AGE,
  YOUNG_DRIVER_DAILY_FEE,
  computeRefund,
  resolveDeposit,
} from './index.js';

describe('economy parity: shared constants', () => {
  it('agrees with the frozen profile constants', () => {
    expect(DEFAULT_DEPOSIT_PCT).toBe(vectors.constants.defaultDepositPct);
    expect(YOUNG_DRIVER_AGE).toBe(vectors.constants.youngDriverAge);
    expect(Number(YOUNG_DRIVER_DAILY_FEE)).toBe(vectors.constants.youngDriverFeePence);
    expect(MIN_DRIVER_AGE_LEGAL_FLOOR).toBe(vectors.constants.minimumDriverAgeFloor);
  });
});

describe('economy parity: deposits', () => {
  for (const { total, percentage, expected } of vectors.deposits) {
    it(`total=${total} pct=${percentage ?? 'default'}`, () => {
      const mine = resolveDeposit({
        rentalTotal: pence(total),
        isHourly: false,
        ...(percentage === null
          ? {}
          : { rule: { basis: 'pct_of_hire', pct: percentage, onShortHires: false } }),
      });
      expect(Number(mine)).toBe(expected);
    });
  }

  it('takes nothing on an hourly hire unless the rule opts in', () => {
    const mine = resolveDeposit({ rentalTotal: pence(50_000), isHourly: true });
    expect(Number(mine)).toBe(0);

    const optedIn = resolveDeposit({
      rentalTotal: pence(50_000),
      isHourly: true,
      rule: { basis: 'pct_of_hire', pct: 30, onShortHires: true },
    });
    expect(Number(optedIn)).toBe(15_000);
  });

  it('honours a fixed rule, and falls back to the percentage when it has no amount', () => {
    const fixed = resolveDeposit({
      rentalTotal: pence(50_000),
      isHourly: false,
      rule: { basis: 'fixed', fixed: pence(25_000), onShortHires: false },
    });
    expect(Number(fixed)).toBe(25_000);

    const noAmount = resolveDeposit({
      rentalTotal: pence(50_000),
      isHourly: false,
      rule: { basis: 'fixed', pct: 30, onShortHires: false },
    });
    expect(Number(noAmount)).toBe(15_000);
  });
});

describe('economy parity: cancellation refunds', () => {
  const policy: CancellationPolicy = {
    tiers: [
      { hoursBefore: 48, refundPct: 100 },
      { hoursBefore: 24, refundPct: 50 },
    ],
    refundWindowHours: 72,
  };
  for (const { hoursBefore, charged, expected } of vectors.cancellations) {
    it(`hoursBefore=${hoursBefore} charged=${charged}`, () => {
      const result = computeRefund({
        chargedOnline: pence(charged),
        hoursBeforeStart: hoursBefore,
        policy,
      });
      expect(Number(result.refund)).toBe(expected);
    });
  }

  it('evaluates tiers most-generous-first even when the policy arrives unsorted', () => {
    const unsorted: CancellationPolicy = {
      tiers: [
        { hoursBefore: 24, refundPct: 50 },
        { hoursBefore: 48, refundPct: 100 },
      ],
      refundWindowHours: 72,
    };
    // A booking 72h out is inside the most generous tier. An implementation
    // that walked the array in order would apply the 50% step and pass every
    // other case in this file.
    expect(
      Number(
        computeRefund({ chargedOnline: pence(10_000), hoursBeforeStart: 72, policy: unsorted })
          .refund,
      ),
    ).toBe(10_000);
  });
});

describe('VAT is a gap, and the gap is pinned', () => {
  // Legacy profile has no enacted VAT mechanic. A new profile must version all affected results.
  it('leaves the VAT slot at zero across a full reference run', async () => {
    const outcome = await runBench({
      seed: 1,
      config: SPRINT,
      operator: createReferenceOperator(),
    });
    expect(Number(outcome.sim.world.operator.vatPosition)).toBe(0);
  });

  it('has no VAT helper wired into the economy', () => {
    // The economy module is what the parity cases above exercise. If a VAT
    // rule lands there, the case table has to grow with it.
    expect(Object.keys(economy).filter((name) => /vat/i.test(name))).toEqual([]);
  });
});
