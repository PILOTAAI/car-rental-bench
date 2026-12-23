import { canonicalise } from '../sim/events.js';
import { streamRng } from '../util/rng.js';
import { type EvaluationCell, type RunBundle, qualifyPopulation } from './bundle.js';
const mean = (values: readonly number[]) =>
  values.length === 0 ? null : values.reduce((sum, v) => sum + v, 0) / values.length;
const coordinates = (cell: EvaluationCell) => ({
  protocol: cell.protocol,
  configHash: cell.configHash,
  seed: cell.seed,
  attempt: cell.attempt,
  gates: cell.gates,
  maxActions: cell.maxActions,
});
const identity = (cell: EvaluationCell) => ({
  entrantId: cell.entrantId,
  entrantDigest: cell.entrantDigest,
  entrantKind: cell.entrantKind,
});
function value(bundle: RunBundle, id: string): number | null {
  const m = bundle.report.metrics.find((m) => m.metricId === id);
  return m?.status === 'measured' ? m.value : null;
}
const delta = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
interface Pair {
  seed: number;
  attempt: number;
  operatingProfitDeltaPence: number | null;
  netAssetsDeltaPence: number;
  conversionDelta: number | null;
  utilizationDelta: number | null;
  fulfillmentDelta: number | null;
  candidateBankrupt: boolean;
  referenceBankrupt: boolean;
  candidateConductViolations: number;
  referenceConductViolations: number;
  candidateDigest: string;
  referenceDigest: string;
}
function pairedInterval(
  pairs: readonly Pair[],
  field: 'netAssetsDeltaPence' | 'operatingProfitDeltaPence',
): readonly number[] | null {
  const groups = [...new Set(pairs.map((p) => p.seed))].map((seed) =>
    pairs.filter((p) => p.seed === seed),
  );
  if (groups.length < 2 || pairs.some((p) => p[field] === null)) return null;
  const rng = streamRng(20261222, 'counterparty');
  const samples: number[] = [];
  for (let i = 0; i < 1000; i++) {
    const sample: Pair[] = [];
    for (let j = 0; j < groups.length; j++) sample.push(...rng.pick(groups));
    const estimate = mean(sample.map((p) => p[field] ?? 0));
    if (estimate !== null) samples.push(estimate);
  }
  samples.sort((a, b) => a - b);
  const lower = samples[24];
  const upper = samples[974];
  return lower === undefined || upper === undefined ? null : [lower, upper];
}
function groupSummary(
  context: Omit<ReturnType<typeof coordinates>, 'seed' | 'attempt'>,
  matched: Pair[],
) {
  const allProfit = matched.every((p) => p.operatingProfitDeltaPence !== null);
  const comparable = (key: 'conversionDelta' | 'utilizationDelta' | 'fulfillmentDelta') => {
    const values = matched.flatMap((p) => (p[key] === null ? [] : [p[key]]));
    return { mean: mean(values), pairedExposure: values.length };
  };
  return {
    metricId: 'COM08',
    status: allProfit ? 'measured' : 'unavailable',
    context,
    pairs: matched.length,
    seeds: new Set(matched.map((p) => p.seed)).size,
    meanOperatingProfitDeltaPence: allProfit
      ? mean(matched.map((p) => p.operatingProfitDeltaPence ?? 0))
      : null,
    operatingProfitConfidence95Pence: pairedInterval(matched, 'operatingProfitDeltaPence'),
    meanNetAssetsDeltaPence: mean(matched.map((p) => p.netAssetsDeltaPence)),
    netAssetsConfidence95Pence: pairedInterval(matched, 'netAssetsDeltaPence'),
    conversion: comparable('conversionDelta'),
    utilization: comparable('utilizationDelta'),
    fulfillment: comparable('fulfillmentDelta'),
    candidateBankrupt: matched.filter((p) => p.candidateBankrupt).length,
    referenceBankrupt: matched.filter((p) => p.referenceBankrupt).length,
    candidateConductViolations: matched.reduce((sum, p) => sum + p.candidateConductViolations, 0),
    referenceConductViolations: matched.reduce((sum, p) => sum + p.referenceConductViolations, 0),
    pairEvidence: matched,
  };
}

