#!/usr/bin/env node
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import evaluatorPolicy from '../../fixtures/evaluator-authorities.json' with { type: 'json' };
import authorityPolicy from '../../fixtures/review-authorities.json' with { type: 'json' };
import {
  HumanTaskEntrant,
  ProviderEntrant,
  type ProviderManifest,
  createReferenceOperator,
  humanToolCatalogue,
  trivialOperator,
  verifyCloudflareCost,
  verifyHumanTaskObservation,
  verifyPrivateCloudflareCost,
  verifyProviderObservation,
} from '../operators/index.js';
import { createDevelopmentPilot, verifyDevelopmentPilot } from '../pilot/development.js';
import {
  type HumanFamilyPlan,
  createHumanFamilyPlan,
  verifyHumanFamilyPopulation,
} from '../pilot/human-family.js';
import { providerFamilyTasks, verifyProviderFamilyPopulation } from '../pilot/provider-family.js';
import {
  type CandidatePopulation,
  type PrivateProviderBudget,
  type PrivateProviderPopulation,
  type PrivateReviewPacket,
  type ProtectedHumanAssignment,
  type ProtectedHumanPlan,
  type ReviewedPopulation,
  type StageInput,
  createPrivateReviewPacket,
  createProtectedHumanPlan,
  privateArtifactStore,
  runCandidateAuthorBaseline,
  runCandidatePopulation,
  runPrivateProviderPopulation,
  runProtectedHumanAssignment,
  runReviewedProtectedPopulation,
  stageCandidateCase,
  stagePublicDevelopmentPopulation,
  validateCandidateCorpus,
  validateReviewedCorpus,
  verifyCandidatePopulation,
  verifyPrivateProviderPopulation,
  verifyPrivateReviewPacket,
  verifyProtectedHumanPopulation,
  verifyReviewedPopulation,
} from '../protected/corpus-store.js';
import { RemoteEntrant, type RemoteEntrantManifest } from '../protected/remote-entrant.js';
import {
  type CorpusManifest,
  type ReviewPolicy,
  corpusReviewPayload,
  validateCorpus,
} from '../release/corpus.js';
import {
  type ExpectedHostingQualification,
  type HostedQualification,
  hostedQualificationPayload,
  hostedQualificationReviewPayload,
  verifyHostedQualification,
} from '../release/hosting.js';
import {
  type ReleaseCandidate,
  auditRelease,
  localArtifactStore,
  releaseHostingExpectation,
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
import {
  type CalibrationDataset,
  type CalibrationDefinition,
  type CalibrationPlan,
  createCalibrationPlan,
  verifyCalibration,
} from '../runner/calibration.js';
import { compareCampaignControl } from '../runner/campaign-comparison.js';
import {
  type CompletedCheckpoint,
  createCheckpointReference,
  runCheckpointedOperations,
  verifyCheckpointedOperations,
} from '../runner/checkpoint.js';
import { compareOperations } from '../runner/paired-evaluation.js';
import { ProcessEntrant, type ProcessEntrantManifest } from '../runner/process-entrant.js';
import { type BenchConfig, configForDays } from '../sim/config.js';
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
  type CompletedConcurrentCheckpoint,
  type ConcurrentOperationsRun,
  runCheckpointedConcurrentOperations,
  runConcurrentOperations,
  verifyCheckpointedConcurrentOperations,
  verifyConcurrentOperations,
} from '../teams/concurrent-operations.js';
import {
  type SpecialistRole,
  type TeamAttempt,
  type TeamEntrant,
  createReferenceTeam,
  developmentTeamTasks,
  runTeamTask,
} from '../teams/coordination.js';
import {
  type CompletedOperationsTeamCheckpoint,
  type OperationsTeamRun,
  replayOperationsTeam,
  runCheckpointedOperationsTeam,
  runOperationsTeam,
  verifyCheckpointedOperationsTeam,
} from '../teams/operations.js';
import {
  type TeamPopulationBundle,
  aggregateTeamAttempts,
  verifyTeamPopulation,
} from '../teams/population.js';
import {
  type ProviderOperationsManifest,
  type ProviderOperationsRun,
  runProviderOperationsTeam,
  verifyProviderOperationsTeam,
} from '../teams/provider-operations.js';
import { runSeasonalReferenceTeam } from '../teams/seasonal-reference.js';

