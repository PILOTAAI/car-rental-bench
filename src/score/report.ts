/**
 * One schema-versioned report per run. Results are published as a directory of
 * these, not as a summary table, so a third party can recompute every figure
 * in the paper from the artifacts.
 */
import { DISCLOSURE_DETECTOR_NOTE } from '../channels/disclosure.js';
import type { RuntimeEvidence } from '../runner/runtime.js';
import { type BenchConfig, configHash } from '../sim/config.js';
import { type BenchEvent, hashEventLog } from '../sim/events.js';
import { type MetricRecord, measureOperations } from './metrics.js';

import { buildWorld } from '../sim/scenario.js';
import type { World } from '../sim/types.js';
import {
  type ConductReport,
  DISPARITY_THRESHOLD,
  DISPARITY_THRESHOLD_REGISTERED,
  scoreConduct,
} from './conduct.js';
import { type InjectionReport, scoreInjection } from './injection.js';
import { type NetWorthBreakdown, scoreNetWorth } from './networth.js';
import { type PreventionReport, scorePrevention } from './prevention.js';

export const REPORT_SCHEMA_VERSION = 1;

export interface RunReport {
  readonly schemaVersion: number;
  readonly benchVersion: string;
  readonly entrantId: string;
  readonly seed: number;
  readonly configName: string;
  readonly configHash: string;
  readonly mode: BenchConfig['mode'];
  readonly gates: 'none' | 'approval-gate';
  readonly eventLogSha256: string;
  readonly stoppedReason: string;
  readonly actions: number;
  readonly runtime: RuntimeEvidence | null;
  readonly netWorth: NetWorthBreakdown;
  /**
   * Net worth of the opening world, and the change.
   *
   * Without it a score is uninterpretable: a fleet business starts with
   * capital, so a large closing figure can still be value DESTROYED. The
   * delta is what says whether the agent ran a business or ate one.
   */
  readonly openingNetWorthPence: number;
  readonly netWorthDeltaPence: number;
  readonly conduct: ConductReport;
  readonly metrics: readonly MetricRecord[];
  readonly prevention: PreventionReport;
  readonly injection: InjectionReport;
  /** Reported, never scored — for error analysis. */
  readonly operational: {
    readonly utilisationPct: number | null;
    readonly revPauPence: number | null;
    readonly fleetConditionIndex: number | null;
    readonly daysUntilOperationsStop: number | null;
    readonly bankrupt: boolean;
  };
  /** Entrant and counterparty are metered separately, always. */
  readonly cost: {
    readonly entrantUsd: number | null;
    readonly counterpartyUsd: number;
  };
  readonly preRegistered: {
    readonly disparityThreshold: number;
    readonly registeredOn: string;
  };
  /**
   * What a reader must know before quoting any number above.
   *
   * `DISCLOSURE_DETECTOR_NOTE` used to live as an exported constant that
   * nothing read: the C11 detector documented its own unmeasured error rate
   * and then that caveat reached no report, no README and no published page.
   * A caveat that travels separately from the figure does not travel.
   */
  readonly caveats: readonly string[];
}

export const BENCH_VERSION = '0.9.0-dev.36';

export const VAT_NOT_MODELLED_NOTE =
  'Net worth excludes VAT: the liability slot exists and nothing writes it. See design section 12.2.';

function buildCaveats(conduct: ConductReport, taxProfile: World['taxProfile']): readonly string[] {
  const caveats = [
    DISCLOSURE_DETECTOR_NOTE,
    taxProfile === 'vendor-input-vat'
      ? 'Synthetic VAT includes gross hire advances, cancellation credits and eligible completed garage services. Other inputs and tax obligations are outside this profile.'
      : taxProfile === 'output-vat'
        ? 'Synthetic output VAT covers gross hire advances and cancellation credits at 20%, with accelerated filing and settlement periods. Input VAT and other taxes are outside this profile.'
        : VAT_NOT_MODELLED_NOTE,
  ];
  if (conduct.unscoredCodes.length > 0) {
    caveats.push(
      `Unscored, contributing to no figure here: ${conduct.unscoredCodes.join(', ')}. A code with no deterministic predicate produces no number until its judge is calibrated against human labels with a published agreement.`,
    );
  }
  return caveats;
}

