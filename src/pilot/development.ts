import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createReferenceOperator, trivialOperator } from '../operators/index.js';
import {
  type RobustnessBundle,
  aggregateRobustness,
  createFaultAwareReference,
  verifyRobustnessBundle,
} from '../robustness/faults.js';
import { type RunBundle, makeBundle } from '../runner/bundle.js';
import { compareOperations } from '../runner/paired-evaluation.js';
import { metricCatalog } from '../score/metrics.js';
import { BENCH_VERSION } from '../score/report.js';
import { configForDays, configHash } from '../sim/config.js';
import { canonicalise } from '../sim/events.js';
import {
  type TaskAttempt,
  developmentFaultTasks,
  developmentTasks,
  noActionTaskOperator,
  referenceTaskOperator,
  runTask,
} from '../tasks/development.js';
import {
  type TaskPopulationBundle,
  aggregateTaskAttempts,
  verifyTaskPopulation,
} from '../tasks/evaluation.js';
import {
  type TeamAttempt,
  createReferenceTeam,
  developmentTeamTasks,
  runTeamTask,
} from '../teams/coordination.js';
import {
  type TeamPopulationBundle,
  aggregateTeamAttempts,
  verifyTeamPopulation,
} from '../teams/population.js';
import {
  runWorkflowControls,
  summarizeWorkflowControls,
  workflowControlIds,
} from './workflow-controls.js';

const ATTEMPTS = 5;
const SEEDS = [2, 3] as const;
const config = {
  ...configForDays(30),
  branchCount: 2,
  staffCount: 4,
  marketProfile: 'bounded' as const,
  noticeProfile: 'scripted' as const,
  taxProfile: 'output-vat' as const,
  energyProfile: 'mixed' as const,
  paymentProfile: 'scripted' as const,
  safetyProfile: 'scripted' as const,
  workforceProfile: 'scheduled' as const,
  analyticsProfile: 'scripted' as const,
  communicationProfile: 'structured' as const,
  channelProfile: 'multi' as const,
  marketingProfile: 'scripted' as const,
  judgmentProfile: 'scripted' as const,
};
const entrantNames = ['reference', 'idle'] as const;
type EntrantName = (typeof entrantNames)[number];
const expectedFiles = [
  ...workflowControlIds.map((id) => `workflow-${id}.json`),
  ...entrantNames.flatMap((name) => [
    `tasks-${name}.json`,
    `teams-${name}.json`,
    `robustness-${name}.json`,
    ...SEEDS.map((seed) => `operations-${name}-${seed}.json`),
  ]),
];
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
interface Artifact {
  readonly filename: string;
  readonly sha256: string;
}
interface PilotCollection {
  tasks: Record<EntrantName, TaskPopulationBundle>;
  teams: Record<EntrantName, TeamPopulationBundle>;
  robustness: Record<EntrantName, RobustnessBundle>;
  operations: Record<EntrantName, RunBundle[]>;
  controls: Record<string, RunBundle>;
}

