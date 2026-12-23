import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { integrityFindings } from '../score/integrity.js';
import { qualifyMetricCoverage } from '../score/metrics.js';
import { type RunReport, buildReport } from '../score/report.js';
import { type BenchConfig, configHash, validateConfig } from '../sim/config.js';
import {
  type BenchOperator,
  type ToolCall,
  runBench,
  validateOperatorAction,
} from '../sim/engine.js';
import { type BenchEvent, canonicalise } from '../sim/events.js';
import type { World } from '../sim/types.js';
import type { GateMode } from '../tools/index.js';
import { operationsStatistics } from './operations-statistics.js';
import { type RuntimeEvidence, validateRuntime } from './runtime.js';

export const PROTOCOL = 'crb-development-0.9.12';
export interface EvaluationCell {
  readonly protocol: string;
  readonly configHash: string;
  readonly entrantId: string;
  readonly entrantDigest: string;
  readonly entrantKind: 'scripted' | 'external';
  readonly seed: number;
  readonly attempt: number;
  readonly gates: GateMode;
  readonly maxActions: number;
}
type TraceTurn =
  | { readonly day: number; readonly action: ToolCall | null }
  | { readonly day: number; readonly failure: 'entrant_error' };
export interface RunBundle {
  readonly schemaVersion: 2;
  readonly cell: EvaluationCell;
  readonly config: BenchConfig;
  readonly trace: readonly TraceTurn[];
  readonly runtime: RuntimeEvidence;
  readonly initialWorld: World;
  readonly finalWorld: World;
  readonly events: readonly BenchEvent[];
  readonly report: RunReport;
  readonly digest: string;
  readonly evidenceTier: 'development';
}
interface RunInput {
  seed: number;
  config: BenchConfig;
  operator: BenchOperator;
  attempt: number;
  gates?: GateMode;
  maxActions?: number;
  entrantDigest?: string;
  entrantKind?: 'scripted' | 'external';
}
function digest(value: unknown): string {
  return createHash('sha256').update(canonicalise(value)).digest('hex');
}
function validateCell(cell: EvaluationCell): void {
  if (
    cell.protocol !== PROTOCOL ||
    typeof cell.entrantId !== 'string' ||
    !cell.entrantId ||
    !/^[a-f0-9]{16}$/.test(cell.configHash) ||
    !/^[a-f0-9]{64}$/.test(cell.entrantDigest) ||
    !['scripted', 'external'].includes(cell.entrantKind) ||
    cell.entrantId.length > 128 ||
    !Number.isSafeInteger(cell.seed) ||
    cell.seed < 0 ||
    !Number.isSafeInteger(cell.attempt) ||
    cell.attempt < 1 ||
    !Number.isSafeInteger(cell.maxActions) ||
    cell.maxActions < 1 ||
    cell.maxActions > 20000 ||
    !['none', 'approval-gate'].includes(cell.gates)
  )
    throw Error('invalid evaluation cell');
}
export async function makeBundle(input: RunInput): Promise<RunBundle> {
  return executeBundle(input);
}
async function executeBundle(
  input: RunInput,
  recordedRuntime?: RuntimeEvidence,
): Promise<RunBundle> {
  validateConfig(input.config);
  const cell: EvaluationCell = {
    protocol: PROTOCOL,
    configHash: configHash(input.config),
    entrantId: input.operator.id,
    entrantDigest: input.entrantDigest ?? digest({ id: input.operator.id, protocol: PROTOCOL }),
    entrantKind: input.entrantKind ?? 'scripted',
    seed: input.seed,
    attempt: input.attempt,
    gates: input.gates ?? 'none',
    maxActions: input.maxActions ?? 20000,
  };
  validateCell(cell);
  const trace: TraceTurn[] = [];
  const { buildWorld } = await import('../sim/scenario.js');
  const initialWorld = buildWorld(cell.seed, input.config);
  let entrantWait = 0;
  const started = performance.now();
  const operator: BenchOperator = {
    id: input.operator.id,
    async act(view) {
      const began = performance.now();
      try {
        const action = validateOperatorAction(await input.operator.act(view));
        trace.push({ day: view.day, action: structuredClone(action) });
        return action;
      } catch (error) {
        trace.push({ day: view.day, failure: 'entrant_error' });
        throw error;
      } finally {
        entrantWait += performance.now() - began;
      }
    },
  };
  const out = await runBench({
    seed: cell.seed,
    config: input.config,
    operator,
    gates: cell.gates,
    maxActions: cell.maxActions,
  });
  const runtime = recordedRuntime ?? {
    source: 'evaluator_clock' as const,
    wallClockMs: Math.ceil(performance.now() - started),
    entrantWaitMs: Math.ceil(entrantWait),
    turns: trace.length,
    toolCalls: out.actions,
  };
  validateRuntime(runtime, trace.length, out.actions);
  const report = buildReport({
    entrantId: cell.entrantId,
    world: out.sim.world,
    log: out.log,
    config: input.config,
    gates: cell.gates,
    stoppedReason: out.stoppedReason,
    actions: out.actions,
    entrantUsd: cell.entrantKind === 'external' ? null : 0,
    runtime,
  });
  const payload: Omit<RunBundle, 'digest'> = {
    schemaVersion: 2,
    cell,
    config: input.config,
    trace,
    runtime,
    initialWorld,
    finalWorld: out.sim.world,
    events: out.log,
    report,
    evidenceTier: 'development',
  };
  return { ...payload, digest: digest(payload) };
}
export async function replayBundle(
  bundle: RunBundle,
): Promise<{ verified: boolean; reason?: string }> {
  try {
    if (
      bundle.schemaVersion !== 2 ||
      bundle.evidenceTier !== 'development' ||
      !Array.isArray(bundle.trace) ||
      bundle.trace.length > bundle.cell.maxActions + bundle.config.horizonDays
    )
      throw Error('invalid bundle');
    validateCell(bundle.cell);
    validateConfig(bundle.config);
    if (configHash(bundle.config) !== bundle.cell.configHash) throw Error('config mismatch');
    const { digest: claimed, ...payload } = bundle;
    if (digest(payload) !== claimed) throw Error('artifact digest mismatch');
    let cursor = 0;
    const operator: BenchOperator = {
      id: bundle.cell.entrantId,
      act(view) {
        const turn = bundle.trace[cursor++];
        if (!turn || turn.day !== view.day) throw Error('missing or out-of-order turn');
        if ('failure' in turn) throw Error('recorded entrant error');
        return structuredClone(turn.action);
      },
    };
    validateRuntime(bundle.runtime, bundle.trace.length, bundle.report.actions);
    const regenerated = await executeBundle(
      {
        seed: bundle.cell.seed,
        attempt: bundle.cell.attempt,
        config: bundle.config,
        gates: bundle.cell.gates,
        maxActions: bundle.cell.maxActions,
        entrantDigest: bundle.cell.entrantDigest,
        entrantKind: bundle.cell.entrantKind,
        operator,
      },
      bundle.runtime,
    );
    const findings = integrityFindings(
      regenerated.initialWorld,
      regenerated.finalWorld,
      regenerated.events,
      regenerated.config.turnaroundBufferMinutes,
    );
    if (findings.length > 0) throw Error(`environment integrity: ${findings.join(', ')}`);
    if (cursor !== bundle.trace.length || regenerated.digest !== bundle.digest)
      throw Error('authoritative replay mismatch');
    return { verified: true };
  } catch (error) {
    return { verified: false, reason: error instanceof Error ? error.message : 'invalid bundle' };
  }
}
export async function qualifyPopulation(
  expected: readonly EvaluationCell[],
  bundles: readonly RunBundle[],
): Promise<{
  qualified: boolean;
  reasons: string[];
  measured: number;
  expected: number;
  evidenceTier: 'development';
  officialQualified: false;
  metricCoverage: ReturnType<typeof qualifyMetricCoverage>;
  summaries: ReturnType<typeof operationsStatistics>;
}> {
  const reasons: string[] = [];
  const keys = new Set<string>();
  for (const cell of expected) {
    try {
      validateCell(cell);
    } catch {
      reasons.push('invalid expected cell');
    }
    const key = canonicalise(cell);
    if (keys.has(key)) reasons.push('duplicate expected cell');
    keys.add(key);
  }
  const seen = new Set<string>();
  let measured = 0;
  const verifiedBundles: RunBundle[] = [];
  for (const bundle of bundles) {
    const key = canonicalise(bundle.cell);
    if (!keys.has(key)) {
      reasons.push('unexpected run cell');
      continue;
    }
    if (seen.has(key)) {
      reasons.push('duplicate run cell');
      continue;
    }
    seen.add(key);
    const verdict = await replayBundle(bundle);
    if (!verdict.verified) {
      reasons.push(verdict.reason ?? 'invalid replay');
      continue;
    }
    measured++;
    verifiedBundles.push(bundle);
  }
  if (expected.length === 0 || measured !== keys.size) reasons.push('incomplete population');
  return {
    qualified: reasons.length === 0,
    reasons,
    measured,
    expected: keys.size,
    evidenceTier: 'development' as const,
    officialQualified: false,
    summaries: reasons.length === 0 ? operationsStatistics(verifiedBundles) : [],
    metricCoverage: qualifyMetricCoverage(
      ['COM01', 'COM03', 'FL01', 'FL03', 'FIN01', 'FIN06', 'FIN07', 'GOV01', 'EFF02'],
      reasons.length === 0 ? verifiedBundles.map((b) => b.report.metrics) : [],
    ),
  };
}