function option(name: string, fallback?: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index < 0 ? fallback : process.argv[index + 1];
  if (!value) throw Error(`missing --${name}`);
  return value;
}
function json(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}
function evidencePairs<T extends RunBundle | TaskAttempt>() {
  const populationPath = resolve(option('population'));
  const directory = dirname(populationPath);
  const population = json(populationPath) as { bundle: string; usage: string }[];
  if (
    !Array.isArray(population) ||
    population.some((p) => !p || typeof p.bundle !== 'string' || typeof p.usage !== 'string')
  )
    throw Error('invalid provider evidence population');
  return population.map((p) => ({
    bundle: json(resolve(directory, p.bundle)) as T,
    usage: json(resolve(directory, p.usage)),
  }));
}
function print(value: unknown) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
function remoteManifest(): RemoteEntrantManifest | undefined {
  if (!process.argv.includes('--remote-entrant-manifest')) return undefined;
  if (process.argv.includes('--entrant-manifest')) throw Error('choose one entrant transport');
  return json(option('remote-entrant-manifest')) as RemoteEntrantManifest;
}
function remoteEntrant(manifest: RemoteEntrantManifest) {
  const envName = process.argv.includes('--remote-auth-env')
    ? option('remote-auth-env')
    : undefined;
  if (envName && !/^[A-Z_][A-Z_0-9]*$/.test(envName))
    throw Error('invalid remote authorization variable name');
  const token = envName ? process.env[envName] : undefined;
  if (envName && !token) throw Error('remote entrant authorization is not configured');
  return new RemoteEntrant(manifest, token ? { authToken: token } : {});
}
function configuredProviderEntrant() {
  const keyEnv = option('provider-key-env');
  if (!/^[A-Z_][A-Z_0-9]*$/.test(keyEnv) || !process.env[keyEnv])
    throw Error('explicit provider credential is not configured');
  return new ProviderEntrant(
    json(option('provider-manifest')) as ProviderManifest,
    process.env[keyEnv],
  );
}
function providerUsageSummary(observation: ReturnType<ProviderEntrant['observation']>) {
  const {
    provider,
    model,
    requests,
    unconfirmedRequests,
    inputTokens,
    cachedInputTokens,
    cacheCreationInputTokens,
    outputTokens,
    estimatedMicroUsd,
  } = observation;
  return {
    provider,
    model,
    requests,
    unconfirmedRequests,
    inputTokens,
    cachedInputTokens,
    cacheCreationInputTokens,
    outputTokens,
    estimatedMicroUsd,
    estimatedCostUsd: estimatedMicroUsd / 1000000,
  };
}
async function main() {
  const command = process.argv[2];
  if (
    command !== 'run' &&
    command !== 'provider-task' &&
    command !== 'private-provider-run' &&
    process.argv.includes('--provider-manifest')
  )
    throw Error('provider manifests are supported by run, provider-task and private-provider-run');
  if (command === 'concurrent-team-run' || command === 'concurrent-team-verify') {
    if (command === 'concurrent-team-verify') {
      const result = process.argv.includes('--journal')
        ? await verifyCheckpointedConcurrentOperations(
            json(option('bundle')) as CompletedConcurrentCheckpoint,
            option('journal'),
          )
        : await verifyConcurrentOperations(json(option('bundle')) as ConcurrentOperationsRun);
      print(result);
      if (!result.verified) process.exitCode = 1;
      return;
    }
    const manifest = json(option('team-manifest')) as {
      id: string;
      maxTeamTurns: number;
      maxRoundsPerDay: number;
      roundTimeoutMs: number;
      scopes: Record<string, string[]>;
      actors: Record<string, ProcessEntrantManifest>;
    };
    if (
      !manifest ||
      !manifest.scopes ||
      !manifest.actors ||
      Object.keys(manifest.scopes).length < 2 ||
      Object.keys(manifest.scopes).length > 16 ||
      Object.keys(manifest.actors).length !== Object.keys(manifest.scopes).length ||
      !Object.keys(manifest.scopes).every((role) => Object.hasOwn(manifest.actors, role))
    )
      throw Error('invalid concurrent team manifest');
    const gates = option('gates', 'none');
    if (gates !== 'none' && gates !== 'approval-gate') throw Error('invalid gate mode');
    const config = process.argv.includes('--config')
      ? (json(option('config')) as BenchConfig)
      : configForDays(Number(option('days', '30')));
    const output = resolve(option('output'));
    const journal = process.argv.includes('--journal') ? resolve(option('journal')) : undefined;
    const resumeFrom = process.argv.includes('--resume-from')
      ? resolve(option('resume-from'))
      : undefined;
    const pauseAfterTurns = process.argv.includes('--pause-after-turns')
      ? Number(option('pause-after-turns'))
      : undefined;
    if (!journal && (resumeFrom !== undefined || pauseAfterTurns !== undefined))
      throw Error('concurrent recovery options require --journal');
    if (
      journal &&
      (output === journal ||
        output === resumeFrom ||
        existsSync(output) ||
        Object.values(manifest.actors).some((actor) => actor.recoveryProtocol !== 'checkpoint-v1'))
    )
      throw Error('concurrent checkpoint requires fresh distinct output and checkpoint-v1 actors');
    const fd = journal ? undefined : openSync(output, 'wx', 0o600);
    const actors: Record<string, ProcessEntrant> = Object.create(null);
    try {
      for (const [role, actor] of Object.entries(manifest.actors))
        actors[role] = new ProcessEntrant(actor);
      const input: Parameters<typeof runConcurrentOperations>[0] = {
        seed: Number(option('seed', '1')),
        attempt: Number(option('attempt', '1')),
        config,
        gates,
        maxActions: Number(option('max-actions', '20000')),
        team: { ...manifest, actors },
      };
      if (journal) {
        const result = await runCheckpointedConcurrentOperations({
          ...input,
          journal,
          ...(resumeFrom === undefined ? {} : { resumeFrom }),
          ...(pauseAfterTurns === undefined ? {} : { pauseAfterTurns }),
        });
        if (result.paused) print(result);
        else {
          writeFileSync(output, `${JSON.stringify(result)}\n`, { flag: 'wx', mode: 0o600 });
          print({
            path: output,
            metrics: result.concurrent.metrics,
            digest: result.concurrent.digest,
            replayedTurns: result.replayedTurns,
            liveTurns: result.liveTurns,
            officialQualified: false,
          });
        }
      } else {
        const result = await runConcurrentOperations(input);
        if (fd === undefined) throw Error('missing concurrent output');
        writeFileSync(fd, `${JSON.stringify(result)}\n`);
        print({
          path: output,
          metrics: result.metrics,
          digest: result.digest,
          officialQualified: false,
        });
      }
    } finally {
      for (const actor of Object.values(actors)) actor.close();
      if (fd !== undefined) closeSync(fd);
    }
    return;
  }
  if (command === 'checkpoint-run' || command === 'checkpoint-verify') {
    if (command === 'checkpoint-verify') {
      const result = await verifyCheckpointedOperations(
        json(option('bundle')) as CompletedCheckpoint,
        option('journal'),
      );
      print(result);
      if (!result.verified) process.exitCode = 1;
      return;
    }
    const gates = option('gates', 'none');
    if (gates !== 'none' && gates !== 'approval-gate') throw Error('invalid gate mode');
    const config = process.argv.includes('--config')
      ? (json(option('config')) as BenchConfig)
      : configForDays(Number(option('days', '30')));
    const manifest = process.argv.includes('--entrant-manifest')
      ? (json(option('entrant-manifest')) as ProcessEntrantManifest)
      : undefined;
    if (manifest && manifest.recoveryProtocol !== 'checkpoint-v1')
      throw Error('checkpoint actor manifest requires recoveryProtocol checkpoint-v1');
    const output = resolve(option('output'));
    const journal = resolve(option('journal'));
    if (output === journal || existsSync(output))
      throw Error('checkpoint bundle requires a fresh distinct output path');
    const external = manifest ? new ProcessEntrant(manifest) : undefined;
    try {
      const result = await runCheckpointedOperations({
        seed: Number(option('seed', '1')),
        attempt: Number(option('attempt', '1')),
        config,
        gates,
        maxActions: Number(option('max-actions', '20000')),
        journal,
        operator: external ?? createCheckpointReference(),
        entrantKind: external ? 'external' : 'scripted',
        ...(process.argv.includes('--resume-from') ? { resumeFrom: option('resume-from') } : {}),
        ...(process.argv.includes('--pause-after-turns')
          ? { pauseAfterTurns: Number(option('pause-after-turns')) }
          : {}),
      });
      if (result.paused) print(result);
      else {
        writeFileSync(output, `${JSON.stringify(result)}\n`, { flag: 'wx', mode: 0o600 });
        print({
          path: output,
          replayedTurns: result.replayedTurns,
          liveTurns: result.liveTurns,
          digest: result.run.digest,
          officialQualified: false,
        });
      }
    } finally {
      external?.close();
    }
    return;
  }
  if (command === 'calibration-plan' || command === 'calibration-verify') {
    const observed = json(option('observed')) as CalibrationDataset;
    if (command === 'calibration-plan') {
      const plan = createCalibrationPlan(
        json(option('definition')) as CalibrationDefinition,
        observed,
      );
      writeFileSync(option('output'), `${JSON.stringify(plan)}\n`, { flag: 'wx', mode: 0o600 });
      print({
        digest: plan.digest,
        metrics: plan.definition.metrics.length,
        operatorClusters: plan.operatorRefs.length,
        officialQualified: false,
      });
      return;
    }
    const plan = json(option('plan')) as CalibrationPlan;
    const path = resolve(option('population'));
    const files = json(path) as string[];
    if (
      !Array.isArray(files) ||
      files.length !== plan.definition.cells.length ||
      !files.every((file) => typeof file === 'string')
    )
      throw Error('invalid calibration population index');
    const result = await verifyCalibration(
      plan,
      observed,
      files.map((file) => json(resolve(dirname(path), file)) as RunBundle),
    );
    print(result);
    if (!result.verified || !result.withinTolerance) process.exitCode = 1;
    return;
  }
  if (command === 'private-case-stage') {
    const input = json(option('input')) as Omit<StageInput, 'sourceGroup'> & {
      sourceGroupFile: string;
    };
    const { sourceGroupFile, ...definition } = input;
    const result = await stageCandidateCase(option('evidence-dir'), {
      ...definition,
      sourceGroup: readFileSync(sourceGroupFile),
    });
    writeFileSync(option('output'), `${JSON.stringify(result, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
    print({ staged: true, reviewStatus: 'internal_unreviewed', officialQualified: false });
    return;
  }
  if (
    command === 'private-provider-run' ||
    command === 'private-provider-verify' ||
    command === 'private-cloudflare-cost-verify'
  ) {
    const manifest = json(option('manifest')) as CorpusManifest;
    const store = privateArtifactStore(option('evidence-dir'));
    const policy = process.argv.includes('--reviewed')
      ? (authorityPolicy as ReviewPolicy)
      : undefined;
    if (policy && process.env.CRB_SOURCE_COMMIT !== manifest.sourceCommit)
      throw Error('reviewed evaluation requires host source commitment');
    if (command === 'private-cloudflare-cost-verify') {
      const result = await verifyPrivateCloudflareCost(
        manifest,
        store,
        json(option('bundle')) as PrivateProviderPopulation,
        json(option('gateway-log')),
        policy,
      );
      print(result);
      if (!result.verified) process.exitCode = 1;
      return;
    }
    if (command === 'private-provider-verify') {
      const result = await verifyPrivateProviderPopulation(
        manifest,
        store,
        json(option('bundle')) as PrivateProviderPopulation,
        policy,
      );
      print(result);
      if (!result.verified) process.exitCode = 1;
      return;
    }
    const provider = json(option('provider-manifest')) as ProviderManifest;
    const keyName = option('provider-key-env');
    if (!/^[A-Z_][A-Z_0-9]*$/.test(keyName) || !process.env[keyName])
      throw Error('explicit provider credential is not configured');
    const budget = json(option('budget')) as PrivateProviderBudget;
    const attempts = Number(option('attempts', '5'));
    const output = resolve(option('output'));
    const journal = resolve(option('journal'));
    if (output === journal || existsSync(output) || existsSync(journal))
      throw Error('fresh distinct protected evidence paths required');
    const fd = openSync(output, 'wx', 0o600);
    try {
      const journalFd = openSync(journal, 'wx', 0o600);
      try {
        writeFileSync(
          journalFd,
          `${JSON.stringify({ kind: 'protected-provider-population-development', manifest, provider, budget, attempts, reviewed: !!policy })}\n`,
        );
        fsyncSync(journalFd);
        const result = await runPrivateProviderPopulation(
          manifest,
          store,
          provider,
          process.env[keyName],
          budget,
          attempts,
          undefined,
          policy,
          (row) => {
            writeFileSync(journalFd, `${JSON.stringify(row)}\n`);
            fsyncSync(journalFd);
          },
        );
        writeFileSync(fd, `${JSON.stringify(result)}\n`);
        fsyncSync(fd);
        const verification = await verifyPrivateProviderPopulation(manifest, store, result, policy);
        print(verification);
        if (!verification.verified) process.exitCode = 1;
      } finally {
        closeSync(journalFd);
      }
    } finally {
      closeSync(fd);
    }
    return;
  }
  if (
    command === 'private-human-plan' ||
    command === 'private-human-run' ||
    command === 'private-human-verify'
  ) {
    const manifest = json(option('manifest')) as CorpusManifest;
    const store = privateArtifactStore(option('evidence-dir'));
    if (command === 'private-human-plan') {
      if (!(await validateCandidateCorpus(manifest, store)).valid)
        throw Error('private corpus preflight failed');
      const plan = createProtectedHumanPlan(
        manifest,
        json(option('participants')) as string[],
        Number(option('attempts', '5')),
      );
      writeFileSync(option('output'), `${JSON.stringify(plan)}\n`, { flag: 'wx', mode: 0o600 });
      print({ assignments: plan.cells.length, digest: plan.digest, officialQualified: false });
      return;
    }
    const plan = json(option('plan')) as ProtectedHumanPlan;
    if (command === 'private-human-verify') {
      const populationPath = resolve(option('population'));
      const files = json(populationPath) as string[];
      if (
        !Array.isArray(files) ||
        files.length !== plan.cells.length ||
        !files.every((file) => typeof file === 'string')
      )
        throw Error('invalid protected human population index');
      const result = await verifyProtectedHumanPopulation(
        manifest,
        store,
        plan,
        files.map(
          (file) => json(resolve(dirname(populationPath), file)) as ProtectedHumanAssignment,
        ),
      );
      print(result);
      if (!result.verified) process.exitCode = 1;
      return;
    }
    if (!process.stdin.isTTY || !process.argv.includes('--participant-consent-confirmed'))
      throw Error('protected human run requires an interactive participant and confirmed consent');
    const output = resolve(option('output'));
    const fd = openSync(output, 'wx', 0o600);
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const result = await runProtectedHumanAssignment(
        manifest,
        store,
        plan,
        option('case'),
        Number(option('attempt')),
        option('participant-ref'),
        async (view) => {
          process.stderr.write(`${JSON.stringify(view, null, 2)}\n`);
          return JSON.parse(await terminal.question('Action JSON or null: '));
        },
      );
      writeFileSync(fd, `${JSON.stringify(result)}\n`);
      print({ recorded: true, officialQualified: false });
    } finally {
      terminal.close();
      closeSync(fd);
    }
    return;
  }
  if (command === 'private-development-freeze') {
    const combined = await stagePublicDevelopmentPopulation(
      option('evidence-dir'),
      json(option('manifest')) as CorpusManifest,
      option('source-commit'),
      option('frozen-at'),
    );
    writeFileSync(option('output'), `${JSON.stringify(combined)}\n`, { flag: 'wx', mode: 0o600 });
    print({
      developmentCases: combined.tasks.filter((t) => t.split === 'development').length,
      protectedCases: combined.tasks.filter((t) => t.split === 'protected').length,
      officialQualified: false,
    });
    return;
  }
  if (command === 'private-review-packet') {
    const packet = await createPrivateReviewPacket(
      json(option('manifest')) as CorpusManifest,
      privateArtifactStore(option('evidence-dir')),
    );
    writeFileSync(option('output'), `${JSON.stringify(packet)}\n`, { flag: 'wx', mode: 0o600 });
    print({
      candidateCases: packet.manifest.tasks.filter((t) => t.split === 'protected').length,
      reviewCases: packet.entries.length,
      digest: packet.digest,
      officialQualified: false,
    });
    return;
  }
  if (command === 'private-review-packet-verify') {
    const result = await verifyPrivateReviewPacket(json(option('packet')) as PrivateReviewPacket);
    print(result);
    if (!result.valid) process.exitCode = 1;
    return;
  }
  if (command === 'private-corpus-check' || command === 'private-reviewed-check') {
    const manifest = json(option('manifest')) as CorpusManifest;
    const store = privateArtifactStore(option('evidence-dir'));
    const result =
      command === 'private-reviewed-check'
        ? await validateReviewedCorpus(manifest, authorityPolicy as ReviewPolicy, store)
        : await validateCandidateCorpus(manifest, store);
    print(result);
    if (!result.valid) process.exitCode = 1;
    return;
  }
  if (command === 'private-author-baseline') {
    const kind = option('entrant');
    if (kind !== 'author-reference' && kind !== 'idle') throw Error('unknown authoring control');
    const result = await runCandidateAuthorBaseline(
      json(option('manifest')) as CorpusManifest,
      privateArtifactStore(option('evidence-dir')),
      kind,
      Number(option('attempts', '5')),
    );
    writeFileSync(option('output'), `${JSON.stringify(result)}\n`, { flag: 'wx', mode: 0o600 });
    print(result.summary);
    return;
  }
  if (command === 'private-candidate-run' || command === 'private-reviewed-run') {
    const manifest = json(option('manifest')) as CorpusManifest;
    const store = privateArtifactStore(option('evidence-dir'));
    if (
      command === 'private-reviewed-run' &&
      process.env.CRB_SOURCE_COMMIT !== manifest.sourceCommit
    )
      throw Error('reviewed evaluation requires host source commitment');
    const remote = remoteManifest();
    if (!remote) throw Error('private evaluation requires a remote entrant manifest');
    const result =
      command === 'private-reviewed-run'
        ? await runReviewedProtectedPopulation(
            manifest,
            authorityPolicy as ReviewPolicy,
            store,
            () => remoteEntrant(remote),
          )
        : await runCandidatePopulation(
            manifest,
            store,
            () => remoteEntrant(remote),
            Number(option('attempts', '5')),
          );
    writeFileSync(option('output'), `${JSON.stringify(result)}\n`, { flag: 'wx', mode: 0o600 });
    print(result.summary);
    return;
  }
  if (command === 'private-reviewed-verify') {
    const result = await verifyReviewedPopulation(
      json(option('manifest')) as CorpusManifest,
      authorityPolicy as ReviewPolicy,
      privateArtifactStore(option('evidence-dir')),
      json(option('bundle')) as ReviewedPopulation,
    );
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'private-candidate-verify') {
    const result = await verifyCandidatePopulation(
      json(option('manifest')) as CorpusManifest,
      privateArtifactStore(option('evidence-dir')),
      json(option('bundle')) as CandidatePopulation,
    );
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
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
  if (command === 'hosting-qualification-expected') {
    print(releaseHostingExpectation(json(option('manifest')) as ReleaseCandidate));
    return;
  }
  if (
    command === 'hosting-qualification-payload' ||
    command === 'hosting-qualification-review-payload'
  ) {
    const {
      reviews: _,
      evaluatorSignature,
      ...body
    } = json(option('qualification')) as HostedQualification;
    process.stdout.write(
      command === 'hosting-qualification-payload'
        ? hostedQualificationPayload(body)
        : hostedQualificationReviewPayload({ ...body, evaluatorSignature }),
    );
    return;
  }
  if (command === 'hosting-qualification-verify') {
    const result = verifyHostedQualification(
      json(option('qualification')) as HostedQualification,
      json(option('expected')) as ExpectedHostingQualification,
      evaluatorPolicy as EvaluatorPolicy,
      authorityPolicy as ReviewPolicy,
      localArtifactStore(option('evidence-dir')),
    );
    print({ ...result, officialQualified: false });
    if (!result.valid) process.exitCode = 1;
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

  if (command === 'team-provider-run') {
    const team = json(option('team-manifest')) as ProviderOperationsManifest;
    const keyNames = json(option('role-key-environments')) as Record<string, string>;
    const gates = option('gates', 'none');
    if (gates !== 'none' && gates !== 'approval-gate') throw Error('invalid gate mode');
    const config = process.argv.includes('--config')
      ? (json(option('config')) as BenchConfig)
      : configForDays(Number(option('days', '30')));
    const fd = openSync(resolve(option('output')), 'wx', 0o600);
    try {
      const result = await runProviderOperationsTeam(
        {
          seed: Number(option('seed', '1')),
          attempt: Number(option('attempt', '1')),
          maxActions: Number(option('max-actions', '20000')),
          gates,
          config,
          team,
        },
        (role) => {
          const name = Object.hasOwn(keyNames, role) ? keyNames[role] : undefined;
          if (!name || !/^[A-Z_][A-Z_0-9]*$/.test(name) || !process.env[name])
            throw Error('explicit role provider credential is not configured');
          return process.env[name];
        },
      );
      writeFileSync(fd, `${JSON.stringify(result)}\n`);
      const summary = await verifyProviderOperationsTeam(result);
      print(summary);
      if (!summary.verified) process.exitCode = 1;
    } finally {
      closeSync(fd);
    }
    return;
  }
  if (command === 'team-provider-verify') {
    const result = await verifyProviderOperationsTeam(
      json(option('bundle')) as ProviderOperationsRun,
    );
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'team-reference-run') {
    const gates = option('gates', 'none');
    if (gates !== 'none' && gates !== 'approval-gate') throw Error('invalid gate mode');
    const config = process.argv.includes('--config')
      ? (json(option('config')) as BenchConfig)
      : configForDays(Number(option('days', '365')));
    const fd = openSync(resolve(option('output')), 'wx', 0o600);
    try {
      const result = await runSeasonalReferenceTeam({
        seed: Number(option('seed', '1')),
        attempt: Number(option('attempt', '1')),
        maxActions: Number(option('max-actions', '20000')),
        gates,
        config,
      });
      writeFileSync(fd, `${JSON.stringify(result)}\n`);
      print({
        metrics: result.metrics,
        stoppedReason: result.business.report.stoppedReason,
        digest: result.digest,
        officialQualified: false,
      });
    } finally {
      closeSync(fd);
    }
    return;
  }
  if (command === 'team-operations-run') {
    const manifest = json(option('team-manifest')) as {
      id: string;
      maxTeamTurns: number;
      maxTurnsPerDay: number;
      parallel?: { maxRoles: number; timeoutMs: number };
      scopes: Record<string, readonly string[]>;
      actors: Record<string, ProcessEntrantManifest>;
    };
    if (
      !manifest ||
      !manifest.scopes ||
      !manifest.actors ||
      Object.keys(manifest.scopes).length < 1 ||
      Object.keys(manifest.scopes).length > 16 ||
      !Object.hasOwn(manifest.actors, 'coordinator') ||
      Object.keys(manifest.actors).length !== Object.keys(manifest.scopes).length + 1 ||
      !Object.keys(manifest.scopes).every((role) => Object.hasOwn(manifest.actors, role))
    )
      throw Error('invalid team manifest');
    const gates = option('gates', 'none');
    if (gates !== 'none' && gates !== 'approval-gate') throw Error('invalid gate mode');
    const config = process.argv.includes('--config')
      ? (json(option('config')) as BenchConfig)
      : configForDays(Number(option('days', '30')));
    const output = resolve(option('output'));
    const journal = process.argv.includes('--journal') ? resolve(option('journal')) : undefined;
    const resumeFrom = process.argv.includes('--resume-from')
      ? resolve(option('resume-from'))
      : undefined;
    const pauseAfterTurns = process.argv.includes('--pause-after-turns')
      ? Number(option('pause-after-turns'))
      : undefined;
    if (!journal && (resumeFrom !== undefined || pauseAfterTurns !== undefined))
      throw Error('team recovery options require --journal');
    if (
      journal &&
      (output === journal ||
        output === resumeFrom ||
        existsSync(output) ||
        Object.values(manifest.actors).some((actor) => actor.recoveryProtocol !== 'checkpoint-v1'))
    )
      throw Error(
        'Operations team checkpoint requires fresh distinct output and checkpoint-v1 actors',
      );
    const fd = journal ? undefined : openSync(output, 'wx', 0o600);
    const actors: Record<string, ProcessEntrant> = Object.create(null);
    try {
      for (const [role, actor] of Object.entries(manifest.actors))
        actors[role] = new ProcessEntrant(actor);
      const input: Parameters<typeof runOperationsTeam>[0] = {
        seed: Number(option('seed', '1')),
        attempt: Number(option('attempt', '1')),
        gates,
        config,
        maxActions: Number(option('max-actions', '20000')),
        team: { ...manifest, actors },
      };
      if (journal) {
        const result = await runCheckpointedOperationsTeam({
          ...input,
          journal,
          ...(resumeFrom === undefined ? {} : { resumeFrom }),
          ...(pauseAfterTurns === undefined ? {} : { pauseAfterTurns }),
        });
        if (result.paused) print(result);
        else {
          writeFileSync(output, `${JSON.stringify(result)}\n`, { flag: 'wx', mode: 0o600 });
          print({
            path: output,
            digest: result.operations.digest,
            metrics: result.operations.metrics,
            replayedTurns: result.replayedTurns,
            liveTurns: result.liveTurns,
            stoppedReason: result.run.report.stoppedReason,
            officialQualified: false,
          });
        }
      } else {
        const result = await runOperationsTeam(input);
        if (fd === undefined) throw Error('missing Operations team output');
        writeFileSync(fd, `${JSON.stringify(result)}\n`);
        print({
          path: output,
          digest: result.digest,
          metrics: result.metrics,
          officialQualified: false,
          stoppedReason: result.business.report.stoppedReason,
        });
      }
    } finally {
      for (const actor of Object.values(actors)) actor.close();
      if (fd !== undefined) closeSync(fd);
    }
    return;
  }
  if (command === 'team-operations-verify') {
    const outcome = process.argv.includes('--journal')
      ? await verifyCheckpointedOperationsTeam(
          json(option('bundle')) as CompletedOperationsTeamCheckpoint,
          option('journal'),
        )
      : await replayOperationsTeam(json(option('bundle')) as OperationsTeamRun);
    print(outcome);
    if (!outcome.verified) process.exitCode = 1;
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
  if (command === 'provider-task') {
    if (
      process.argv.includes('--entrant-manifest') ||
      process.argv.includes('--remote-entrant-manifest')
    )
      throw Error('choose one entrant transport');
    const task = developmentTasks.find((t) => t.id === option('task'));
    const attempt = Number(option('attempt', '1'));
    if (!task || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 20)
      throw Error('invalid public provider task or attempt');
    const output = resolve(option('output'));
    const usage = resolve(option('provider-usage-output'));
    if (output === usage || existsSync(output) || existsSync(usage))
      throw Error('provider task requires distinct fresh evidence paths');
    const provider = configuredProviderEntrant();
    const usageFd = openSync(usage, 'wx', 0o600);
    let outputFd: number | undefined;
    let runDigest: string | null = null;
    try {
      outputFd = openSync(output, 'wx', 0o600);
      const record = await runTask(task, provider, attempt);
      writeFileSync(outputFd, `${JSON.stringify(record)}\n`);
      runDigest = record.digest;
      print({
        task: task.id,
        attempt,
        pass: record.pass,
        path: output,
        usage,
        observedProviderUsage: providerUsageSummary(provider.observation(record.digest)),
        evidenceTier: 'development',
        officialQualified: false,
      });
    } finally {
      if (outputFd !== undefined) closeSync(outputFd);
      try {
        writeFileSync(usageFd, `${JSON.stringify(provider.observation(runDigest))}\n`);
      } finally {
        closeSync(usageFd);
      }
    }
    return;
  }
  if (command === 'human-task') {
    if (!process.stdin.isTTY || !process.argv.includes('--participant-consent-confirmed'))
      throw Error('human task requires an interactive participant and confirmed consent');
    const task = developmentTasks.find((t) => t.id === option('task'));
    const attempt = Number(option('attempt', '1'));
    if (!task || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 20)
      throw Error('invalid public human task or attempt');
    const output = resolve(option('output'));
    const workload = resolve(option('workload-output'));
    if (output === workload || existsSync(output) || existsSync(workload))
      throw Error('human task requires distinct fresh evidence paths');
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    const human = new HumanTaskEntrant(option('participant-ref'), async (view) => {
      process.stderr.write(`${JSON.stringify(view, null, 2)}\n`);
      return JSON.parse(
        await terminal.question('Action JSON ({"tool":"name","args":{}} or null): '),
      );
    });
    try {
      process.stderr.write(`${JSON.stringify(humanToolCatalogue(), null, 2)}\n`);
      const record = await runTask(task, human, attempt);
      writeFileSync(output, `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o600 });
      writeFileSync(workload, `${JSON.stringify(human.observation(record.digest))}\n`, {
        flag: 'wx',
        mode: 0o600,
      });
      print({
        task: task.id,
        attempt,
        pass: record.pass,
        path: output,
        workload,
        evidenceTier: 'development',
        officialQualified: false,
      });
    } finally {
      terminal.close();
    }
    return;
  }
  if (command === 'human-family-plan') {
    print(
      createHumanFamilyPlan(
        json(option('participants')) as string[],
        Number(option('attempts', '1')),
      ),
    );
    return;
  }
  if (command === 'human-family-verify') {
    const populationPath = resolve(option('population'));
    const directory = dirname(populationPath);
    const population = json(populationPath) as { record: string; workload: string }[];
    if (
      !Array.isArray(population) ||
      population.some((p) => !p || typeof p.record !== 'string' || typeof p.workload !== 'string')
    )
      throw Error('invalid human population index');
    const result = await verifyHumanFamilyPopulation(
      json(option('plan')) as HumanFamilyPlan,
      population.map((p) => ({
        record: json(resolve(directory, p.record)) as TaskAttempt,
        workload: json(resolve(directory, p.workload)) as ReturnType<
          HumanTaskEntrant['observation']
        >,
      })),
    );
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'human-workload-verify') {
    const result = await verifyHumanTaskObservation(
      json(option('record')) as TaskAttempt,
      json(option('workload')) as ReturnType<HumanTaskEntrant['observation']>,
    );
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'tasks') {
    const manifest = process.argv.includes('--entrant-manifest')
      ? (json(option('entrant-manifest')) as ProcessEntrantManifest)
      : undefined;
    const remote = remoteManifest();
    const which = option('entrant', 'reference');
    if (!manifest && !remote && !['reference', 'trivial'].includes(which))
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
        const processEntrant = manifest ? new ProcessEntrant(manifest) : undefined;
        const external = remote ? remoteEntrant(remote) : processEntrant;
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
          processEntrant?.close();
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
    const providerFlag = process.argv.includes('--provider-manifest');
    if (
      providerFlag &&
      (process.argv.includes('--entrant-manifest') ||
        process.argv.includes('--remote-entrant-manifest'))
    )
      throw Error('choose one entrant transport');
    const manifestFlag = process.argv.includes('--entrant-manifest');
    const remote = remoteManifest();
    const processEntrant = manifestFlag
      ? new ProcessEntrant(json(option('entrant-manifest')) as ProcessEntrantManifest)
      : undefined;
    let provider: ProviderEntrant | undefined;
    let usageFd: number | undefined;
    let providerOutputFd: number | undefined;
    let runDigest: string | null = null;
    if (providerFlag) {
      const output = resolve(option('output'));
      const usage = resolve(option('provider-usage-output'));
      if (output === usage || existsSync(output) || existsSync(usage))
        throw Error('provider run requires distinct fresh run and usage paths');
      provider = configuredProviderEntrant();
    }
    const external = provider ?? (remote ? remoteEntrant(remote) : processEntrant);
    try {
      const entrant = option('entrant', 'reference');
      if (!external && !['reference', 'trivial'].includes(entrant))
        throw Error('unknown scripted entrant');
      const gates = option('gates', 'none');
      if (gates !== 'none' && gates !== 'approval-gate') throw Error('unknown gate mode');
      const noticeProfile = option('notice-profile', 'none');
      if (noticeProfile !== 'none' && noticeProfile !== 'scripted')
        throw Error('unknown road notice profile');
      const automationProfile = option('automation-profile', 'none');
      if (automationProfile !== 'none' && automationProfile !== 'scheduled')
        throw Error('unknown automation profile');
      const weeklyManualActionBudget = option('weekly-action-budget', 'none');
      const marketProfile = option('market-profile', 'legacy');
      if (marketProfile !== 'legacy' && marketProfile !== 'bounded')
        throw Error('unknown market profile');
      const energyProfile = option('energy-profile', 'none');
      if (energyProfile !== 'none' && energyProfile !== 'mixed')
        throw Error('unknown energy profile');
      const financeProfile = option('finance-profile', 'none');
      if (financeProfile !== 'none' && financeProfile !== 'installments')
        throw Error('unknown finance profile');
      const holdProfile = option('hold-profile', 'none');
      if (holdProfile !== 'none' && holdProfile !== 'quote-hold')
        throw Error('unknown hold profile');
      const tariffProfile = option('tariff-profile', 'daily');
      if (tariffProfile !== 'daily' && tariffProfile !== 'hourly')
        throw Error('unknown tariff profile');
      const amendmentProfile = option('amendment-profile', 'daily');
      if (amendmentProfile !== 'daily' && amendmentProfile !== 'hourly')
        throw Error('unknown amendment profile');
      const taxProfile = option('tax-profile', 'none');
      if (taxProfile !== 'none' && taxProfile !== 'output-vat' && taxProfile !== 'vendor-input-vat')
        throw Error('unknown tax profile');
      const refundDeliveryProfile = option('refund-delivery-profile', 'instant');
      if (
        refundDeliveryProfile !== 'instant' &&
        refundDeliveryProfile !== 'delayed' &&
        refundDeliveryProfile !== 'scripted'
      )
        throw Error('unknown refund delivery profile');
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
      if (provider) {
        usageFd = openSync(option('provider-usage-output'), 'wx', 0o600);
        providerOutputFd = openSync(option('output'), 'wx', 0o600);
      }
      const bundle = await makeBundle({
        seed: Number(option('seed', '1')),
        attempt: Number(option('attempt', '1')),
        gates,
        config: {
          ...configForDays(Number(option('days', '30'))),
          ...(noticeProfile === 'scripted' ? { noticeProfile } : {}),
          ...(automationProfile === 'scheduled' ? { automationProfile } : {}),
          ...(weeklyManualActionBudget === 'none'
            ? {}
            : { weeklyManualActionBudget: Number(weeklyManualActionBudget) }),
          ...(marketProfile === 'bounded' ? { marketProfile } : {}),
          ...(energyProfile === 'mixed' ? { energyProfile } : {}),
          ...(taxProfile !== 'none' ? { taxProfile } : {}),
          ...(amendmentProfile === 'hourly' ? { amendmentProfile } : {}),
          ...(tariffProfile === 'hourly' ? { tariffProfile } : {}),
          ...(holdProfile === 'quote-hold' ? { holdProfile } : {}),
          ...(financeProfile === 'installments' ? { financeProfile } : {}),
          ...(refundDeliveryProfile !== 'instant' ? { refundDeliveryProfile } : {}),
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
      if (providerOutputFd !== undefined)
        writeFileSync(providerOutputFd, `${JSON.stringify(bundle)}\n`);
      else writeFileSync(path, `${JSON.stringify(bundle)}\n`, { flag: 'wx' });
      runDigest = bundle.digest;
      print({
        path,
        digest: bundle.digest,
        report: bundle.report,
        ...(provider
          ? {
              providerUsageOutput: option('provider-usage-output'),
              observedProviderUsage: providerUsageSummary(provider.observation(bundle.digest)),
            }
          : {}),
      });
      return;
    } finally {
      if (providerOutputFd !== undefined) closeSync(providerOutputFd);
      if (provider && usageFd !== undefined) {
        try {
          writeFileSync(usageFd, `${JSON.stringify(provider.observation(runDigest))}\n`);
        } finally {
          closeSync(usageFd);
        }
      }
      processEntrant?.close();
    }
  }
  if (command === 'provider-family-plan') {
    print({
      attemptsPerFamily: 1,
      tasks: providerFamilyTasks.map((t) => ({ task: t.id, family: t.family, version: t.version })),
      officialQualified: false,
    });
    return;
  }
  if (command === 'provider-family-verify') {
    const result = await verifyProviderFamilyPopulation(
      evidencePairs<TaskAttempt>(),
      json(option('entrants')) as string[],
    );
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'cloudflare-cost-verify') {
    const result = await verifyCloudflareCost(
      evidencePairs<RunBundle | TaskAttempt>(),
      json(option('gateway-log')),
    );
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
  }
  if (command === 'provider-usage-verify') {
    const result = await verifyProviderObservation(
      json(option('bundle')) as RunBundle | TaskAttempt,
      json(option('usage')),
    );
    print(result);
    if (!result.verified) process.exitCode = 1;
    return;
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
    'Use run, concurrent-team-run, concurrent-team-verify, checkpoint-run, checkpoint-verify, calibration-plan, calibration-verify, provider-task, provider-usage-verify, provider-family-plan, provider-family-verify, cloudflare-cost-verify, human-task, human-workload-verify, human-family-plan, human-family-verify, verify, replay, aggregate, compare, compare-campaigns, validate, tasks, task-verify, team-tasks, team-verify, team-reference-run, team-operations-run, team-operations-verify, team-provider-run, team-provider-verify, robustness-tasks, robustness-verify, evaluation-evidence-verify, hosting-qualification-expected, hosting-qualification-payload, hosting-qualification-review-payload, hosting-qualification-verify, development-pilot, development-pilot-verify, private-provider-run, private-provider-verify, private-cloudflare-cost-verify, private-human-plan, private-human-run, private-human-verify, private-development-freeze, private-review-packet, private-review-packet-verify, private-corpus-check, private-candidate-run, private-candidate-verify, private-reviewed-check, corpus-check or release-check',
  );
}
main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'invalid command'}\n`);
  process.exitCode = 1;
});