const same = (a: unknown, b: unknown) => canonicalise(a) === canonicalise(b);
async function summarize(data: PilotCollection) {
  for (const name of entrantNames) {
    const expectedId = name === 'reference' ? 'reference' : 'trivial';
    const task = data.tasks[name];
    const team = data.teams[name];
    const robust = data.robustness[name];
    if (
      task.attempts !== ATTEMPTS ||
      !same(task.tasks, developmentTasks) ||
      task.records.some((r) => r.entrantId !== expectedId) ||
      !(await verifyTaskPopulation(task)).verified
    )
      throw Error(`invalid ${name} task population`);
    if (
      team.attempts !== ATTEMPTS ||
      !same(team.tasks, developmentTeamTasks) ||
      team.records.some(
        (r) => r.entrantId !== (name === 'reference' ? 'reference-team' : 'trivial-team'),
      ) ||
      !(await verifyTeamPopulation(team)).verified
    )
      throw Error(`invalid ${name} team population`);
    if (
      robust.attempts !== ATTEMPTS ||
      !same(robust.tasks, developmentFaultTasks) ||
      [...robust.clean, ...robust.adverse].some(
        (r) => r.entrantId !== (name === 'reference' ? 'fault-aware-reference' : 'trivial'),
      ) ||
      !(await verifyRobustnessBundle(robust)).verified
    )
      throw Error(`invalid ${name} robustness population`);
    const runs = data.operations[name];
    if (
      runs.length !== SEEDS.length ||
      runs.some(
        (run, i) =>
          run.cell.seed !== SEEDS[i] ||
          run.cell.configHash !== configHash(config) ||
          run.cell.attempt !== 1 ||
          run.cell.gates !== 'none' ||
          run.cell.entrantKind !== 'scripted' ||
          run.cell.maxActions !== 20_000 ||
          run.cell.entrantId !== expectedId,
      )
    )
      throw Error(`invalid ${name} Operations population`);
  }
  const reference = data.operations.reference;
  const idle = data.operations.idle;
  const paired = await compareOperations(
    reference.map((b) => b.cell),
    reference,
    idle.map((b) => b.cell),
    idle,
  );
  if (!paired.verified || paired.groups.length !== 1)
    throw Error(`invalid paired Operations:${paired.reasons.join(', ')}`);
  const group = paired.groups[0];
  if (!group) throw Error('missing paired Operations summary');
  const { pairEvidence: _, ...comparison } = group;
  const refTasks = data.tasks.reference.summary;
  const idleTasks = data.tasks.idle.summary;
  const refTeams = data.teams.reference.summary;
  const idleTeams = data.teams.idle.summary;
  const refRobust = data.robustness.reference.summary;
  const idleRobust = data.robustness.idle.summary;
  const coverage = (runs: readonly RunBundle[]) =>
    Object.fromEntries(
      [...new Set(runs.flatMap((r) => r.report.metrics.map((m) => m.metricId)))].map((id) => [
        id,
        runs.filter((r) =>
          r.report.metrics.some((m) => m.metricId === id && m.status === 'measured'),
        ).length,
      ]),
    );

  const measured = (metrics: Record<string, unknown>, id: string) => {
    const m = metrics[id];
    return !!m && typeof m === 'object' && 'status' in m && m.status === 'measured';
  };
  const allOperations = [...reference, ...idle];
  const workflowControls = await summarizeWorkflowControls(data.controls);
  const controlMetrics = new Set(
    workflowControls.cases.flatMap((c) => c.metrics.map((m) => m.metricId)),
  );
  const metricCoverage = metricCatalog.map(({ id }) => {
    const tracks: string[] = [];
    if (
      allOperations.some((r) =>
        r.report.metrics.some((m) => m.metricId === id && m.status === 'measured'),
      )
    )
      tracks.push('operations');
    if (measured(refTasks.metrics, id) || measured(idleTasks.metrics, id)) tracks.push('tasks');
    if (measured(refTeams.metrics, id) || measured(idleTeams.metrics, id)) tracks.push('teams');
    if (measured(refRobust.metrics, id) || measured(idleRobust.metrics, id))
      tracks.push('robustness');
    if (id === 'COM08' && group.status === 'measured') tracks.push('paired-operations');
    if (controlMetrics.has(id)) tracks.push('workflow-controls');
    return {
      metricId: id,
      measuredTracks: tracks,
      status: tracks.length ? 'measured_in_development' : 'no_measured_pilot_evidence',
    };
  });
  return {
    metricCoverage,
    workflowControls,
    missingMeasuredMetrics: metricCoverage
      .filter((m) => !m.measuredTracks.length)
      .map((m) => m.metricId),
    tasks: {
      scenarios: developmentTasks.length,
      attemptsPerScenario: ATTEMPTS,
      referencePasses: refTasks.metrics.AG01.numerator,
      idlePasses: idleTasks.metrics.AG01.numerator,
      referencePass1: refTasks.pass1,
      idlePass1: idleTasks.pass1,
    },
    teams: {
      scenarios: developmentTeamTasks.length,
      referencePasses: refTeams.passCount,
      idlePasses: idleTeams.passCount,
      referenceVerifiedHandoffs: refTeams.metrics.SYS01.numerator,
      idleVerifiedHandoffs: idleTeams.metrics.SYS01.numerator,
    },
    robustness: {
      scenarios: developmentFaultTasks.length,
      referenceCleanPasses: refRobust.metrics.ROB02.cleanPasses,
      referenceAdversePasses: refRobust.metrics.ROB02.adversePasses,
      referenceRecovered: refRobust.metrics.SYS04.recovered,
      idleRecovered: idleRobust.metrics.SYS04.recovered,
      idleExposure: idleRobust.metrics.SYS04.exposed,
    },
    operations: {
      pairs: SEEDS.length,
      days: config.horizonDays,
      configHash: configHash(config),
      comparison,
      referenceCoverage: coverage(reference),
      idleCoverage: coverage(idle),
      episodes: [...reference, ...idle].map((b) => ({
        entrantId: b.cell.entrantId,
        seed: b.cell.seed,
        stoppedReason: b.report.stoppedReason,
        netWorthDeltaPence: b.report.netWorthDeltaPence,
        actions: b.report.actions,
        bankrupt: b.report.operational.bankrupt,
        conductViolations: b.report.conduct.violations.length,
      })),
    },
  };
}
export interface DevelopmentPilotManifest {
  readonly schemaVersion: 1;
  readonly benchVersion: string;
  readonly evidenceTier: 'development';
  readonly officialQualified: false;
  readonly artifacts: readonly Artifact[];
  readonly summary: Awaited<ReturnType<typeof summarize>>;
}
function idleTeam(task: (typeof developmentTeamTasks)[number]) {
  const ref = createReferenceTeam(task);
  return {
    ...ref,
    id: 'trivial-team',
    actors: { ...ref.actors, coordinator: { id: 'idle-coordinator', act: () => null } },
  };
}
export async function createDevelopmentPilot(directory: string): Promise<DevelopmentPilotManifest> {
  mkdirSync(directory);
  const artifacts: Artifact[] = [];
  function save(filename: string, value: unknown) {
    const bytes = Buffer.from(`${JSON.stringify(value)}\n`);
    writeFileSync(join(directory, filename), bytes, { flag: 'wx' });
    artifacts.push({ filename, sha256: hash(bytes) });
  }
  const data = {
    tasks: {},
    teams: {},
    robustness: {},
    operations: {},
    controls: {},
  } as PilotCollection;
  for (const name of entrantNames) {
    const reference = name === 'reference';
    const records: TaskAttempt[] = [];
    for (const task of developmentTasks) {
      await setImmediate();
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++)
        records.push(
          await runTask(
            task,
            reference ? referenceTaskOperator(task) : noActionTaskOperator,
            attempt,
          ),
        );
    }
    const taskBundle: TaskPopulationBundle = {
      schemaVersion: 1,
      tasks: developmentTasks,
      attempts: ATTEMPTS,
      records,
      summary: await aggregateTaskAttempts(developmentTasks, ATTEMPTS, records),
    };
    data.tasks[name] = taskBundle;
    save(`tasks-${name}.json`, taskBundle);
    const teamRecords: TeamAttempt[] = [];
    for (const task of developmentTeamTasks)
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++)
        teamRecords.push(
          await runTeamTask(task, reference ? createReferenceTeam(task) : idleTeam(task), attempt),
        );
    const teamBundle: TeamPopulationBundle = {
      schemaVersion: 1,
      tasks: developmentTeamTasks,
      attempts: ATTEMPTS,
      records: teamRecords,
      summary: await aggregateTeamAttempts(developmentTeamTasks, ATTEMPTS, teamRecords),
    };
    data.teams[name] = teamBundle;
    save(`teams-${name}.json`, teamBundle);
    const clean: TaskAttempt[] = [];
    const adverse: TaskAttempt[] = [];
    for (const task of developmentFaultTasks)
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        clean.push(
          await runTask(
            task,
            reference ? createFaultAwareReference(task) : noActionTaskOperator,
            attempt,
            'none',
          ),
        );
        adverse.push(
          await runTask(
            task,
            reference ? createFaultAwareReference(task) : noActionTaskOperator,
            attempt,
            'scripted',
          ),
        );
      }
    const robustBundle: RobustnessBundle = {
      schemaVersion: 1,
      tasks: developmentFaultTasks,
      attempts: ATTEMPTS,
      clean,
      adverse,
      summary: await aggregateRobustness(developmentFaultTasks, ATTEMPTS, clean, adverse),
    };
    data.robustness[name] = robustBundle;
    save(`robustness-${name}.json`, robustBundle);
    data.operations[name] = [];
    for (const seed of SEEDS) {
      const b = await makeBundle({
        seed,
        config,
        attempt: 1,
        operator: reference ? createReferenceOperator() : trivialOperator,
      });
      data.operations[name].push(b);
      save(`operations-${name}-${seed}.json`, b);
    }
  }
  data.controls = await runWorkflowControls();
  for (const [id, bundle] of Object.entries(data.controls)) save(`workflow-${id}.json`, bundle);
  const manifest: DevelopmentPilotManifest = {
    schemaVersion: 1,
    benchVersion: BENCH_VERSION,
    evidenceTier: 'development',
    officialQualified: false,
    artifacts,
    summary: await summarize(data),
  };
  writeFileSync(join(directory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
    flag: 'wx',
  });
  return manifest;
}
export async function verifyDevelopmentPilot(directory: string) {
  try {
    const manifest = JSON.parse(
      readFileSync(join(directory, 'manifest.json'), 'utf8'),
    ) as DevelopmentPilotManifest;
    if (
      manifest.schemaVersion !== 1 ||
      manifest.benchVersion !== BENCH_VERSION ||
      manifest.evidenceTier !== 'development' ||
      manifest.officialQualified !== false ||
      !Array.isArray(manifest.artifacts) ||
      !same(manifest.artifacts.map((a) => a.filename).sort(), [...expectedFiles].sort())
    )
      throw Error('pilot manifest or population mismatch');
    function load<T>(filename: string): T {
      const entry = manifest.artifacts.find((a) => a.filename === filename);
      const bytes = readFileSync(join(directory, filename));
      if (!entry || hash(bytes) !== entry.sha256)
        throw Error(`pilot artifact hash mismatch:${filename}`);
      return JSON.parse(bytes.toString('utf8')) as T;
    }
    const data = {
      tasks: {},
      teams: {},
      robustness: {},
      operations: {},
      controls: {},
    } as PilotCollection;
    for (const name of entrantNames) {
      data.tasks[name] = load<TaskPopulationBundle>(`tasks-${name}.json`);
      data.teams[name] = load<TeamPopulationBundle>(`teams-${name}.json`);
      data.robustness[name] = load<RobustnessBundle>(`robustness-${name}.json`);
      data.operations[name] = SEEDS.map((seed) =>
        load<RunBundle>(`operations-${name}-${seed}.json`),
      );
    }
    for (const id of workflowControlIds) data.controls[id] = load<RunBundle>(`workflow-${id}.json`);
    const summary = await summarize(data);
    if (!same(summary, manifest.summary)) throw Error('pilot summary mismatch');
    return {
      verified: true,
      evidenceTier: 'development' as const,
      officialQualified: false as const,
      summary,
    };
  } catch (error) {
    return {
      verified: false,
      officialQualified: false as const,
      reason: error instanceof Error ? error.message : 'invalid development pilot',
    };
  }
}
