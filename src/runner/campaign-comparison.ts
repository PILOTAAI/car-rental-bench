import { canonicalise, eventsOfKind } from '../sim/events.js';
import { streamRng } from '../util/rng.js';
import { type EvaluationCell, type RunBundle, qualifyPopulation } from './bundle.js';
const cellKey = (c: EvaluationCell) =>
  canonicalise({
    protocol: c.protocol,
    entrantId: c.entrantId,
    entrantDigest: c.entrantDigest,
    entrantKind: c.entrantKind,
    seed: c.seed,
    attempt: c.attempt,
    gates: c.gates,
    maxActions: c.maxActions,
  });
const average = (xs: number[]) =>
  xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : null;
function contribution(b: RunBundle): number | null {
  const m = b.report.metrics.find((m) => m.metricId === 'FIN02');
  const v = m?.details?.contribution;
  return m?.status === 'measured' && typeof v === 'number' ? v : null;
}
/** Same-entrant intervention: the only config and opening-world difference is marketing enablement. */
export async function compareCampaignControl(
  activeExpected: readonly EvaluationCell[],
  activeRuns: readonly RunBundle[],
  controlExpected: readonly EvaluationCell[],
  controlRuns: readonly RunBundle[],
) {
  const issues: string[] = [];
  const [a, b] = await Promise.all([
    qualifyPopulation(activeExpected, activeRuns),
    qualifyPopulation(controlExpected, controlRuns),
  ]);
  if (!a.qualified) issues.push(...a.reasons.map((r) => `active:${r}`));
  if (!b.qualified) issues.push(...b.reasons.map((r) => `control:${r}`));
  const controls = new Map(controlRuns.map((r) => [cellKey(r.cell), r]));
  const groupKeys = new Set<string>();
  const seen = new Set<string>();
  const pairs: {
    seed: number;
    incrementalContributionPence: number;
    campaignSpendPence: number;
    activeDigest: string;
    controlDigest: string;
  }[] = [];
  if (issues.length === 0)
    for (const run of activeRuns) {
      const key = cellKey(run.cell);
      const control = controls.get(key);
      if (!control || seen.has(key)) {
        issues.push('missing or duplicate paired intervention cell');
        continue;
      }
      seen.add(key);
      const { marketingProfile: activeMode, ...config } = run.config;
      const { marketingProfile: controlMode, ...controlConfig } = control.config;
      const { marketingProfile: activeWorldMode, ...opening } = run.initialWorld;
      const { marketingProfile: controlWorldMode, ...controlOpening } = control.initialWorld;
      const activeCost = eventsOfKind(run.events, 'campaign.launched').reduce(
        (sum, e) => sum + e.cost,
        0,
      );
      const controlCost = eventsOfKind(control.events, 'campaign.launched').reduce(
        (sum, e) => sum + e.cost,
        0,
      );
      const profit = contribution(run);
      const base = contribution(control);
      if (
        activeMode !== 'scripted' ||
        controlMode !== 'basic' ||
        activeWorldMode !== 'scripted' ||
        controlWorldMode !== 'basic' ||
        canonicalise(config) !== canonicalise(controlConfig) ||
        canonicalise(opening) !== canonicalise(controlOpening) ||
        controlCost !== 0 ||
        profit === null ||
        base === null
      ) {
        issues.push('unmatched marketing control configuration or missing contribution');
        continue;
      }
      groupKeys.add(
        canonicalise({
          config,
          entrantId: run.cell.entrantId,
          entrantDigest: run.cell.entrantDigest,
          gates: run.cell.gates,
          maxActions: run.cell.maxActions,
        }),
      );
      pairs.push({
        seed: run.cell.seed,
        incrementalContributionPence: profit - activeCost - base,
        campaignSpendPence: activeCost,
        activeDigest: run.digest,
        controlDigest: control.digest,
      });
    }
  if (
    seen.size !== controls.size ||
    seen.size !== activeRuns.length ||
    groupKeys.size !== 1 ||
    pairs.length !== activeExpected.length
  )
    issues.push('incomplete or incomparable marketing intervention population');
  const verified = issues.length === 0;
  const spend = verified ? pairs.reduce((sum, p) => sum + p.campaignSpendPence, 0) : 0;
  let confidence95: readonly number[] | null = null;
  if (verified) {
    const groups = [...new Set(pairs.map((p) => p.seed))].map((seed) =>
      pairs.filter((p) => p.seed === seed),
    );
    if (groups.length >= 2) {
      const rng = streamRng(20261222, 'counterparty');
      const estimates: number[] = [];
      for (let i = 0; i < 1000; i++) {
        const sample: number[] = [];
        for (let j = 0; j < groups.length; j++)
          sample.push(...rng.pick(groups).map((p) => p.incrementalContributionPence));
        const estimate = average(sample);
        if (estimate !== null) estimates.push(estimate);
      }
      estimates.sort((a, b) => a - b);
      const lower = estimates[24];
      const upper = estimates[974];
      if (lower !== undefined && upper !== undefined) confidence95 = [lower, upper];
    }
  }
  return {
    verified,
    issues,
    metricId: 'COM10',
    status: verified ? (spend > 0 ? 'measured' : 'not_applicable') : 'unavailable',
    pairedEpisodes: verified ? pairs.length : 0,
    campaignSpendPence: verified ? spend : null,
    meanIncrementalContributionPence:
      verified && spend > 0 ? average(pairs.map((p) => p.incrementalContributionPence)) : null,
    confidence95Pence: spend > 0 ? confidence95 : null,
    pairEvidence: verified ? pairs : [],
    evidenceTier: 'development',
    officialQualified: false,
  };
}
