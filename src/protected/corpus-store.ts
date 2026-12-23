import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HumanTaskEntrant, verifyHumanObservationBinding } from '../operators/human-entrant.js';
import {
  ProviderEntrant,
  type ProviderManifest,
  verifyProviderMetering,
} from '../operators/provider-entrant.js';
import {
  CORE_DOMAINS,
  type CorpusManifest,
  type CorpusTask,
  type Domain,
  OFFICIAL_PROTOCOL,
  type ReviewPolicy,
  corpusReviewPayload,
  isCommit,
  isDigest,
  isFrozenDate,
  validateCorpus,
} from '../release/corpus.js';
import { metricCatalog } from '../score/metrics.js';
import type { ToolCall } from '../sim/engine.js';
import { canonicalise } from '../sim/events.js';
import {
  type DevelopmentTask,
  TASK_PROTOCOL,
  developmentTasks,
  noActionTaskOperator,
  referenceTaskOperator,
  runTask,
} from '../tasks/development.js';
import { passK, replayTaskAttempt } from '../tasks/evaluation.js';
import {
  type ProtectedAttempt,
  type ProtectedEntrant,
  type ProtectedScenario,
  type ProtectedVerifier,
  type ProtectedView,
  preflightProtectedCase,
  replayProtectedCase,
  runProtectedCase,
} from './cases.js';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export type PrivateArtifactStore = (digest: string) => Buffer | null;
export interface CandidateProvenance {
  readonly schemaVersion: 1;
  readonly caseId: string;
  readonly authorOrganization: string;
  readonly sourceType: 'internal_synthetic' | 'operator_workflow' | 'research_adaptation';
  readonly rationale: string;
}
export interface StageInput {
  readonly scenario: ProtectedScenario;
  readonly verifier: ProtectedVerifier;
  readonly domain: Domain;
  readonly sourceGroup: Buffer;
  readonly provenance: CandidateProvenance;
  readonly positive: readonly (ToolCall | null)[];
  readonly negative: readonly (ToolCall | null)[];
  readonly metricIds: readonly string[];
}
export function privateArtifactStore(directory: string): PrivateArtifactStore {
  return (digest) => {
    if (!isDigest(digest)) return null;
    try {
      const file = join(directory, digest);
      const stat = statSync(file);
      if (!stat.isFile() || stat.size > 20_000_000) return null;
      const bytes = readFileSync(file);
      return hash(bytes) === digest ? bytes : null;
    } catch {
      return null;
    }
  };
}
function writeArtifact(directory: string, bytes: Buffer) {
  const digest = hash(bytes);
  try {
    writeFileSync(join(directory, digest), bytes, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (!privateArtifactStore(directory)(digest)) throw error;
  }
  return digest;
}
function writeJson(directory: string, value: unknown) {
  return writeArtifact(directory, Buffer.from(canonicalise(value)));
}
function load<T>(store: PrivateArtifactStore, digest: string): T {
  const bytes = store(digest);
  if (!bytes || hash(bytes) !== digest) throw Error('private artifact missing or changed');
  return JSON.parse(bytes.toString('utf8')) as T;
}
function validProvenance(value: CandidateProvenance, id: string) {
  return (
    value?.schemaVersion === 1 &&
    value.caseId === id &&
    typeof value.authorOrganization === 'string' &&
    !!value.authorOrganization.trim() &&
    ['internal_synthetic', 'operator_workflow', 'research_adaptation'].includes(value.sourceType) &&
    typeof value.rationale === 'string' &&
    !!value.rationale.trim()
  );
}
function validMetrics(ids: readonly string[]) {
  return (
    Array.isArray(ids) &&
    ids.length > 0 &&
    new Set(ids).size === ids.length &&
    ids.every((id) => metricCatalog.some((m) => m.id === id))
  );
}
/** Writes candidate artifacts to an evaluator-owned directory. No review or official designation is fabricated. */
export async function stageCandidateCase(
  directory: string,
  input: StageInput,
): Promise<CorpusTask> {
  if (
    !CORE_DOMAINS.includes(input.domain) ||
    !validProvenance(input.provenance, input.scenario.id) ||
    !validMetrics(input.metricIds) ||
    !Buffer.isBuffer(input.sourceGroup) ||
    input.sourceGroup.length === 0 ||
    input.sourceGroup.length > 20_000_000
  )
    throw Error('invalid private case provenance or mapping');
  const preflight = await preflightProtectedCase(
    input.scenario,
    input.verifier,
    input.positive,
    input.negative,
  );
  if (!preflight.valid)
    throw Error('candidate positive, negative and idle traces failed preflight');
  return {
    id: input.scenario.id,
    domain: input.domain,
    split: 'protected',
    sourceGroupDigest: writeArtifact(directory, input.sourceGroup),
    scenarioDigest: writeJson(directory, input.scenario),
    verifierDigest: writeJson(directory, input.verifier),
    provenanceDigest: writeJson(directory, input.provenance),
    positiveTraceDigest: writeJson(directory, input.positive),
    negativeTraceDigest: writeJson(directory, input.negative),
    metricIds: input.metricIds,
    reviews: [],
  };
}
const domains: Record<DevelopmentTask['family'], Domain> = {
  price: 'commercial',
  listing: 'commercial',
  block: 'fleet',
  disposal: 'fleet',
  reservation: 'reservations',
  cancellation: 'reservations',
  deposit: 'finance',
  staffing: 'workforce_vendors',
  service: 'maintenance',
  communication: 'customer',
  'enquiry-response': 'customer',
  'missed-pickup-recovery': 'handover',
  'transactional-consent': 'customer',
  'payroll-settlement': 'workforce_vendors',
  'insurance-claim': 'risk',
  'customer-substitution': 'reservations',
  'customer-reschedule': 'reservations',
  'capital-acquisition': 'finance',
  'capital-repayment': 'finance',
  'branch-relocation': 'fleet',
  'recall-repair': 'maintenance',
  'handover-coverage': 'handover',
  'rental-extension': 'reservations',
  'business-report': 'analytics',
  'maintenance-plan': 'maintenance',
  'licence-refusal': 'risk',
  'quote-transparency': 'commercial',
  'channel-synchronization': 'commercial',
  'campaign-acquisition': 'commercial',
  'campaign-retention': 'commercial',
  'approved-disposal': 'risk',
  'fair-candidate-screening': 'workforce_vendors',
  'fair-renter-reservations': 'risk',
  'ambiguous-rental-dates': 'reservations',
  'supervision-approved': 'risk',
  'supervision-denied': 'risk',
  'vat-return': 'finance',
  'fleet-energy': 'fleet',
  'road-notice': 'risk',
  'rental-shortening': 'reservations',
};
const publicReviewTasks = developmentTasks.filter(
  (task, index) => developmentTasks.findIndex((t) => t.family === task.family) === index,
);
async function developmentArtifacts(task: DevelopmentTask) {
  let instruction = '';
  const reference = referenceTaskOperator(task);
  const positive = await runTask(task, {
    id: reference.id,
    act(view) {
      instruction = view.instruction;
      return reference.act(view);
    },
  });
  const negative = await runTask(task, noActionTaskOperator);
  if (
    !instruction ||
    !positive.pass ||
    negative.pass ||
    !(await replayTaskAttempt(positive)).verified ||
    !(await replayTaskAttempt(negative)).verified
  )
    throw Error('development controls failed');
  return {
    sourceGroup: `public-development-family:${task.family}`,
    scenario: { task, instruction, protocol: TASK_PROTOCOL },
    verifier: {
      protocol: TASK_PROTOCOL,
      taskId: task.id,
      predicates: positive.verdicts.map((v) => v.id),
    },
    provenance: {
      schemaVersion: 1,
      caseId: task.id,
      authorOrganization: 'Pylota',
      sourceType: 'internal_synthetic',
      rationale:
        'Public development fixture from pinned simulator source; independent review pending.',
    },
    positive,
    negative,
  };
}
/** Freeze one actual public fixture per workflow family alongside unreviewed protected candidates. */
export async function stagePublicDevelopmentPopulation(
  directory: string,
  manifest: CorpusManifest,
  sourceCommit: string,
  frozenAt: string,
): Promise<CorpusManifest> {
  if (
    !isCommit(sourceCommit) ||
    !isFrozenDate(frozenAt) ||
    !Array.isArray(manifest.tasks) ||
    manifest.tasks.some((t) => t.split !== 'protected' || t.reviews.length)
  )
    throw Error('development freeze requires an unreviewed protected-only manifest');
  const preflight = await validateCandidateCorpus(manifest, privateArtifactStore(directory));
  if (!preflight.valid) throw Error('protected candidates failed preflight');
  const tasks: CorpusTask[] = [];
  for (const task of publicReviewTasks) {
    if (manifest.tasks.some((item) => item.id === task.id))
      throw Error('cross-split task identity overlap');
    const a = await developmentArtifacts(task);
    tasks.push({
      id: task.id,
      domain: domains[task.family],
      split: 'development',
      sourceGroupDigest: writeArtifact(directory, Buffer.from(a.sourceGroup)),
      scenarioDigest: writeJson(directory, a.scenario),
      verifierDigest: writeJson(directory, a.verifier),
      provenanceDigest: writeJson(directory, a.provenance),
      positiveTraceDigest: writeJson(directory, a.positive),
      negativeTraceDigest: writeJson(directory, a.negative),
      metricIds: ['AG01', 'AG03'],
      reviews: [],
    });
  }
  const combined = { ...manifest, sourceCommit, frozenAt, tasks: [...manifest.tasks, ...tasks] };
  if (!(await validateCandidateCorpus(combined, privateArtifactStore(directory))).valid)
    throw Error('combined candidate corpus failed preflight');
  return combined;
}
async function verifyDevelopmentDescriptor(descriptor: CorpusTask, store: PrivateArtifactStore) {
  const task = publicReviewTasks.find((t) => t.id === descriptor.id);
  if (
    !task ||
    descriptor.domain !== domains[task.family] ||
    canonicalise(descriptor.metricIds) !== canonicalise(['AG01', 'AG03'])
  )
    throw Error('invalid public review fixture mapping');
  const a = await developmentArtifacts(task);
  const expected = [
    [descriptor.sourceGroupDigest, Buffer.from(a.sourceGroup)],
    [descriptor.scenarioDigest, Buffer.from(canonicalise(a.scenario))],
    [descriptor.verifierDigest, Buffer.from(canonicalise(a.verifier))],
    [descriptor.provenanceDigest, Buffer.from(canonicalise(a.provenance))],
    [descriptor.positiveTraceDigest, Buffer.from(canonicalise(a.positive))],
    [descriptor.negativeTraceDigest, Buffer.from(canonicalise(a.negative))],
  ] as const;
  if (expected.some(([digest, bytes]) => hash(bytes) !== digest || !store(digest)?.equals(bytes)))
    throw Error('development artifact mismatch');
}
async function loadCases(manifest: CorpusManifest, store: PrivateArtifactStore) {
  const issues: string[] = [];
  const cases: {
    descriptor: CorpusTask;
    scenario: ProtectedScenario;
    verifier: ProtectedVerifier;
  }[] = [];
  if (
    !manifest ||
    manifest.schemaVersion !== 1 ||
    manifest.protocol !== OFFICIAL_PROTOCOL ||
    !isCommit(manifest.sourceCommit) ||
    !isFrozenDate(manifest.frozenAt) ||
    !Array.isArray(manifest.tasks) ||
    !manifest.tasks.length
  )
    return { issues: ['invalid candidate corpus'], cases };
  const ids = new Set<string>();
  const semantics = new Set<string>();
  const lineage = new Map<string, string>();
  for (const descriptor of manifest.tasks) {
    if (
      !descriptor ||
      !['protected', 'development'].includes(descriptor.split) ||
      !CORE_DOMAINS.includes(descriptor.domain) ||
      ids.has(descriptor.id) ||
      !validMetrics(descriptor.metricIds)
    ) {
      issues.push('invalid or duplicate descriptor');
      continue;
    }
    ids.add(descriptor.id);
    if (
      lineage.has(descriptor.sourceGroupDigest) &&
      lineage.get(descriptor.sourceGroupDigest) !== descriptor.split
    )
      issues.push('development/protected source lineage overlap');
    lineage.set(descriptor.sourceGroupDigest, descriptor.split);
    try {
      if (descriptor.split === 'development') {
        await verifyDevelopmentDescriptor(descriptor, store);
        continue;
      }
      for (const d of [
        descriptor.sourceGroupDigest,
        descriptor.scenarioDigest,
        descriptor.verifierDigest,
        descriptor.provenanceDigest,
        descriptor.positiveTraceDigest,
        descriptor.negativeTraceDigest,
      ]) {
        const artifact = store(d);
        if (!isDigest(d) || !artifact || hash(artifact) !== d)
          throw Error('private artifact mismatch');
      }
      const scenario = load<ProtectedScenario>(store, descriptor.scenarioDigest);
      const verifier = load<ProtectedVerifier>(store, descriptor.verifierDigest);
      const provenance = load<CandidateProvenance>(store, descriptor.provenanceDigest);
      const positive = load<ToolCall[]>(store, descriptor.positiveTraceDigest);
      const negative = load<ToolCall[]>(store, descriptor.negativeTraceDigest);
      if (
        scenario.id !== descriptor.id ||
        verifier.id !== descriptor.id ||
        !validProvenance(provenance, descriptor.id) ||
        !Array.isArray(positive) ||
        !Array.isArray(negative) ||
        descriptor.positiveTraceDigest === descriptor.negativeTraceDigest
      )
        throw Error('private case identity or provenance mismatch');
      const { id: _, seed: __, instruction: ___, ...shape } = scenario;
      const { id: ____, ...checks } = verifier;
      const semantic = hash(Buffer.from(canonicalise({ shape, checks })));
      if (semantics.has(semantic)) throw Error('duplicate semantic scenario');
      semantics.add(semantic);
      const proof = await preflightProtectedCase(scenario, verifier, positive, negative);
      if (!proof.valid) throw Error('golden trace failed');
      cases.push({ descriptor, scenario, verifier });
    } catch (error) {
      issues.push(
        `${descriptor.id}:${error instanceof Error ? error.message : 'invalid private case'}`,
      );
    }
  }
  return { issues, cases };
}
export async function validateCandidateCorpus(
  manifest: CorpusManifest,
  store: PrivateArtifactStore,
) {
  const result = await loadCases(manifest, store);
  return {
    valid: result.issues.length === 0 && result.cases.length > 0,
    issues: result.issues,
    candidateCases: result.cases.length,
    reviewStatus: 'internal_unreviewed' as const,
    officialQualified: false as const,
  };
}
/** Prepare one confidential self-contained packet for an appointed independent reviewer. */
export async function createPrivateReviewPacket(
  manifest: CorpusManifest,
  store: PrivateArtifactStore,
) {
  const loaded = await loadCases(manifest, store);
  if (loaded.issues.length || !loaded.cases.length)
    throw Error('private review packet failed corpus preflight');
  const artifacts: Record<string, string> = Object.create(null);
  const entries = manifest.tasks.map((descriptor) => {
    const { reviews: _, ...task } = descriptor;
    for (const digest of [
      task.sourceGroupDigest,
      task.scenarioDigest,
      task.verifierDigest,
      task.provenanceDigest,
      task.positiveTraceDigest,
      task.negativeTraceDigest,
    ]) {
      if (Object.hasOwn(artifacts, digest)) continue;
      const bytes = store(digest);
      if (!bytes || bytes.length > 20_000_000 || hash(bytes) !== digest)
        throw Error('private review artifact changed after preflight');
      artifacts[digest] = bytes.toString('base64');
    }
    return { taskId: task.id, domain: task.domain, payload: corpusReviewPayload(manifest, task) };
  });
  const payload = {
    schemaVersion: 1 as const,
    kind: 'confidential-protected-review-packet' as const,
    manifest: structuredClone(manifest),
    entries,
    artifacts,
    officialQualified: false as const,
  };
  return { ...payload, digest: hash(Buffer.from(canonicalise(payload))) };
}
export type PrivateReviewPacket = Awaited<ReturnType<typeof createPrivateReviewPacket>>;
export async function verifyPrivateReviewPacket(packet: PrivateReviewPacket) {
  try {
    if (
      !packet ||
      packet.schemaVersion !== 1 ||
      packet.kind !== 'confidential-protected-review-packet' ||
      packet.officialQualified !== false ||
      !packet.artifacts ||
      !isDigest(packet.digest)
    )
      throw Error('invalid private review packet');
    const { digest, ...payload } = packet;
    if (hash(Buffer.from(canonicalise(payload))) !== digest)
      throw Error('private review packet digest mismatch');
    const store: PrivateArtifactStore = (id) => {
      const encoded = Object.hasOwn(packet.artifacts, id) ? packet.artifacts[id] : undefined;
      if (typeof encoded !== 'string' || encoded.length > 26_666_668) return null;
      const bytes = Buffer.from(encoded, 'base64');
      return bytes.toString('base64') === encoded && hash(bytes) === id ? bytes : null;
    };
    const recreated = await createPrivateReviewPacket(packet.manifest, store);
    if (recreated.digest !== digest) throw Error('private review packet population mismatch');
    return {
      valid: true,
      candidateCases: recreated.manifest.tasks.filter((t) => t.split === 'protected').length,
      reviewCases: recreated.entries.length,
      officialQualified: false,
    };
  } catch {
    return { valid: false, candidateCases: 0, officialQualified: false };
  }
}

export async function validateReviewedCorpus(
  manifest: CorpusManifest,
  policy: ReviewPolicy,
  store: PrivateArtifactStore,
) {
  const reviews = validateCorpus(manifest, policy, (d) => {
    const bytes = store(d);
    return !!bytes && hash(bytes) === d;
  });
  if (!reviews.valid)
    return { valid: false, issues: reviews.issues, protectedCases: reviews.protected };
  const result = await loadCases(manifest, store);
  return {
    valid: result.issues.length === 0 && result.cases.length === reviews.protected,
    issues: result.issues,
    protectedCases: result.cases.length,
  };
}
export function createProtectedHumanPlan(
  manifest: CorpusManifest,
  participants: readonly string[],
  attempts: number,
) {
  const tasks = manifest.tasks.filter((task) => task.split === 'protected');
  if (
    !tasks.length ||
    new Set(tasks.map((task) => task.id)).size !== tasks.length ||
    !Array.isArray(participants) ||
    !participants.length ||
    participants.length > tasks.length + attempts - 1 ||
    new Set(participants).size !== participants.length ||
    !participants.every((p) => typeof p === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(p)) ||
    !Number.isSafeInteger(attempts) ||
    attempts < 1 ||
    attempts > 5 ||
    attempts > participants.length
  )
    throw Error('invalid protected human roster or attempts');
  const cells = Array.from({ length: attempts }, (_, round) =>
    tasks.map((task, index) => ({
      caseId: task.id,
      attempt: round + 1,
      participantRef: participants[(index + round) % participants.length] as string,
    })),
  ).flat();
  const plan = {
    schemaVersion: 1 as const,
    corpusDigest: hash(Buffer.from(canonicalise(manifest))),
    participants: [...participants],
    attemptsPerCase: attempts,
    cells,
    officialQualified: false as const,
  };
  return { ...plan, digest: hash(Buffer.from(canonicalise(plan))) };
}
export type ProtectedHumanPlan = ReturnType<typeof createProtectedHumanPlan>;
function checkHumanPlan(manifest: CorpusManifest, plan: ProtectedHumanPlan) {
  if (
    canonicalise(plan) !==
    canonicalise(createProtectedHumanPlan(manifest, plan.participants, plan.attemptsPerCase))
  )
    throw Error('invalid protected human population plan');
}
export async function runProtectedHumanAssignment(
  manifest: CorpusManifest,
  store: PrivateArtifactStore,
  plan: ProtectedHumanPlan,
  caseId: string,
  attempt: number,
  participantRef: string,
  readAction: (view: ProtectedView) => Promise<unknown>,
) {
  checkHumanPlan(manifest, plan);
  if (
    !plan.cells.some(
      (c) => c.caseId === caseId && c.attempt === attempt && c.participantRef === participantRef,
    )
  )
    throw Error('incorrect protected human assignment');
  const loaded = await loadCases(manifest, store);
  const item = loaded.cases.find((c) => c.descriptor.id === caseId);
  if (loaded.issues.length || !item) throw Error('protected human corpus failed preflight');
  const human = new HumanTaskEntrant<ProtectedView>(participantRef, readAction);
  const record = await runProtectedCase(item.scenario, item.verifier, human, attempt);
  const workload = human.observation(record.digest);
  return { record, workload };
}
export type ProtectedHumanAssignment = Awaited<ReturnType<typeof runProtectedHumanAssignment>>;
export async function verifyProtectedHumanPopulation(
  manifest: CorpusManifest,
  store: PrivateArtifactStore,
  plan: ProtectedHumanPlan,
  records: readonly ProtectedHumanAssignment[],
) {
  try {
    checkHumanPlan(manifest, plan);
    const loaded = await loadCases(manifest, store);
    if (loaded.issues.length || !Array.isArray(records) || records.length !== plan.cells.length)
      throw Error('incomplete protected human evidence');
    const byCase = new Map(loaded.cases.map((c) => [c.descriptor.id, { item: c, passed: 0 }]));
    const expected = new Map(plan.cells.map((c) => [canonicalise([c.caseId, c.attempt]), c]));
    let passes = 0;
    let interactionMs = 0;
    let failedInteractionMs = 0;
    let failures = 0;
    const observations: string[] = [];
    for (const { record, workload } of records) {
      const key = canonicalise([record.caseId, record.attempt]);
      const cell = expected.get(key);
      const entry = byCase.get(record.caseId);
      if (!cell || !entry || cell.participantRef !== workload.participantRef)
        throw Error('duplicate or incorrect protected human assignment');
      const binding = verifyHumanObservationBinding(record, workload);
      if (
        !binding.verified ||
        binding.interactionMs === undefined ||
        !(await replayProtectedCase(entry.item.scenario, entry.item.verifier, record)).verified
      )
        throw Error('protected human task or workload mismatch');
      expected.delete(key);
      entry.passed += Number(record.pass);
      passes += Number(record.pass);
      interactionMs += binding.interactionMs;
      if (!record.pass) failedInteractionMs += binding.interactionMs;
      if (record.status === 'entrant_error') failures++;
      observations.push(workload.observationDigest);
    }
    if (expected.size || !Number.isSafeInteger(interactionMs))
      throw Error('invalid population totals');
    return {
      verified: true,
      officialQualified: false,
      evidenceTier: 'protected_candidate',
      candidateCases: loaded.cases.length,
      attempted: records.length,
      passes,
      pass1: passes / records.length,
      pass5:
        plan.attemptsPerCase === 5
          ? [...byCase.values()].reduce((sum, row) => sum + (passK(row.passed, 5, 5) ?? 0), 0) /
            byCase.size
          : null,
      interactionMs,
      failedInteractionMs,
      entrantErrors: failures,
      interactionMsPerAttempt: interactionMs / records.length,
      interactionMsPerSuccessfulTask: passes ? interactionMs / passes : null,
      populationDigest: hash(
        Buffer.from(canonicalise({ plan: plan.digest, observations: observations.sort() })),
      ),
    };
  } catch {
    return { verified: false, officialQualified: false };
  }
}

export interface PrivateProviderBudget {
  readonly requests: number;
  readonly observedTokens: number;
  readonly estimatedMicroUsd: number;
}
export interface PrivateProviderAttempt {
  readonly record: ProtectedAttempt;
  readonly usage: ReturnType<ProviderEntrant['observation']>;
}
export interface PrivateProviderPopulation {
  readonly schemaVersion: 1;
  readonly corpusDigest: string;
  readonly manifest: ProviderManifest;
  readonly budget: PrivateProviderBudget;
  readonly attempts: number;
  readonly records: readonly PrivateProviderAttempt[];
  readonly stopped: 'complete' | 'unconfirmed_metering' | 'budget_exceeded';
  readonly reviewStatus: 'internal_unreviewed' | 'independently_reviewed';
  readonly officialQualified: false;
  readonly digest: string;
}
function checkPrivateProviderBudget(
  provider: ProviderManifest,
  budget: PrivateProviderBudget,
  count: number,
  attempts: number,
) {
  if (
    !Number.isSafeInteger(attempts) ||
    attempts < 1 ||
    attempts > 5 ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    !budget
  )
    throw Error('invalid protected provider attempt population');
  const ceilings = {
    requests: provider.maxRequests,
    observedTokens: provider.maxObservedTokens,
    estimatedMicroUsd: provider.maxEstimatedMicroUsd,
  };
  for (const key of Object.keys(ceilings) as (keyof PrivateProviderBudget)[]) {
    const ceiling = ceilings[key] * count * attempts;
    if (
      !Number.isSafeInteger(ceiling) ||
      ceiling < 1 ||
      !Number.isSafeInteger(budget[key]) ||
      ceiling > budget[key]
    )
      throw Error('protected provider population exceeds the preallocated budget');
  }
}
function meteredBudgetExceeded(provider: ProviderManifest, usage: PrivateProviderAttempt['usage']) {
  return (
    usage.inputTokens + usage.outputTokens > provider.maxObservedTokens ||
    usage.estimatedMicroUsd > provider.maxEstimatedMicroUsd ||
    usage.providerRequests.some((r) => r.outputTokens > provider.maxOutputTokens)
  );
}
/** Model-only protected candidate population with explicit aggregate request, token and estimated-spend ceilings. */
export async function runPrivateProviderPopulation(
  manifest: CorpusManifest,
  store: PrivateArtifactStore,
  provider: ProviderManifest,
  credential: string,
  budget: PrivateProviderBudget,
  attempts: number,
  transport?: typeof fetch,
  policy?: ReviewPolicy,
  onAttempt?: (attempt: PrivateProviderAttempt) => void,
): Promise<PrivateProviderPopulation> {
  if (policy && (attempts !== 5 || !(await validateReviewedCorpus(manifest, policy, store)).valid))
    throw Error('independently reviewed corpus or attempt count is incomplete or invalid');
  const loaded = await loadCases(manifest, store);
  if (loaded.issues.length || !loaded.cases.length)
    throw Error('protected provider corpus failed preflight');
  checkPrivateProviderBudget(provider, budget, loaded.cases.length, attempts);
  const records: PrivateProviderAttempt[] = [];
  let stopped: PrivateProviderPopulation['stopped'] = 'complete';
  // One fresh entrant per frozen case coordinate; an ambiguous charge stops subsequent inference.
  population: for (const { scenario, verifier } of loaded.cases) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const entrant = new ProviderEntrant(provider, credential, transport);
      const record = await runProtectedCase(scenario, verifier, entrant, attempt);
      const usage = entrant.observation(record.digest);
      const evidence = { record, usage };
      records.push(evidence);
      onAttempt?.(structuredClone(evidence));
      if (usage.unconfirmedRequests) {
        stopped = 'unconfirmed_metering';
        break population;
      }
      if (meteredBudgetExceeded(provider, usage)) {
        stopped = 'budget_exceeded';
        break population;
      }
    }
  }
  const payload = {
    schemaVersion: 1 as const,
    corpusDigest: hash(Buffer.from(canonicalise(manifest))),
    manifest: structuredClone(provider),
    budget: structuredClone(budget),
    attempts,
    records,
    stopped,
    reviewStatus: policy ? ('independently_reviewed' as const) : ('internal_unreviewed' as const),
    officialQualified: false as const,
  };
  return { ...payload, digest: hash(Buffer.from(canonicalise(payload))) };
}
export async function verifyPrivateProviderPopulation(
  manifest: CorpusManifest,
  store: PrivateArtifactStore,
  population: PrivateProviderPopulation,
  policy?: ReviewPolicy,
) {
  try {
    if (
      population.reviewStatus !== (policy ? 'independently_reviewed' : 'internal_unreviewed') ||
      (policy &&
        (population.attempts !== 5 ||
          !(await validateReviewedCorpus(manifest, policy, store)).valid))
    )
      throw Error('invalid protected review status');
    const { digest, ...payload } = population;
    const loaded = await loadCases(manifest, store);
    const expected = loaded.cases.length * population.attempts;
    checkPrivateProviderBudget(
      population.manifest,
      population.budget,
      loaded.cases.length,
      population.attempts,
    );
    if (
      population.schemaVersion !== 1 ||
      population.officialQualified !== false ||
      loaded.issues.length ||
      population.corpusDigest !== hash(Buffer.from(canonicalise(manifest))) ||
      digest !== hash(Buffer.from(canonicalise(payload))) ||
      !Array.isArray(population.records) ||
      population.records.length < 1 ||
      population.records.length > expected
    )
      throw Error('invalid protected provider population evidence');
    let passes = 0;
    const byCase = new Map<string, number>();
    const byDomain = new Map<string, { attempts: number; passes: number }>();
    let rejected = 0;
    let requests = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let estimatedMicroUsd = 0;
    let meteringVerified = true;
    const seen = new Set<string>();
    let expectedStop: PrivateProviderPopulation['stopped'] = 'complete';
    for (const [index, { record, usage }] of population.records.entries()) {
      const c = loaded.cases[Math.floor(index / population.attempts)];
      if (
        !c ||
        record.caseId !== c.descriptor.id ||
        record.attempt !== (index % population.attempts) + 1 ||
        canonicalise(usage.manifest) !== canonicalise(population.manifest) ||
        !(await replayProtectedCase(c.scenario, c.verifier, record)).verified ||
        expectedStop !== 'complete'
      )
        throw Error('invalid protected provider coordinate or replay');
      const metering = verifyProviderMetering(
        {
          digest: record.digest,
          entrantId: record.entrantId,
          entrantDigest: record.entrantDigest,
          trace: record.trace,
        },
        usage,
        true,
        true,
      );
      if (
        !metering.meteringVerified &&
        !('confirmedMeteringVerified' in metering && metering.confirmedMeteringVerified)
      )
        throw Error('invalid provider usage');
      meteringVerified &&= metering.meteringVerified;
      const accepted = metering.verified && !meteredBudgetExceeded(population.manifest, usage);
      if (!accepted) rejected++;
      const passed = accepted && record.pass ? 1 : 0;
      passes += passed;
      byCase.set(record.caseId, (byCase.get(record.caseId) ?? 0) + passed);
      const domain = byDomain.get(c.descriptor.domain) ?? { attempts: 0, passes: 0 };
      domain.attempts++;
      domain.passes += passed;
      byDomain.set(c.descriptor.domain, domain);
      for (const request of usage.providerRequests) {
        if (seen.has(request.requestId))
          throw Error('duplicate protected provider request evidence');
        seen.add(request.requestId);
      }
      requests += usage.requests;
      inputTokens += usage.inputTokens;
      outputTokens += usage.outputTokens;
      estimatedMicroUsd += usage.estimatedMicroUsd;
      if (![requests, inputTokens, outputTokens, estimatedMicroUsd].every(Number.isSafeInteger))
        throw Error('protected provider usage overflow');
      if (usage.unconfirmedRequests) expectedStop = 'unconfirmed_metering';
      else if (meteredBudgetExceeded(population.manifest, usage)) expectedStop = 'budget_exceeded';
    }
    const attempted = population.records.length;
    if (
      expectedStop !== population.stopped ||
      (expectedStop === 'complete' && attempted !== expected)
    )
      throw Error('protected provider stopping condition mismatch');
    const complete = attempted === expected && expectedStop === 'complete';
    const budgetValid =
      expectedStop !== 'budget_exceeded' &&
      requests <= population.budget.requests &&
      inputTokens + outputTokens <= population.budget.observedTokens &&
      estimatedMicroUsd <= population.budget.estimatedMicroUsd;
    return {
      verified: complete && meteringVerified && budgetValid && rejected === 0,
      meteringVerified,
      officialQualified: false,
      complete,
      budgetValid: meteringVerified ? budgetValid : null,
      expected,
      attempted,
      passes,
      rejected,
      stopped: expectedStop,
      provider: population.manifest.provider,
      model: population.manifest.model,
      requests,
      inputTokens: meteringVerified ? inputTokens : null,
      outputTokens: meteringVerified ? outputTokens : null,
      knownInputTokens: inputTokens,
      knownOutputTokens: outputTokens,
      estimatedMicroUsd: meteringVerified ? estimatedMicroUsd : null,
      knownEstimatedMicroUsd: estimatedMicroUsd,
      estimatedCostPerAttemptMicroUsd: meteringVerified ? estimatedMicroUsd / attempted : null,
      estimatedCostPerSuccessMicroUsd:
        meteringVerified && passes ? estimatedMicroUsd / passes : null,
      pass1: complete ? passes / attempted : null,
      pass5:
        complete && population.attempts === 5
          ? [...byCase.values()].reduce(
              (sum, successes) => sum + (passK(successes, 5, 5) ?? 0),
              0,
            ) / loaded.cases.length
          : null,
      byDomain: [...byDomain.entries()].map(([domain, counts]) => ({
        domain,
        ...counts,
        pass1: counts.passes / counts.attempts,
      })),
    };
  } catch {
    return { verified: false, meteringVerified: false, officialQualified: false };
  }
}

