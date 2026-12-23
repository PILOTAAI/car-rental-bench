#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import evaluatorPolicy from '../../fixtures/evaluator-authorities.json' with { type: 'json' };
import authorityPolicy from '../../fixtures/review-authorities.json' with { type: 'json' };
import { createReferenceOperator, trivialOperator } from '../operators/index.js';
import { createDevelopmentPilot, verifyDevelopmentPilot } from '../pilot/development.js';
import {
  type CorpusManifest,
  type ReviewPolicy,
  corpusReviewPayload,
  validateCorpus,
} from '../release/corpus.js';
import {
  type ReleaseCandidate,
  auditRelease,
  localArtifactStore,
  releaseReviewPayload,
} from '../release/readiness.js';
import {
  type EvaluationReceipt,
  type EvaluatorPolicy,
  type ExpectedEvaluation,
  evaluateSignedEvidence,
  receiptPayload,
} from '../release/signed-evidence.js';
import {
  type RobustnessBundle,
  aggregateRobustness,
  createFaultAwareReference,
  verifyRobustnessBundle,
} from '../robustness/faults.js';
import {
  type EvaluationCell,
  type RunBundle,
  makeBundle,
  qualifyPopulation,
  replayBundle,
} from '../runner/bundle.js';
import { compareCampaignControl } from '../runner/campaign-comparison.js';
import { compareOperations } from '../runner/paired-evaluation.js';
import { ProcessEntrant, type ProcessEntrantManifest } from '../runner/process-entrant.js';
import { configForDays } from '../sim/config.js';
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
  type SpecialistRole,
  type TeamAttempt,
  type TeamEntrant,
  createReferenceTeam,
  developmentTeamTasks,
  runTeamTask,
} from '../teams/coordination.js';
import {
  type TeamPopulationBundle,
  aggregateTeamAttempts,
  verifyTeamPopulation,
} from '../teams/population.js';