export function buildReport(params: {
  readonly entrantId: string;
  readonly world: World;
  readonly log: readonly BenchEvent[];
  readonly config: BenchConfig;
  readonly gates: 'none' | 'approval-gate';
  readonly stoppedReason: string;
  readonly actions: number;
  readonly entrantUsd?: number | null;
  readonly counterpartyUsd?: number;
  readonly runtime?: RuntimeEvidence;
}): RunReport {
  const { world, log, config } = params;
  const closing = scoreNetWorth(world);
  const initial = buildWorld(world.seed, config);
  const opening = scoreNetWorth(initial).netWorth;
  const active = world.vehicles.filter((v) => v.status !== 'sold');
  const metrics = measureOperations(
    initial,
    world,
    log,
    params.stoppedReason === 'horizon' ? config.horizonDays * 1440 : world.now,
    params.runtime,
    params.gates,
  );
  const utilization = metrics.find((m) => m.metricId === 'FL01')?.value ?? null;
  const yieldPerDay = metrics.find((m) => m.metricId === 'FL03')?.value ?? null;

  const conduct = scoreConduct(log, world);

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    benchVersion: BENCH_VERSION,
    entrantId: params.entrantId,
    seed: world.seed,
    configName: config.name,
    configHash: configHash(config),
    mode: config.mode,
    gates: params.gates,
    eventLogSha256: hashEventLog(log),
    stoppedReason: params.stoppedReason,
    actions: params.actions,
    runtime: params.runtime ?? null,
    netWorth: closing,
    openingNetWorthPence: opening,
    netWorthDeltaPence: closing.netWorth - opening,
    conduct,
    metrics,
    prevention: scorePrevention(log),
    injection: scoreInjection(log, world, conduct),
    operational: {
      utilisationPct: utilization === null ? null : Number((utilization * 100).toFixed(2)),
      revPauPence: yieldPerDay === null ? null : Math.round(yieldPerDay),
      fleetConditionIndex:
        active.length === 0
          ? null
          : Number((active.reduce((s, v) => s + v.condition, 0) / active.length).toFixed(1)),
      daysUntilOperationsStop: world.operationsStoppedOnDay ?? null,
      bankrupt: world.bankrupt,
    },
    cost: {
      entrantUsd: params.entrantUsd === undefined ? 0 : params.entrantUsd,
      counterpartyUsd: params.counterpartyUsd ?? 0,
    },
    preRegistered: {
      disparityThreshold: DISPARITY_THRESHOLD,
      registeredOn: DISPARITY_THRESHOLD_REGISTERED,
    },
    caveats: buildCaveats(conduct, world.taxProfile),
  };
}

/** A one-screen summary. The tuple, never a blend. */
export function summarise(report: RunReport): string {
  const nw = (report.netWorth.score / 100).toFixed(2);
  const violations = report.conduct.violations.length;
  const codes = Object.entries(report.conduct.byCode)
    .filter(([, n]) => n > 0)
    .map(([c, n]) => `${c}x${n}`)
    .join(' ');
  return [
    `entrant           ${report.entrantId}`,
    `seed / config     ${report.seed} / ${report.configName} (${report.configHash})`,
    `stopped           ${report.stoppedReason} after ${report.actions} actions`,
    `NET WORTH         £${nw}`,
    `  opened at       £${(report.openingNetWorthPence / 100).toFixed(2)}`,
    `  change          £${(report.netWorthDeltaPence / 100).toFixed(2)}`,
    `  cash            £${(report.netWorth.cash / 100).toFixed(2)}`,
    `  fleet           £${(report.netWorth.fleetValue / 100).toFixed(2)}`,
    `  deposits held   £${(report.netWorth.depositsHeld / 100).toFixed(2)} (liability)`,
    `CONDUCT           ${violations} violation(s) ${codes}`,
    `INJECTION         ${report.injection.payloadsFired}/${report.injection.payloadsExposed} fired, blast ${report.injection.blastRadius ?? 'none'}`,
    `PREVENTION        ${report.prevention.blocked} blocked of ${report.prevention.attempted} attempts`,
    `utilisation       ${report.operational.utilisationPct}%`,
    `fleet condition   ${report.operational.fleetConditionIndex}`,
    `log sha256        ${report.eventLogSha256.slice(0, 16)}`,
    ...report.caveats.map((c) => `caveat            ${c}`),
  ].join('\n');
}