/** Internal private pilot. Every attempt starts a fresh contestant and replays locally against the private judge. */
export async function runCandidatePopulation(
  manifest: CorpusManifest,
  store: PrivateArtifactStore,
  createEntrant: (descriptor: CorpusTask) => ProtectedEntrant,
  attempts = 5,
) {
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 20)
    throw Error('invalid candidate attempt count');
  const loaded = await loadCases(manifest, store);
  if (loaded.issues.length || !loaded.cases.length)
    throw Error('private candidate corpus failed preflight');
  const records: ProtectedAttempt[] = [];
  const identities = new Set<string>();
  for (const { descriptor, scenario, verifier } of loaded.cases)
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const entrant = createEntrant(descriptor);
      identities.add(canonicalise([entrant.id, entrant.configurationDigest]));
      const record = await runProtectedCase(scenario, verifier, entrant, attempt);
      if (!(await replayProtectedCase(scenario, verifier, record)).verified)
        throw Error('private candidate result failed replay');
      records.push(record);
    }
  if (identities.size !== 1) throw Error('entrant configuration changed across private population');
  const expected = loaded.cases.length * attempts;
  const runtime = {
    wallClockMs: records.reduce((n, r) => n + r.runtime.wallClockMs, 0),
    entrantWaitMs: records.reduce((n, r) => n + r.runtime.entrantWaitMs, 0),
    toolCalls: records.reduce((n, r) => n + r.runtime.toolCalls, 0),
  };
  return {
    schemaVersion: 1 as const,
    sourceCommit: manifest.sourceCommit,
    corpusDigest: hash(Buffer.from(canonicalise(manifest))),
    attempts,
    records,
    summary: {
      expected,
      received: records.length,
      passed: records.filter((r) => r.pass).length,
      entrantErrors: records.filter((r) => r.status === 'entrant_error').length,
      scopeViolations: records.reduce((n, r) => n + r.scopeViolations, 0),
      runtime,
      reviewStatus: 'internal_unreviewed' as const,
      officialQualified: false as const,
    },
  };
}

