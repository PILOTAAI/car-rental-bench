import { createHash } from 'node:crypto';
import { isDigest } from '../release/corpus.js';
import { metricCatalog } from '../score/metrics.js';
import { canonicalise } from '../sim/events.js';
import { streamRng } from '../util/rng.js';
import { type EvaluationCell, PROTOCOL, type RunBundle, replayBundle } from './bundle.js';

interface Observation {
  readonly operatorRef: string;
  readonly metricId: string;
  readonly metricVersion: number;
  readonly unit: string;
  readonly value: number;
  readonly exposure: number;
  readonly sourceDigest: string;
}
export interface CalibrationDataset {
  readonly schemaVersion: 1;
  readonly profileId: string;
  readonly sourceType: 'operator_records' | 'synthetic_control';
  readonly sourceDigest: string;
  readonly windowDays: number;
  readonly rows: readonly Observation[];
}
interface MetricTolerance {
  readonly metricId: string;
  readonly metricVersion: number;
  readonly unit: string;
  readonly minimumExposure: number;
  readonly meanTolerance: number;
  readonly quantileTolerance: number;
}
export interface CalibrationDefinition {
  readonly configuration: Omit<EvaluationCell, 'seed' | 'attempt'>;
  readonly cells: readonly Pick<EvaluationCell, 'seed' | 'attempt'>[];
  readonly minimumClusters: number;
  readonly metrics: readonly MetricTolerance[];
}
const digest = (value: unknown) => createHash('sha256').update(canonicalise(value)).digest('hex');
const identifier = (value: unknown) =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const nonnegative = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const coordinate = (seed: number, attempt: number) => canonicalise([seed, attempt]);
export function createCalibrationPlan(
  definition: CalibrationDefinition,
  observed: CalibrationDataset,
) {
  const { configuration, cells, minimumClusters, metrics } = definition;
  if (
    !configuration ||
    configuration.protocol !== PROTOCOL ||
    !/^[a-f0-9]{16}$/.test(configuration.configHash) ||
    !identifier(configuration.entrantId) ||
    !isDigest(configuration.entrantDigest) ||
    !['scripted', 'external'].includes(configuration.entrantKind) ||
    !['none', 'approval-gate'].includes(configuration.gates) ||
    !Number.isSafeInteger(configuration.maxActions) ||
    configuration.maxActions < 1 ||
    configuration.maxActions > 20000 ||
    !Array.isArray(cells) ||
    !cells.length ||
    cells.length > 10000 ||
    !cells.every(
      (c) =>
        Number.isSafeInteger(c.seed) &&
        c.seed >= 0 &&
        Number.isSafeInteger(c.attempt) &&
        c.attempt >= 1,
    ) ||
    new Set(cells.map((c) => coordinate(c.seed, c.attempt))).size !== cells.length ||
    !Array.isArray(metrics) ||
    !metrics.length ||
    new Set(metrics.map((m) => m.metricId)).size !== metrics.length ||
    !Number.isSafeInteger(minimumClusters) ||
    minimumClusters < 2
  )
    throw Error('invalid calibration definition');
  if (
    !observed ||
    observed.schemaVersion !== 1 ||
    !identifier(observed.profileId) ||
    !['operator_records', 'synthetic_control'].includes(observed.sourceType) ||
    !isDigest(observed.sourceDigest) ||
    !Number.isSafeInteger(observed.windowDays) ||
    observed.windowDays < 1 ||
    observed.windowDays > 365 ||
    !Array.isArray(observed.rows) ||
    !observed.rows.length
  )
    throw Error('invalid observed calibration dataset');
  const operatorRefs = [...new Set(observed.rows.map((r) => r.operatorRef))].sort();
  if (
    !operatorRefs.every(identifier) ||
    operatorRefs.length < minimumClusters ||
    new Set(cells.map((c) => c.seed)).size < minimumClusters
  )
    throw Error('insufficient independent calibration clusters');
  if (observed.rows.length !== operatorRefs.length * metrics.length)
    throw Error('incomplete observed metric population');
  const seen = new Set<string>();
  for (const spec of metrics) {
    if (
      !metricCatalog.some((m) => m.id === spec.metricId && m.version === spec.metricVersion) ||
      typeof spec.unit !== 'string' ||
      !spec.unit ||
      !nonnegative(spec.minimumExposure) ||
      spec.minimumExposure <= 0 ||
      !nonnegative(spec.meanTolerance) ||
      !nonnegative(spec.quantileTolerance)
    )
      throw Error('invalid registered metric tolerance');
  }
  for (const row of observed.rows) {
    const spec = metrics.find((m) => m.metricId === row.metricId);
    const key = canonicalise([row.operatorRef, row.metricId]);
    if (
      !spec ||
      seen.has(key) ||
      row.metricVersion !== spec.metricVersion ||
      row.unit !== spec.unit ||
      !Number.isFinite(row.value) ||
      !nonnegative(row.exposure) ||
      row.exposure < spec.minimumExposure ||
      !isDigest(row.sourceDigest)
    )
      throw Error('invalid observed calibration metric or exposure');
    seen.add(key);
  }
  const payload = {
    schemaVersion: 1 as const,
    definition: structuredClone(definition),
    observedDigest: digest(observed),
    profileId: observed.profileId,
    sourceType: observed.sourceType,
    operatorRefs,
    officialQualified: false as const,
  };
  return { ...payload, digest: digest(payload) };
}
export type CalibrationPlan = ReturnType<typeof createCalibrationPlan>;
function mean(values: readonly number[]) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
function quantile(values: readonly number[], fraction: number) {
  const sorted = [...values].sort((a, b) => a - b);
  const value = sorted[Math.ceil(sorted.length * fraction) - 1];
  if (value === undefined) throw Error('empty calibration quantile');
  return value;
}
function comparison(
  simulated: readonly number[],
  observed: readonly number[],
  spec: MetricTolerance,
) {
  const rng = streamRng(20261223, 'counterparty');
  const sampled: number[] = [];
  for (let i = 0; i < 1000; i++) {
    const a = simulated.map(() => rng.pick(simulated));
    const b = observed.map(() => rng.pick(observed));
    sampled.push(mean(a) - mean(b));
  }
  const interval = [quantile(sampled, 0.025), quantile(sampled, 0.975)] as const;
  const simulatedQuantiles = [0.1, 0.5, 0.9].map((q) => quantile(simulated, q));
  const observedQuantiles = [0.1, 0.5, 0.9].map((q) => quantile(observed, q));
  const quantileDifferences = simulatedQuantiles.map((q, i) => q - (observedQuantiles[i] ?? 0));
  const meanDifference = mean(simulated) - mean(observed);
  if (![meanDifference, ...interval, ...quantileDifferences].every(Number.isFinite))
    throw Error('calibration calculation overflow');
  return {
    metricId: spec.metricId,
    metricVersion: spec.metricVersion,
    unit: spec.unit,
    simulatedClusters: simulated.length,
    operatorClusters: observed.length,
    simulatedMean: mean(simulated),
    observedMean: mean(observed),
    meanDifference,
    meanDifferenceConfidence95: interval,
    simulatedQuantiles,
    observedQuantiles,
    quantileDifferences,
    registeredMeanTolerance: spec.meanTolerance,
    registeredQuantileTolerance: spec.quantileTolerance,
    withinTolerance:
      interval[0] >= -spec.meanTolerance &&
      interval[1] <= spec.meanTolerance &&
      quantileDifferences.every((d) => Math.abs(d) <= spec.quantileTolerance),
  };
}
/** Compare frozen operator-cluster summaries with independently replayed seed-cluster metrics. */
export async function verifyCalibration(
  plan: CalibrationPlan,
  observed: CalibrationDataset,
  bundles: readonly RunBundle[],
) {
  try {
    if (
      canonicalise(plan) !== canonicalise(createCalibrationPlan(plan.definition, observed)) ||
      !Array.isArray(bundles) ||
      bundles.length !== plan.definition.cells.length
    )
      throw Error('invalid or incomplete calibration population');
    const expected = new Set(plan.definition.cells.map((c) => coordinate(c.seed, c.attempt)));
    const metrics = new Map(
      plan.definition.metrics.map((spec) => [spec.metricId, new Map<number, number[]>()]),
    );
    let bankrupt = 0;
    let stopped = 0;
    const ordered: RunBundle[] = [...bundles];
    ordered.sort((a, b) => a.cell.seed - b.cell.seed || a.cell.attempt - b.cell.attempt);
    for (const bundle of ordered) {
      const { seed, attempt, ...configuration } = bundle.cell;
      const id = coordinate(seed, attempt);
      if (
        !expected.delete(id) ||
        canonicalise(configuration) !== canonicalise(plan.definition.configuration) ||
        bundle.config.horizonDays !== observed.windowDays ||
        !(await replayBundle(bundle)).verified
      )
        throw Error('invalid calibration run or coordinate');
      bankrupt += Number(bundle.finalWorld.bankrupt);
      stopped += Number(bundle.report.stoppedReason !== 'horizon');
      for (const spec of plan.definition.metrics) {
        const record = bundle.report.metrics.find((m) => m.metricId === spec.metricId);
        const seeds = metrics.get(spec.metricId);
        if (
          !record ||
          !seeds ||
          record.status !== 'measured' ||
          record.metricVersion !== spec.metricVersion ||
          record.unit !== spec.unit ||
          record.value === null ||
          !Number.isFinite(record.value) ||
          !nonnegative(record.exposure) ||
          record.exposure < spec.minimumExposure
        )
          throw Error('unmeasured or insufficient simulated calibration exposure');
        const values = seeds.get(seed) ?? [];
        values.push(record.value);
        seeds.set(seed, values);
      }
    }
    if (expected.size) throw Error('missing simulated calibration cells');
    const results = plan.definition.metrics.map((spec) => {
      const seeds = metrics.get(spec.metricId);
      if (!seeds) throw Error('missing calibration metric');
      return comparison(
        [...seeds.entries()].sort(([a], [b]) => a - b).map(([, samples]) => mean(samples)),
        observed.rows
          .filter((r) => r.metricId === spec.metricId)
          .sort((a, b) => a.operatorRef.localeCompare(b.operatorRef))
          .map((r) => r.value),
        spec,
      );
    });
    return {
      verified: true,
      officialQualified: false,
      sourceType: observed.sourceType,
      profileId: observed.profileId,
      planDigest: plan.digest,
      observedDigest: plan.observedDigest,
      simulationPopulationDigest: digest(bundles.map((b) => b.digest).sort()),
      episodes: bundles.length,
      bankrupt,
      stopped,
      withinTolerance: results.every((r) => r.withinTolerance),
      metrics: results,
    };
  } catch (error) {
    return {
      verified: false,
      officialQualified: false,
      withinTolerance: false,
      reason: error instanceof Error ? error.message : 'invalid calibration evidence',
    };
  }
}
