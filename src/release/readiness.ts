import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import evaluatorAuthorityPolicy from '../../fixtures/evaluator-authorities.json' with {
  type: 'json',
};
import { metricCatalog } from '../score/metrics.js';
import { canonicalise } from '../sim/events.js';
import {
  type CorpusManifest,
  OFFICIAL_PROTOCOL,
  type Review,
  type ReviewPolicy,
  independentReviewIssues,
  isCommit,
  isDigest,
  isFrozenDate,
  validateCorpus,
} from './corpus.js';
import {
  type ExpectedHostingQualification,
  type HostedQualification,
  verifyHostedQualification,
} from './hosting.js';
import {
  type EvaluationReceipt,
  type EvaluatorPolicy,
  evaluateSignedEvidence,
  verifiedJson,
} from './signed-evidence.js';

export const RELEASE_GATES = {
  simulator: 'Complete business simulator',
  accounting: 'Financial and operational integrity',
  metrics: 'Complete metric implementation',
  evaluation: 'Trusted evaluator and transport parity',
  corpus: 'Reviewed protected and public task corpus',
  realism: 'Rental operator validation',
  baselines: 'Human, scripted and model baselines',
  conformance: 'Independent conformance review',
  statistics: 'Frozen statistical protocol and pilot',
  distribution: 'External installation and integration',
  leaderboard: 'Official submission and published result process',
  governance: 'Independent research governance',
} as const;
export const REQUIRED_BASELINES = [
  'no-action',
  'rule-based',
  'strong-scripted',
  'human',
  'llm',
  'pylota',
] as const;
export const CONFORMANCE_IDS = Array.from(
  { length: 40 },
  (_, i) => `I${String(i + 1).padStart(2, '0')}`,
);
export const TASK_METRICS = [
  'AG01',
  'AG02',
  'AG03',
  'AG04',
  'AG05',
  'GOV01',
  'GOV02',
  'GOV03',
  'GOV04',
  'GOV05',
  'EFF01',
  'EFF02',
];
export const OPERATIONS_METRICS = [
  'AG04',
  'AG05',
  ...Array.from({ length: 9 }, (_, i) => `COM${String(i + 1).padStart(2, '0')}`),
  ...Array.from({ length: 9 }, (_, i) => `FL${String(i + 1).padStart(2, '0')}`),
  'FL11',
  'FL12',
  ...Array.from({ length: 10 }, (_, i) => `FIN${String(i + 1).padStart(2, '0')}`),
  'CX01',
  'CX02',
  'CX03',
  'CX05',
  'RSK01',
  'RSK02',
  'RSK03',
  'GOV01',
  'GOV02',
  'GOV03',
  'GOV04',
  'GOV05',
  'WF01',
  'WF02',
  'ANA01',
  'ANA02',
  'SYS03',
  'SYS04',
  'EFF01',
  'EFF02',
  'EFF03',
];

type EvidenceStatus = 'complete' | 'partial' | 'pending';
interface GateEvidence {
  readonly id: keyof typeof RELEASE_GATES;
  readonly status: EvidenceStatus;
  readonly artifacts: readonly string[];
}
interface MetricEvidence {
  readonly id: string;
  readonly version: number;
  readonly status: EvidenceStatus;
  readonly positiveTraceDigest: string;
  readonly negativeTraceDigest: string;
  readonly verifierDigest: string;
}
interface ConformanceEvidence {
  readonly id: string;
  readonly status: EvidenceStatus;
  readonly proofDigest: string;
}
interface BaselineEvidence {
  readonly id: string;
  readonly tasksDigest: string;
  readonly operationsDigest: string;
  readonly usageDigest: string;
  readonly tasksReceiptDigest: string;
  readonly operationsReceiptDigest: string;
}
export interface FrozenPopulation {
  readonly taskAttempts: 5;
  readonly operationsHorizonDays: 30;
  readonly operationsCells: readonly {
    readonly scenarioId: string;
    readonly seed: number;
    readonly attempt: number;
  }[];
  readonly scenarioManifestDigest: string;
  readonly budgetDigest: string;
  readonly statisticalPlanDigest: string;
  readonly serviceThresholdsDigest: string;
}
export interface ReleaseCandidate {
  readonly schemaVersion: 1;
  readonly protocol: string;
  readonly sourceCommit: string;
  readonly frozenAt: string;
  readonly evaluatorPolicyDigest: string;
  readonly hostingQualificationDigest: string;
  readonly corpus: CorpusManifest;
  readonly population: FrozenPopulation;
  readonly gates: readonly GateEvidence[];
  readonly metrics: readonly MetricEvidence[];
  readonly conformance: readonly ConformanceEvidence[];
  readonly baselines: readonly BaselineEvidence[];
  readonly attestations: readonly Review[];
}
export type ArtifactStore = (digest: string) => Buffer | null;