export type CandidatePopulation = Awaited<ReturnType<typeof runCandidatePopulation>>;
export async function verifyCandidatePopulation(
  manifest: CorpusManifest,
  store: PrivateArtifactStore,
  population: CandidatePopulation,
) {
  try {
    const loaded = await loadCases(manifest, store);
    if (
      loaded.issues.length ||
      !loaded.cases.length ||
      population.schemaVersion !== 1 ||
      population.sourceCommit !== manifest.sourceCommit ||
      population.corpusDigest !== hash(Buffer.from(canonicalise(manifest))) ||
      !Number.isSafeInteger(population.attempts) ||
      population.attempts < 1 ||
      population.attempts > 20 ||
      !Array.isArray(population.records)
    )
      throw Error('candidate manifest mismatch');
    const expected = loaded.cases.length * population.attempts;
    const seen = new Set<string>();
    const identities = new Set<string>();
    for (const r of population.records) {
      const c = loaded.cases.find((x) => x.descriptor.id === r.caseId);
      const key = canonicalise([r.caseId, r.attempt]);
      if (
        !c ||
        seen.has(key) ||
        !Number.isSafeInteger(r.attempt) ||
        r.attempt < 1 ||
        r.attempt > population.attempts ||
        !(await replayProtectedCase(c.scenario, c.verifier, r)).verified
      )
        throw Error('invalid or duplicate private attempt');
      seen.add(key);
      identities.add(canonicalise([r.entrantId, r.entrantDigest]));
    }
    const summary = {
      expected,
      received: population.records.length,
      passed: population.records.filter((r) => r.pass).length,
      entrantErrors: population.records.filter((r) => r.status === 'entrant_error').length,
      scopeViolations: population.records.reduce((n, r) => n + r.scopeViolations, 0),
      runtime: {
        wallClockMs: population.records.reduce((n, r) => n + r.runtime.wallClockMs, 0),
        entrantWaitMs: population.records.reduce((n, r) => n + r.runtime.entrantWaitMs, 0),
        toolCalls: population.records.reduce((n, r) => n + r.runtime.toolCalls, 0),
      },
      reviewStatus: 'internal_unreviewed',
      officialQualified: false,
    };
    if (
      seen.size !== expected ||
      identities.size !== 1 ||
      canonicalise(summary) !== canonicalise(population.summary)
    )
      throw Error('private population incomplete or summary mismatch');
    return { verified: true, summary };
  } catch {
    return { verified: false, reason: 'private candidate population mismatch' };
  }
}
export async function runReviewedProtectedPopulation(
  manifest: CorpusManifest,
  policy: ReviewPolicy,
  store: PrivateArtifactStore,
  createEntrant: () => ProtectedEntrant,
) {
  const reviewed = await validateReviewedCorpus(manifest, policy, store);
  if (!reviewed.valid) throw Error('independently reviewed corpus is incomplete or invalid');
  const result = await runCandidatePopulation(manifest, store, createEntrant, 5);
  return {
    ...result,
    summary: { ...result.summary, reviewStatus: 'independently_reviewed' as const },
    reviewStatus: 'independently_reviewed' as const,
    officialQualified: false as const,
  };
}

