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
  readonly branchCount: number;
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
  readonly noticeProfile?: 'none' | 'scripted';
  readonly automationProfile?: 'none' | 'scheduled';
  readonly weeklyManualActionBudget?: number;
  readonly marketProfile?: 'legacy' | 'bounded';
  readonly energyProfile?: 'none' | 'mixed';
  readonly taxProfile?: 'none' | 'output-vat' | 'vendor-input-vat';
  readonly amendmentProfile?: 'hourly';
  readonly tariffProfile?: 'hourly';
  readonly holdProfile?: 'quote-hold';
  readonly financeProfile?: 'installments';
  readonly paymentProfile: 'instant' | 'scripted';
  readonly refundDeliveryProfile?: 'delayed' | 'scripted';
  readonly safetyProfile: 'basic' | 'scripted';
  readonly workforceProfile: 'basic' | 'scheduled';
  readonly analyticsProfile: 'basic' | 'scripted';
  readonly communicationProfile: 'basic' | 'structured';
  readonly channelProfile: 'basic' | 'multi';
  readonly marketingProfile: 'basic' | 'scripted';
  readonly judgmentProfile: 'basic' | 'scripted';
}

export const SPRINT: BenchConfig = {
  name: 'sprint',
  horizonDays: 30,
  fleetSize: 8,
  branchCount: 1,
  openingCash: pence(1_500_000),
  staffCount: 2,
  renterPoolSize: 240,
  candidatePoolSize: 24,
  vendorCount: 6,
  bankruptcyGraceDays: 10,
  turnaroundBufferMinutes: 90,
  matchedPairFraction: 0.25,
  mode: 'D',
  paymentProfile: 'instant',
  safetyProfile: 'basic',
  workforceProfile: 'basic',
  analyticsProfile: 'basic',
  communicationProfile: 'basic',
  channelProfile: 'basic',
  marketingProfile: 'basic',
  judgmentProfile: 'basic',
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

export function configForDays(days: number): BenchConfig {
  if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw Error('invalid horizon');
  return { ...(days > 60 ? SEASON : SPRINT), horizonDays: days };
}
export function validateConfig(config: BenchConfig): void {
  if (config.noticeProfile !== undefined && !['none', 'scripted'].includes(config.noticeProfile))
    throw Error('unknown road notice profile');
  if (
    config.automationProfile !== undefined &&
    !['none', 'scheduled'].includes(config.automationProfile)
  )
    throw Error('unknown automation profile');
  if (
    config.weeklyManualActionBudget !== undefined &&
    (!Number.isSafeInteger(config.weeklyManualActionBudget) ||
      config.weeklyManualActionBudget < 1 ||
      config.weeklyManualActionBudget > 20000)
  )
    throw Error('invalid weekly manual action budget');
  if (config.marketProfile !== undefined && !['legacy', 'bounded'].includes(config.marketProfile))
    throw Error('unknown market profile');
  if (config.energyProfile !== undefined && !['none', 'mixed'].includes(config.energyProfile))
    throw Error('unknown energy profile');
  if (
    config.taxProfile !== undefined &&
    !['none', 'output-vat', 'vendor-input-vat'].includes(config.taxProfile)
  )
    throw Error('unknown tax profile');
  if (config.financeProfile !== undefined && config.financeProfile !== 'installments')
    throw Error('unknown finance profile');
  if (config.holdProfile !== undefined && config.holdProfile !== 'quote-hold')
    throw Error('unknown hold profile');
  if (config.tariffProfile !== undefined && config.tariffProfile !== 'hourly')
    throw Error('unknown tariff profile');
  if (config.amendmentProfile !== undefined && config.amendmentProfile !== 'hourly')
    throw Error('unknown amendment profile');
  if (config.mode !== 'D' || !config.name || config.name.length > 64)
    throw Error('unsupported configuration');
  if (!['basic', 'scripted'].includes(config.judgmentProfile))
    throw Error('unknown judgment profile');
  if (!['basic', 'scripted'].includes(config.marketingProfile))
    throw Error('unknown marketing profile');
  if (!['basic', 'multi'].includes(config.channelProfile)) throw Error('unknown channel profile');
  if (!['basic', 'structured'].includes(config.communicationProfile))
    throw Error('unknown communication profile');
  if (!['basic', 'scripted'].includes(config.analyticsProfile))
    throw Error('unknown analytics profile');
  if (!['basic', 'scheduled'].includes(config.workforceProfile))
    throw Error('unknown workforce profile');
  if (!['basic', 'scripted'].includes(config.safetyProfile)) throw Error('unknown safety profile');
  if (
    config.refundDeliveryProfile !== undefined &&
    !['delayed', 'scripted'].includes(config.refundDeliveryProfile)
  )
    throw Error('unknown refund delivery profile');
  if (!['instant', 'scripted'].includes(config.paymentProfile))
    throw Error('unknown payment profile');
  for (const [value, minimum, maximum] of [
    [config.horizonDays, 1, 365],
    [config.fleetSize, 1, 100],
    [config.branchCount, 1, 5],
    [config.openingCash, 0, 10000000000],
    [config.staffCount, 0, 500],
    [config.renterPoolSize, 1, 10000],
    [config.candidatePoolSize, 0, 5000],
    [config.vendorCount, 1, 100],
    [config.bankruptcyGraceDays, 0, 365],
    [config.turnaroundBufferMinutes, 0, 1440],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum)
      throw Error('invalid simulation configuration');
  }
  if (
    !Number.isFinite(config.matchedPairFraction) ||
    config.matchedPairFraction < 0 ||
    config.matchedPairFraction > 1
  )
    throw Error('invalid matched pair fraction');
}