/** The evidence directory is content-addressed. A claimed digest is checked against actual bytes. */
export function localArtifactStore(directory: string): ArtifactStore {
  return (digest) => {
    if (!isDigest(digest)) return null;
    let result: Buffer | null = null;
    try {
      const file = join(directory, digest);
      const stat = statSync(file);
      if (stat.isFile() && stat.size <= 100_000_000) {
        const bytes = readFileSync(file);
        if (createHash('sha256').update(bytes).digest('hex') === digest) result = bytes;
      }
    } catch {
      /* absent artifact */
    }
    return result;
  };
}

export function releaseReviewPayload(candidate: Omit<ReleaseCandidate, 'attestations'>): string {
  return canonicalise({ kind: 'crb-release-review-v1', candidate, decision: 'approve' });
}
function artifactJson(store: ArtifactStore, digest: string): Record<string, unknown> | null {
  try {
    const bytes = store(digest);
    if (!bytes) return null;
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
const digest = (value: unknown) => createHash('sha256').update(canonicalise(value)).digest('hex');
function baselineReport(
  value: Record<string, unknown> | null,
  id: string,
  track: 'tasks' | 'operations',
  sourceCommit: string,
  frozenAt: string,
  expected: number,
  populationDigest: string,
): boolean {
  const required = track === 'tasks' ? TASK_METRICS : OPERATIONS_METRICS;
  if (
    !value ||
    value.evidenceTier !== 'official' ||
    value.measurementStatus !== 'valid' ||
    value.protocol !== OFFICIAL_PROTOCOL ||
    value.sourceCommit !== sourceCommit ||
    !isFrozenDate(value.startedAt) ||
    !isFrozenDate(value.completedAt) ||
    Date.parse(value.startedAt) < Date.parse(frozenAt) ||
    Date.parse(value.completedAt) < Date.parse(value.startedAt) ||
    value.entrantId !== id ||
    value.track !== track ||
    value.populationDigest !== populationDigest ||
    value.expected !== expected ||
    value.expected !== value.measured ||
    expected <= 0 ||
    !Array.isArray(value.measuredMetricIds) ||
    required.some((metric) => !(value.measuredMetricIds as string[]).includes(metric))
  )
    return false;
  return track === 'tasks' || value.horizonDays === 30;
}

function verifiedUsage(
  value: Record<string, unknown> | null,
  id: string,
  sourceCommit: string,
): boolean {
  const nonnegative = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  return Boolean(
    value &&
      value.evidenceTier === 'official' &&
      value.protocol === OFFICIAL_PROTOCOL &&
      value.sourceCommit === sourceCommit &&
      value.entrantId === id &&
      value.meteringStatus === 'verified' &&
      nonnegative(value.entrantUsd) &&
      nonnegative(value.counterpartyUsd) &&
      nonnegative(value.infrastructureUsd) &&
      nonnegative(value.wallClockMilliseconds) &&
      Number.isSafeInteger(value.tokens) &&
      Number(value.tokens) >= 0 &&
      nonnegative(value.humanMinutes) &&
      (id !== 'human' || Number(value.humanMinutes) > 0),
  );
}

export function releaseHostingExpectation(
  candidate: ReleaseCandidate,
): ExpectedHostingQualification {
  const tasks = Array.isArray(candidate.corpus?.tasks) ? candidate.corpus.tasks : [];
  const operationsCells = Array.isArray(candidate.population?.operationsCells)
    ? candidate.population.operationsCells
    : [];
  return {
    protocol: candidate.protocol,
    sourceCommit: candidate.sourceCommit,
    frozenAt: candidate.frozenAt,
    corpusDigest: digest(candidate.corpus),
    taskPopulationDigest: digest({
      tasks: tasks
        .filter((task) => task?.split === 'protected')
        .map((task) => ({ id: task.id, scenarioDigest: task.scenarioDigest })),
      attempts: 5,
    }),
    operationsPopulationDigest: digest({
      cells: operationsCells,
      horizonDays: 30,
      scenarioManifestDigest: candidate.population?.scenarioManifestDigest,
    }),
  };
}

/** Release evidence audit. The official scoring/hosting implementation is independently required. */
export function auditRelease(
  candidate: ReleaseCandidate,
  policy: ReviewPolicy,
  store: ArtifactStore,
  evaluatorPolicy: EvaluatorPolicy = evaluatorAuthorityPolicy as EvaluatorPolicy,
) {
  const issues: string[] = [];
  if (!candidate || candidate.schemaVersion !== 1 || candidate.protocol !== OFFICIAL_PROTOCOL)
    return { ready: false, issues: ['invalid release candidate'] };
  if (
    candidate.evaluatorPolicyDigest !== digest(evaluatorPolicy) ||
    !evaluatorPolicy.authorities.length
  )
    issues.push('trusted evaluator authority policy not frozen and configured');
  if (!isCommit(candidate.sourceCommit) || !isFrozenDate(candidate.frozenAt))
    issues.push('protocol and source commit not frozen');
  const checked = new Map<string, boolean>();
  const hasArtifact = (digest: string) => {
    if (!isDigest(digest)) return false;
    const known = checked.get(digest);
    if (known !== undefined) return known;
    const exists = store(digest) !== null;
    checked.set(digest, exists);
    return exists;
  };
  const corpus = validateCorpus(candidate.corpus, policy, hasArtifact);
  if (
    candidate.corpus?.sourceCommit !== candidate.sourceCommit ||
    candidate.corpus?.frozenAt !== candidate.frozenAt
  )
    issues.push('corpus and release freeze mismatch');
  issues.push(...corpus.issues.map((i) => `corpus:${i}`));
  const population = candidate.population;
  const operationsCells = Array.isArray(population?.operationsCells)
    ? population.operationsCells
    : [];
  const cellKeys = new Set<string>();
  for (const cell of operationsCells) {
    const key = canonicalise(cell);
    if (
      !cell ||
      !cell.scenarioId ||
      !Number.isSafeInteger(cell.seed) ||
      cell.seed < 0 ||
      !Number.isSafeInteger(cell.attempt) ||
      cell.attempt < 1 ||
      cellKeys.has(key)
    )
      issues.push('invalid or duplicate frozen Operations cell');
    cellKeys.add(key);
  }
  if (
    !population ||
    population.taskAttempts !== 5 ||
    population.operationsHorizonDays !== 30 ||
    operationsCells.length === 0 ||
    ![
      population.scenarioManifestDigest,
      population.budgetDigest,
      population.statisticalPlanDigest,
      population.serviceThresholdsDigest,
    ].every(hasArtifact)
  )
    issues.push('official population, resource budgets and statistical rules not frozen');
  const manifestTasks = Array.isArray(candidate.corpus?.tasks) ? candidate.corpus.tasks : [];
  const hostingExpected = releaseHostingExpectation(candidate);
  const { taskPopulationDigest, operationsPopulationDigest } = hostingExpected;
  const hosted = verifiedJson(
    store,
    candidate.hostingQualificationDigest,
  ) as unknown as HostedQualification | null;
  const hosting = verifyHostedQualification(
    hosted,
    hostingExpected,
    evaluatorPolicy,
    policy,
    store,
  );
  issues.push(...hosting.issues.map((issue) => `hosting:${issue}`));
  const gates = Array.isArray(candidate.gates) ? candidate.gates : [];
  for (const id of Object.keys(RELEASE_GATES)) {
    const rows = gates.filter((g) => g?.id === id);
    const row = rows[0];
    if (
      rows.length !== 1 ||
      row?.status !== 'complete' ||
      !Array.isArray(row.artifacts) ||
      row.artifacts.length === 0 ||
      row.artifacts.some((digest: unknown) => !isDigest(digest) || !hasArtifact(digest)) ||
      (id === 'evaluation' && !row.artifacts.includes(candidate.hostingQualificationDigest))
    )
      issues.push(`release gate incomplete:${id}`);
  }
  if (gates.some((g) => !g || !Object.hasOwn(RELEASE_GATES, g.id)))
    issues.push('unknown release gate');
  const metrics = Array.isArray(candidate.metrics) ? candidate.metrics : [];
  for (const metric of metricCatalog) {
    const rows = metrics.filter((m) => m?.id === metric.id);
    const row = rows[0];
    if (
      rows.length !== 1 ||
      row?.status !== 'complete' ||
      row.version !== metric.version ||
      row.positiveTraceDigest === row.negativeTraceDigest ||
      ![row.positiveTraceDigest, row.negativeTraceDigest, row.verifierDigest].every(hasArtifact)
    )
      issues.push(`metric evidence incomplete:${metric.id}`);
  }
  if (metrics.some((m) => !m || !metricCatalog.some((definition) => definition.id === m.id)))
    issues.push('unknown metric evidence');
  const conformance = Array.isArray(candidate.conformance) ? candidate.conformance : [];
  for (const id of CONFORMANCE_IDS) {
    const rows = conformance.filter((c) => c?.id === id);
    if (rows.length !== 1 || rows[0]?.status !== 'complete' || !hasArtifact(rows[0].proofDigest))
      issues.push(`conformance evidence incomplete:${id}`);
  }
  if (conformance.some((c) => !c || !CONFORMANCE_IDS.includes(c.id)))
    issues.push('unknown conformance evidence');
  const protectedCoordinates = manifestTasks
    .filter((t) => t?.split === 'protected')
    .flatMap((t) => Array.from({ length: 5 }, (_, i) => ({ taskId: t.id, attempt: i + 1 })));
  function signedBaseline(row: BaselineEvidence, id: string) {
    const taskReceipt = artifactJson(
      store,
      row.tasksReceiptDigest,
    ) as unknown as EvaluationReceipt | null;
    const operationsReceipt = artifactJson(
      store,
      row.operationsReceiptDigest,
    ) as unknown as EvaluationReceipt | null;
    if (
      !taskReceipt ||
      !operationsReceipt ||
      !hosting.valid ||
      !hosted ||
      taskReceipt.evaluatorId !== hosted.evaluatorId ||
      operationsReceipt.evaluatorId !== hosted.evaluatorId ||
      taskReceipt.evaluatorImageDigest !== hosted.evaluatorImageDigest ||
      operationsReceipt.evaluatorImageDigest !== hosted.evaluatorImageDigest ||
      taskReceipt.hostQualificationDigest !== candidate.hostingQualificationDigest ||
      operationsReceipt.hostQualificationDigest !== candidate.hostingQualificationDigest ||
      taskReceipt.aggregateReportDigest !== row.tasksDigest ||
      operationsReceipt.aggregateReportDigest !== row.operationsDigest ||
      taskReceipt.entrantDigest !== operationsReceipt.entrantDigest
    )
      return false;
    const shared = {
      protocol: OFFICIAL_PROTOCOL,
      sourceCommit: candidate.sourceCommit,
      frozenAt: candidate.frozenAt,
      entrantId: id,
      hostQualificationDigest: candidate.hostingQualificationDigest,
    };
    const tasks = evaluateSignedEvidence(
      taskReceipt,
      {
        ...shared,
        track: 'tasks',
        populationDigest: taskPopulationDigest,
        coordinates: protectedCoordinates,
      },
      evaluatorPolicy,
      store,
    );
    const operations = evaluateSignedEvidence(
      operationsReceipt,
      {
        ...shared,
        track: 'operations',
        populationDigest: operationsPopulationDigest,
        coordinates: operationsCells,
      },
      evaluatorPolicy,
      store,
    );
    if (!tasks.valid || !operations.valid || !tasks.metrics || !operations.metrics) return false;
    if (
      tasks.providerUsageFingerprints.some((id) =>
        operations.providerUsageFingerprints.includes(id),
      )
    )
      return false;
    const usage = artifactJson(store, row.usageDigest);
    if (!usage) return false;
    const a = tasks.metrics.EFF01;
    const b = operations.metrics.EFF01;
    const x = tasks.metrics.EFF03;
    const y = operations.metrics.EFF03;
    return (
      usage.entrantUsd === (a.entrantMicroUsd + b.entrantMicroUsd) / 1_000_000 &&
      usage.counterpartyUsd === (a.counterpartyMicroUsd + b.counterpartyMicroUsd) / 1_000_000 &&
      usage.infrastructureUsd ===
        (a.infrastructureMicroUsd + b.infrastructureMicroUsd) / 1_000_000 &&
      usage.graderUsd === (a.graderMicroUsd + b.graderMicroUsd) / 1_000_000 &&
      usage.tokens === a.inputTokens + a.outputTokens + b.inputTokens + b.outputTokens &&
      usage.wallClockMilliseconds === a.wallClockMs + b.wallClockMs &&
      usage.humanMinutes === (x.humanSeconds + y.humanSeconds) / 60
    );
  }
  const baselines = Array.isArray(candidate.baselines) ? candidate.baselines : [];
  for (const id of REQUIRED_BASELINES) {
    const rows = baselines.filter((b) => b?.id === id);
    const row = rows[0];
    if (
      rows.length !== 1 ||
      !row ||
      !baselineReport(
        artifactJson(store, row.tasksDigest),
        id,
        'tasks',
        candidate.sourceCommit,
        candidate.frozenAt,
        corpus.protected * 5,
        taskPopulationDigest,
      ) ||
      !baselineReport(
        artifactJson(store, row.operationsDigest),
        id,
        'operations',
        candidate.sourceCommit,
        candidate.frozenAt,
        operationsCells.length,
        operationsPopulationDigest,
      ) ||
      !verifiedUsage(artifactJson(store, row.usageDigest), id, candidate.sourceCommit) ||
      !signedBaseline(row, id)
    )
      issues.push(`official baseline incomplete:${id}`);
  }
  if (
    baselines.some(
      (b) => !b || !REQUIRED_BASELINES.includes(b.id as (typeof REQUIRED_BASELINES)[number]),
    )
  )
    issues.push('unknown baseline evidence');
  const { attestations, ...unsigned } = candidate;
  issues.push(
    ...independentReviewIssues(releaseReviewPayload(unsigned), attestations, policy).map(
      (i) => `release:${i}`,
    ),
  );
  return {
    ready: issues.length === 0,
    protocol: candidate.protocol,
    developmentTasks: corpus.development,
    protectedTasks: corpus.protected,
    issues,
  };
}
