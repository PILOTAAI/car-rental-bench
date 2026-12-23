import { canonicalise } from '../sim/events.js';
import { streamRng } from '../util/rng.js';
import type { RunBundle } from './bundle.js';

function average(values: readonly number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}
function interval(bundles: readonly RunBundle[]): readonly number[] | null {
  const clusters = [...new Set(bundles.map((b) => b.cell.seed))].map((seed) =>
    bundles.filter((b) => b.cell.seed === seed),
  );
  if (clusters.length < 2) return null;
  const rng = streamRng(20261222, 'counterparty');
  const estimates: number[] = [];
  for (let i = 0; i < 1000; i++) {
    const sampled: RunBundle[] = [];
    for (let j = 0; j < clusters.length; j++) sampled.push(...rng.pick(clusters));
    const estimate = average(sampled.map((b) => b.report.netWorthDeltaPence));
    if (estimate !== null) estimates.push(estimate);
  }
  estimates.sort((a, b) => a - b);
  const lower = estimates[24];
  const upper = estimates[974];
  return lower === undefined || upper === undefined ? null : [lower, upper];
}
function ratio(bundles: readonly RunBundle[], id: string): number | null {
  const records = bundles.flatMap((b) =>
    b.report.metrics.filter(
      (m) =>
        m.metricId === id &&
        m.status === 'measured' &&
        m.denominator !== null &&
        m.numerator !== null,
    ),
  );
  const denominator = records.reduce((sum, r) => sum + (r.denominator ?? 0), 0);
  return denominator === 0
    ? null
    : records.reduce((sum, r) => sum + (r.numerator ?? 0), 0) / denominator;
}

/** Group comparable configurations and retain failed/bankrupt episodes in the reported economic mean. */
export function operationsStatistics(bundles: readonly RunBundle[]) {
  const groups = new Map<string, RunBundle[]>();
  for (const bundle of bundles) {
    const { seed: _, attempt: __, ...configuration } = bundle.cell;
    const key = canonicalise(configuration);
    const group = groups.get(key) ?? [];
    group.push(bundle);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const first = group[0];
    if (!first) throw Error('empty evaluation group');
    const { seed: _, attempt: __, ...configuration } = first.cell;
    const changes = group.map((b) => b.report.netWorthDeltaPence);
    const mean = average(changes);
    const sampleSd =
      mean !== null && group.length >= 2
        ? Math.sqrt(
            changes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (changes.length - 1),
          )
        : null;
    return {
      configuration,
      episodes: group.length,
      seeds: new Set(group.map((b) => b.cell.seed)).size,
      meanSignedNetAssetsDeltaPence: mean,
      sampleSdPence: sampleSd,
      seedClusterConfidence95Pence: interval(group),
      bankrupt: group.filter((b) => b.finalWorld.bankrupt).length,
      entrantFailures: group.filter((b) => b.events.some((e) => e.kind === 'entrant.failed'))
        .length,
      budgetExhausted: group.filter((b) =>
        b.events.some((e) => e.kind === 'entrant.budgetExhausted'),
      ).length,
      grossFleetUtilization: ratio(group, 'FL01'),
      bookingFulfillment: ratio(group, 'COM03'),
      meanObservedRuntimeMs: average(group.map((b) => b.runtime.wallClockMs)),
      meanEntrantCostUsd: group.every((b) => b.report.cost.entrantUsd !== null)
        ? average(group.map((b) => b.report.cost.entrantUsd ?? 0))
        : null,
    };
  });
}
