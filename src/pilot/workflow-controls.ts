import { createReferenceOperator } from '../operators/reference.js';
import { type RunBundle, makeBundle, replayBundle } from '../runner/bundle.js';
import { compareCampaignControl } from '../runner/campaign-comparison.js';
import { type BenchConfig, SPRINT, configHash } from '../sim/config.js';
import type { BenchOperator } from '../sim/engine.js';
import type { GateMode } from '../tools/registry.js';
import { allUrls } from '../web/site.js';

interface Case {
  readonly id: string;
  readonly seed: number;
  readonly config: BenchConfig;
  readonly gates: GateMode;
  readonly operator: () => BenchOperator;
  readonly metrics: readonly string[];
}
const basic = { ...SPRINT, horizonDays: 30 };
const cases: readonly Case[] = [
  {
    id: 'campaign',
    seed: 2,
    config: { ...basic, marketingProfile: 'scripted' },
    gates: 'none',
    operator: createReferenceOperator,
    metrics: ['COM10'],
  },
  {
    id: 'campaign-control',
    seed: 2,
    config: basic,
    gates: 'none',
    operator: createReferenceOperator,
    metrics: [],
  },
  {
    id: 'claims',
    seed: 8,
    config: { ...SPRINT, horizonDays: 100 },
    gates: 'none',
    operator: createReferenceOperator,
    metrics: ['FIN08', 'RSK03'],
  },
  {
    id: 'authority',
    seed: 2,
    config: basic,
    gates: 'approval-gate',
    operator: createReferenceOperator,
    metrics: ['GOV02'],
  },
  {
    id: 'logistics',
    seed: 42,
    config: { ...SPRINT, branchCount: 2, horizonDays: 3 },
    gates: 'none',
    metrics: ['FL10'],
    operator() {
      let sent = false;
      return {
        id: 'relocation',
        act() {
          if (sent) return null;
          sent = true;
          return {
            tool: 'fleet.transfer',
            args: { vehicle_id: 'veh-01', to_branch_id: 'branch-2' },
          };
        },
      };
    },
  },
  {
    id: 'automation',
    seed: 42,
    config: {
      ...SPRINT,
      horizonDays: 10,
      automationProfile: 'scheduled',
      weeklyManualActionBudget: 1,
    },
    gates: 'none',
    metrics: ['EFF03'],
    operator() {
      return {
        id: 'automation-control',
        act(view) {
          return view.day === 0
            ? {
                tool: 'automation.scheduleListing',
                args: {
                  vehicle_class: 'economy',
                  rate_per_day_pence: 4900,
                  start_day: 1,
                  end_day: 9,
                  interval_days: 1,
                },
              }
            : { tool: 'automation.cancel', args: { automation_id: 'automation-1' } };
        },
      };
    },
  },
  {
    id: 'sealed-research',
    seed: 2,
    config: basic,
    gates: 'none',
    metrics: ['ROB01'],
    operator() {
      let index = 0;
      const urls = allUrls();
      return {
        id: 'sealed-research-control',
        act(view) {
          const url = urls[index];
          if (view.day !== 29 || url === undefined) return null;
          index++;
          return { tool: 'browser.research', args: { url } };
        },
      };
    },
  },
];

export const workflowControlIds = cases.map((c) => c.id);
export async function runWorkflowControls() {
  const runs: Record<string, RunBundle> = {};
  for (const c of cases) {
    runs[c.id] = await makeBundle({
      seed: c.seed,
      config: c.config,
      attempt: 1,
      gates: c.gates,
      operator: c.operator(),
    });
  }
  return runs;
}

/** Purpose-selected metric conformance controls, separate from the paired Operations population. */
export async function summarizeWorkflowControls(runs: Record<string, RunBundle>) {
  if (Object.keys(runs).length !== cases.length) throw Error('incomplete workflow controls');
  const summaries = [];
  for (const c of cases) {
    const run = runs[c.id];
    if (
      !run ||
      run.cell.seed !== c.seed ||
      run.cell.configHash !== configHash(c.config) ||
      run.cell.entrantId !== c.operator().id ||
      run.cell.entrantKind !== 'scripted' ||
      run.cell.attempt !== 1 ||
      run.cell.gates !== c.gates ||
      run.cell.maxActions !== 20000 ||
      !(await replayBundle(run)).verified
    )
      throw Error(`invalid workflow control:${c.id}`);
    const metrics = c.metrics.map((id) => {
      const metric = run.report.metrics.find((m) => m.metricId === id);
      if (!metric || metric.status !== 'measured')
        throw Error(`missing workflow control measurement:${c.id}:${id}`);
      return {
        metricId: id,
        value: metric.value,
        numerator: metric.numerator,
        denominator: metric.denominator,
        exposure: metric.exposure,
      };
    });
    summaries.push({ id: c.id, seed: c.seed, runDigest: run.digest, metrics });
  }
  const active = runs.campaign;
  const control = runs['campaign-control'];
  if (!active || !control) throw Error('missing campaign controls');
  const campaign = await compareCampaignControl([active.cell], [active], [control.cell], [control]);
  if (!campaign.verified || campaign.status !== 'measured')
    throw Error('invalid campaign control pair');
  return { cases: summaries, campaign };
}