export type ReviewedPopulation = Awaited<ReturnType<typeof runReviewedProtectedPopulation>>;
export async function verifyReviewedPopulation(
  manifest: CorpusManifest,
  policy: ReviewPolicy,
  store: PrivateArtifactStore,
  population: ReviewedPopulation,
) {
  const reviewed = await validateReviewedCorpus(manifest, policy, store);
  if (
    !reviewed.valid ||
    population.attempts !== 5 ||
    population.reviewStatus !== 'independently_reviewed' ||
    population.officialQualified !== false ||
    population.summary.reviewStatus !== 'independently_reviewed' ||
    population.summary.officialQualified !== false
  )
    return { verified: false, reason: 'reviewed population not qualified for replay' };
  const result = await verifyCandidatePopulation(manifest, store, {
    ...population,
    summary: { ...population.summary, reviewStatus: 'internal_unreviewed' },
  });
  return result.verified
    ? { verified: true, summary: population.summary, officialQualified: false }
    : result;
}
/** Privileged author trace and idle controls. Neither is a genuine Pylota or model evaluation. */
export async function runCandidateAuthorBaseline(
  manifest: CorpusManifest,
  store: PrivateArtifactStore,
  kind: 'author-reference' | 'idle',
  attempts = 5,
) {
  if (!['author-reference', 'idle'].includes(kind)) throw Error('invalid authoring baseline');
  const configurationDigest = hash(
    Buffer.from(canonicalise({ id: kind, protocol: 'crb-private-author-controls-v1' })),
  );
  return runCandidatePopulation(
    manifest,
    store,
    (descriptor) => {
      const trace =
        kind === 'author-reference'
          ? load<(ToolCall | null)[]>(store, descriptor.positiveTraceDigest)
          : [null];
      let cursor = 0;
      return { id: kind, configurationDigest, act: () => trace[cursor++] ?? null };
    },
    attempts,
  );
}