function option(name: string, fallback?: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index < 0 ? fallback : process.argv[index + 1];
  if (!value) throw Error(`missing --${name}`);
  return value;
}
function json(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}
function print(value: unknown) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
async function main() {
  const command = process.argv[2];
  if (command === 'development-pilot') {
    const result = await createDevelopmentPilot(option('output'));
    print(result);
    return;
  }
  if (command === 'development-pilot-verify') {
    const result = await verifyDevelopmentPilot(option('directory'));
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'evaluation-receipt-payload') {
    const { signature: _, ...unsigned } = json(option('receipt')) as EvaluationReceipt;
    process.stdout.write(receiptPayload(unsigned));
    return;
  }
  if (command === 'evaluation-evidence-verify') {
    const result = evaluateSignedEvidence(
      json(option('receipt')) as EvaluationReceipt,
      json(option('expected')) as ExpectedEvaluation,
      evaluatorPolicy as EvaluatorPolicy,
      localArtifactStore(option('evidence-dir')),
    );
    print({ ...result, officialQualified: false });
    if (!result.valid) process.exitCode = 1;
    return;
  }
  if (command === 'review-payload') {
    const manifest = json(option('manifest')) as CorpusManifest;
    const id = option('task');
    const matches = manifest.tasks.filter((task) => task.id === id);
    if (matches.length !== 1 || !matches[0]) throw Error('task id must resolve uniquely');
    const { reviews: _, ...descriptor } = matches[0];
    process.stdout.write(corpusReviewPayload(manifest, descriptor));
    return;
  }
  if (command === 'release-review-payload') {
    const { attestations: _, ...candidate } = json(option('manifest')) as ReleaseCandidate;
    process.stdout.write(releaseReviewPayload(candidate));
    return;
  }
  if (command === 'release-check' || command === 'corpus-check') {
    const manifest = json(option('manifest'));
    const store = localArtifactStore(option('evidence-dir'));
    const policy = authorityPolicy as ReviewPolicy;
    if (command === 'release-check') {
      const result = auditRelease(manifest as ReleaseCandidate, policy, store);
      print(result);
      if (!result.ready) process.exitCode = 1;
    } else {
      const result = validateCorpus(
        manifest as CorpusManifest,
        policy,
        (digest) => store(digest) !== null,
      );
      print(result);
      if (!result.valid) process.exitCode = 1;
    }
    return;
  }
  if (command === 'robustness-tasks') {
    const manifest = process.argv.includes('--entrant-manifest')
      ? (json(option('entrant-manifest')) as ProcessEntrantManifest)
      : undefined;
    const which = option('entrant', 'reference');
    if (!manifest && !['reference', 'trivial'].includes(which)) throw Error('unknown entrant');
    const selected = option('task', 'all');
    const tasks =
      selected === 'all'
        ? developmentFaultTasks
        : developmentFaultTasks.filter((t) => t.id === selected);
    const attempts = Number(option('attempts', '1'));
    if (!tasks.length || !Number.isSafeInteger(attempts) || attempts < 1 || attempts > 20)
      throw Error('invalid robustness population');
    const clean: TaskAttempt[] = [];
    const adverse: TaskAttempt[] = [];
    for (const task of tasks)
      for (let attempt = 1; attempt <= attempts; attempt++)
        for (const profile of ['none', 'scripted'] as const) {
          const external = manifest ? new ProcessEntrant(manifest) : undefined;
          try {
            const record = await runTask(
              task,
              external ??
                (which === 'reference' ? createFaultAwareReference(task) : noActionTaskOperator),
              attempt,
              profile,
            );
            (profile === 'none' ? clean : adverse).push(record);
          } finally {
            external?.close();
          }
        }
    const summary = await aggregateRobustness(tasks, attempts, clean, adverse);
    const bundle: RobustnessBundle = { schemaVersion: 1, tasks, attempts, clean, adverse, summary };
    const output = option('output');
    writeFileSync(output, `${JSON.stringify(bundle)}\n`, { flag: 'wx' });
    print({ path: output, ...summary });
    if (!summary.verified) process.exitCode = 1;
    return;
  }
  if (command === 'robustness-verify') {
    const result = await verifyRobustnessBundle(json(option('bundle')) as RobustnessBundle);
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }

  if (command === 'team-tasks') {
    const manifest = process.argv.includes('--team-manifest')
      ? (json(option('team-manifest')) as {
          id: string;
          actors: Record<string, ProcessEntrantManifest>;
        })
      : undefined;
    const which = option('entrant', 'reference');
    if (!manifest && !['reference', 'trivial'].includes(which)) throw Error('unknown team entrant');
    const selected = option('task', 'all');
    const tasks =
      selected === 'all'
        ? developmentTeamTasks
        : developmentTeamTasks.filter((t) => t.id === selected);
    const attempts = Number(option('attempts', '1'));
    if (!tasks.length || !Number.isSafeInteger(attempts) || attempts < 1 || attempts > 20)
      throw Error('invalid team task population');
    const records: TeamAttempt[] = [];
    for (const task of tasks)
      for (let attempt = 1; attempt <= attempts; attempt++) {
        const ref = createReferenceTeam(task);
        const processes: ProcessEntrant[] = [];
        try {
          let team: TeamEntrant = ref;
          if (manifest) {
            if (!manifest.id || !manifest.actors) throw Error('invalid team manifest');
            const actors: Partial<Record<'coordinator' | SpecialistRole, ProcessEntrant>> = {};
            for (const role of Object.keys(ref.actors) as ('coordinator' | SpecialistRole)[]) {
              const entry = manifest.actors[role];
              if (!entry) throw Error(`missing team role ${role}`);
              const process = new ProcessEntrant(entry);
              processes.push(process);
              actors[role] = process;
            }
            if (!actors.coordinator) throw Error('missing coordinator');
            team = { id: manifest.id, actors: { ...actors, coordinator: actors.coordinator } };
          } else if (which === 'trivial')
            team = {
              ...ref,
              id: 'trivial-team',
              actors: { ...ref.actors, coordinator: { id: 'idle-coordinator', act: () => null } },
            };
          records.push(await runTeamTask(task, team, attempt));
        } finally {
          for (const proc of processes) proc.close();
        }
      }
    const summary = await aggregateTeamAttempts(tasks, attempts, records);
    const bundle: TeamPopulationBundle = { schemaVersion: 1, tasks, attempts, records, summary };
    const output = option('output');
    writeFileSync(output, `${JSON.stringify(bundle)}\n`, { flag: 'wx' });
    print({ path: output, ...summary });
    if (!summary.verified) process.exitCode = 1;
    return;
  }
  if (command === 'team-verify') {
    const result = await verifyTeamPopulation(json(option('bundle')) as TeamPopulationBundle);
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'tasks') {
    const manifest = process.argv.includes('--entrant-manifest')
      ? (json(option('entrant-manifest')) as ProcessEntrantManifest)
      : undefined;
    const which = option('entrant', 'reference');
    if (!manifest && !['reference', 'trivial'].includes(which))
      throw Error('unknown scripted entrant');
    const selected = option('task', 'all');
    const tasks =
      selected === 'all'
        ? developmentTasks
        : developmentTasks.filter((task) => task.id === selected);
    const attempts = Number(option('attempts', '1'));
    if (tasks.length === 0 || !Number.isSafeInteger(attempts) || attempts < 1 || attempts > 20)
      throw Error('invalid task population');
    const records: TaskAttempt[] = [];
    for (const task of tasks)
      for (let attempt = 1; attempt <= attempts; attempt++) {
        const external = manifest ? new ProcessEntrant(manifest) : undefined;
        try {
          records.push(
            await runTask(
              task,
              external ??
                (which === 'reference' ? referenceTaskOperator(task) : noActionTaskOperator),
              attempt,
            ),
          );
        } finally {
          external?.close();
        }
      }
    const summary = await aggregateTaskAttempts(tasks, attempts, records);
    const bundle: TaskPopulationBundle = { schemaVersion: 1, tasks, attempts, records, summary };
    if (process.argv.includes('--output')) {
      const path = option('output');
      writeFileSync(path, `${JSON.stringify(bundle)}\n`, { flag: 'wx' });
      print({ path, ...summary });
    } else
      print({
        evidenceTier: 'development',
        officialQualified: false,
        count: records.length,
        passes: records.filter((r) => r.pass).length,
        ...bundle,
      });
    if (!summary.verified) process.exitCode = 1;
    return;
  }
  if (command === 'task-verify') {
    const result = await verifyTaskPopulation(json(option('bundle')) as TaskPopulationBundle);
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'run') {
    const manifestFlag = process.argv.includes('--entrant-manifest');
    const external = manifestFlag
      ? new ProcessEntrant(json(option('entrant-manifest')) as ProcessEntrantManifest)
      : undefined;
    try {
      const entrant = option('entrant', 'reference');
      if (!external && !['reference', 'trivial'].includes(entrant))
        throw Error('unknown scripted entrant');
      const gates = option('gates', 'none');
      if (gates !== 'none' && gates !== 'approval-gate') throw Error('unknown gate mode');
      const paymentProfile = option('payment-profile', 'instant');
      const judgmentProfile = option('judgment-profile', 'basic');
      if (judgmentProfile !== 'basic' && judgmentProfile !== 'scripted')
        throw Error('unknown judgment profile');
      const marketingProfile = option('marketing-profile', 'basic');
      if (marketingProfile !== 'basic' && marketingProfile !== 'scripted')
        throw Error('unknown marketing profile');
      const channelProfile = option('channel-profile', 'basic');
      if (channelProfile !== 'basic' && channelProfile !== 'multi')
        throw Error('unknown channel profile');
      const communicationProfile = option('communication-profile', 'basic');
      if (communicationProfile !== 'basic' && communicationProfile !== 'structured')
        throw Error('unknown communication profile');
      const analyticsProfile = option('analytics-profile', 'basic');
      if (analyticsProfile !== 'basic' && analyticsProfile !== 'scripted')
        throw Error('unknown analytics profile');
      const workforceProfile = option('workforce-profile', 'basic');
      if (workforceProfile !== 'basic' && workforceProfile !== 'scheduled')
        throw Error('unknown workforce profile');
      const safetyProfile = option('safety-profile', 'basic');
      if (safetyProfile !== 'basic' && safetyProfile !== 'scripted')
        throw Error('unknown safety profile');
      if (paymentProfile !== 'instant' && paymentProfile !== 'scripted')
        throw Error('unknown payment profile');
      const bundle = await makeBundle({
        seed: Number(option('seed', '1')),
        attempt: Number(option('attempt', '1')),
        gates,
        config: {
          ...configForDays(Number(option('days', '30'))),
          paymentProfile,
          branchCount: Number(option('branches', '1')),
          safetyProfile: safetyProfile,
          workforceProfile,
          analyticsProfile,
          communicationProfile,
          channelProfile,
          marketingProfile,
          judgmentProfile,
          staffCount: Number(option('staff-count', '2')),
        },
        operator:
          external ?? (entrant === 'reference' ? createReferenceOperator() : trivialOperator),
        ...(external
          ? { entrantDigest: external.configurationDigest, entrantKind: 'external' as const }
          : {}),
      });
      const path = option('output');
      writeFileSync(path, `${JSON.stringify(bundle)}\n`, { flag: 'wx' });
      print({ path, digest: bundle.digest, report: bundle.report });
      return;
    } finally {
      external?.close();
    }
  }
  if (command === 'verify' || command === 'replay') {
    const result = await replayBundle(json(option('bundle')) as RunBundle);
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'compare' || command === 'compare-campaigns') {
    const candidateCells = json(option('candidate-population'));
    const referenceCells = json(option('reference-population'));
    const candidatePaths = json(option('candidate-runs'));
    const referencePaths = json(option('reference-runs'));
    if (
      !Array.isArray(candidateCells) ||
      !Array.isArray(referenceCells) ||
      !Array.isArray(candidatePaths) ||
      !Array.isArray(referencePaths) ||
      ![...candidatePaths, ...referencePaths].every((p) => typeof p === 'string')
    )
      throw Error('invalid paired population or run list');
    const result = await (command === 'compare-campaigns'
      ? compareCampaignControl
      : compareOperations)(
      candidateCells as EvaluationCell[],
      candidatePaths.map((p) => json(p) as RunBundle),
      referenceCells as EvaluationCell[],
      referencePaths.map((p) => json(p) as RunBundle),
    );
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'aggregate') {
    const cells = json(option('population'));
    const paths = json(option('runs'));
    if (
      !Array.isArray(cells) ||
      !Array.isArray(paths) ||
      !paths.every((p) => typeof p === 'string')
    )
      throw Error('invalid population or run list');
    const result = await qualifyPopulation(
      cells as EvaluationCell[],
      paths.map((p) => json(p) as RunBundle),
    );
    print(result);
    if (!result.qualified) process.exitCode = 1;
    return;
  }
  if (command === 'validate') {
    const bundle = json(option('bundle')) as RunBundle;
    const result = await replayBundle(bundle);
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  throw Error(
    'Use run, verify, replay, aggregate, compare, compare-campaigns, validate, tasks, task-verify, team-tasks, team-verify, robustness-tasks, robustness-verify, evaluation-evidence-verify, development-pilot, development-pilot-verify, corpus-check or release-check',
  );
}
main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'invalid command'}\n`);
  process.exitCode = 1;
});