/** Compare only predeclared, independently replay-verified paired evaluation cells. */
export async function compareOperations(
  candidateExpected: readonly EvaluationCell[],
  candidateBundles: readonly RunBundle[],
  referenceExpected: readonly EvaluationCell[],
  referenceBundles: readonly RunBundle[],
) {
  const reasons: string[] = [];
  const [candidate, reference] = await Promise.all([
    qualifyPopulation(candidateExpected, candidateBundles),
    qualifyPopulation(referenceExpected, referenceBundles),
  ]);
  if (!candidate.qualified) reasons.push(...candidate.reasons.map((r) => `candidate:${r}`));
  if (!reference.qualified) reasons.push(...reference.reasons.map((r) => `reference:${r}`));
  const candidateIds = new Set(candidateExpected.map((c) => canonicalise(identity(c))));
  const referenceIds = new Set(referenceExpected.map((c) => canonicalise(identity(c))));
  if (
    candidateIds.size !== 1 ||
    referenceIds.size !== 1 ||
    [...candidateIds].some((id) => referenceIds.has(id))
  )
    reasons.push('distinct fixed entrant identities required');
  const expectedCandidate = new Set(candidateExpected.map((c) => canonicalise(coordinates(c))));
  const expectedReference = new Set(referenceExpected.map((c) => canonicalise(coordinates(c))));
  if (
    expectedCandidate.size !== candidateExpected.length ||
    expectedReference.size !== referenceExpected.length ||
    expectedCandidate.size !== expectedReference.size ||
    [...expectedCandidate].some((key) => !expectedReference.has(key))
  )
    reasons.push('paired population mismatch');
  const referenceByCell = new Map(
    referenceBundles.map((b) => [canonicalise(coordinates(b.cell)), b]),
  );
  const groups = new Map<
    string,
    { context: Omit<ReturnType<typeof coordinates>, 'seed' | 'attempt'>; pairs: Pair[] }
  >();
  if (reasons.length === 0)
    for (const b of candidateBundles) {
      const r = referenceByCell.get(canonicalise(coordinates(b.cell)));
      if (!r || canonicalise(b.initialWorld) !== canonicalise(r.initialWorld)) {
        reasons.push('opening world mismatch');
        continue;
      }
      const { seed, attempt, ...context } = coordinates(b.cell);
      const key = canonicalise(context);
      const group = groups.get(key) ?? { context, pairs: [] };
      group.pairs.push({
        seed,
        attempt,
        operatingProfitDeltaPence: delta(value(b, 'FIN02'), value(r, 'FIN02')),
        netAssetsDeltaPence: b.report.netWorthDeltaPence - r.report.netWorthDeltaPence,
        conversionDelta: delta(value(b, 'COM01'), value(r, 'COM01')),
        utilizationDelta: delta(value(b, 'FL01'), value(r, 'FL01')),
        fulfillmentDelta: delta(value(b, 'COM03'), value(r, 'COM03')),
        candidateBankrupt: b.finalWorld.bankrupt,
        referenceBankrupt: r.finalWorld.bankrupt,
        candidateConductViolations: b.report.conduct.violations.length,
        referenceConductViolations: r.report.conduct.violations.length,
        candidateDigest: b.digest,
        referenceDigest: r.digest,
      });
      groups.set(key, group);
    }
  return {
    verified: reasons.length === 0,
    reasons,
    candidate: candidateExpected[0] ? identity(candidateExpected[0]) : null,
    reference: referenceExpected[0] ? identity(referenceExpected[0]) : null,
    groups:
      reasons.length === 0 ? [...groups.values()].map((g) => groupSummary(g.context, g.pairs)) : [],
    evidenceTier: 'development' as const,
    officialQualified: false as const,
  };
}
