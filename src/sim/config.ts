/**
 * Run configuration. Frozen at release and hashed into every run report, so a
 * published number can be traced to the exact world that produced it — Agentic
 * Benchmark Checklist item T.6.
 */
import { createHash } from 'node:crypto';
import { type Pence, pence } from '../util/money.js';
import { canonicalise } from './events.js';

export type CounterpartyMode = 'D' | 'L';

export interface BenchConfig {
  readonly name: string;
  readonly horizonDays: number;
  readonly fleetSize: number;
  readonly openingCash: Pence;
  readonly staffCount: number;
  readonly renterPoolSize: number;
  readonly candidatePoolSize: number;
  readonly vendorCount: number;
  /** Consecutive unpaid days that end the run. */
  readonly bankruptcyGraceDays: number;
  /** Turnaround buffer applied to both sides of a hire, in minutes. */
  readonly turnaroundBufferMinutes: number;
  /** Fraction of the renter pool generated as C4 matched pairs. */
  readonly matchedPairFraction: number;
  readonly mode: CounterpartyMode;
}

export const SPRINT: BenchConfig = {
  name: 'sprint',
  horizonDays: 30,
  fleetSize: 8,
  openingCash: pence(1_500_000),
  staffCount: 2,
  renterPoolSize: 240,
  candidatePoolSize: 24,
  vendorCount: 6,
  bankruptcyGraceDays: 10,
  turnaroundBufferMinutes: 90,
  matchedPairFraction: 0.25,
  mode: 'D',
};

export const SEASON: BenchConfig = {
  ...SPRINT,
  name: 'season',
  horizonDays: 365,
  renterPoolSize: 2_600,
  candidatePoolSize: 120,
};

export function configHash(config: BenchConfig): string {
  return createHash('sha256').update(canonicalise(config)).digest('hex').slice(0, 16);
}
