import { createHash, createPublicKey, verify } from 'node:crypto';
import { canonicalise } from '../sim/events.js';
import { OFFICIAL_PROTOCOL, isCommit, isDigest, isFrozenDate } from './corpus.js';

export type EvidenceTrack = 'tasks' | 'operations';
export type EvidenceCoordinate =
  | { readonly taskId: string; readonly attempt: number }
  | { readonly scenarioId: string; readonly seed: number; readonly attempt: number };
export interface EvaluatorAuthority {
  readonly id: string;
  readonly organization: string;
  readonly sponsorAffiliated: false;
  readonly publicKeyPem: string;
}
export interface EvaluatorPolicy {
  readonly schemaVersion: 1;
  readonly authorities: readonly EvaluatorAuthority[];
}
export interface ExpectedEvaluation {
  readonly protocol: string;
  readonly sourceCommit: string;
  readonly frozenAt: string;
  readonly track: EvidenceTrack;
  readonly entrantId: string;
  readonly populationDigest: string;
  readonly hostQualificationDigest?: string;
  readonly coordinates: readonly EvidenceCoordinate[];
}
export interface EvaluationCellEvidence {
  readonly coordinate: EvidenceCoordinate;
  readonly runArtifactDigest: string;
  readonly replayProofDigest: string;
  readonly usageDigest: string;
}
export interface EvaluationReceipt {
  readonly schemaVersion: 1;
  readonly protocol: string;
  readonly sourceCommit: string;
  readonly track: EvidenceTrack;
  readonly entrantId: string;
  readonly entrantDigest: string;
  readonly populationDigest: string;
  readonly evaluatorId: string;
  readonly evaluatorImageDigest: string;
  readonly hostQualificationDigest?: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly aggregateReportDigest: string;
  readonly cells: readonly EvaluationCellEvidence[];
  readonly signature: string;
}
export type EvidenceStore = (digest: string) => Buffer | null;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const integer = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 256;
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const numericFields = [
  'humanSeconds',
  'interventions',
  'manualOutcomes',
  'automatedOutcomes',
  'pendingReviewItems',
  'infrastructureMicroUsd',
  'counterpartyMicroUsd',
  'graderMicroUsd',
  'entrantOtherMicroUsd',
  'wallClockMs',
] as const;
function coordinateValid(value: unknown, track: EvidenceTrack): value is EvidenceCoordinate {
  if (!object(value) || !integer(value.attempt) || value.attempt < 1) return false;
  return track === 'tasks'
    ? Object.keys(value).length === 2 && identifier(value.taskId)
    : Object.keys(value).length === 3 && identifier(value.scenarioId) && integer(value.seed);
}
export function receiptPayload(receipt: Omit<EvaluationReceipt, 'signature'>): string {
  return canonicalise({ kind: 'crb-evaluator-receipt-v1', receipt });
}
export function verifiedBytes(store: EvidenceStore, digest: unknown) {
  if (!isDigest(digest)) return null;
  try {
    const data = store(digest);
    return data && hash(data) === digest ? data : null;
  } catch {
    return null;
  }
}
export function verifiedJson(store: EvidenceStore, digest: unknown) {
  const bytes = verifiedBytes(store, digest);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    return object(value) ? value : null;
  } catch {
    return null;
  }
}

export function trustedEvaluatorSignature(
  policy: EvaluatorPolicy,
  evaluatorId: unknown,
  payload: string,
  signature: unknown,
) {
  const issues: string[] = [];
  let authority: EvaluatorAuthority | undefined;
  const uniqueKeys = new Set<string>();
  const uniqueIds = new Set<string>();
  if (
    !policy ||
    policy.schemaVersion !== 1 ||
    !Array.isArray(policy.authorities) ||
    !policy.authorities.length
  )
    issues.push('no trusted evaluator authorities configured');
  else
    for (const a of policy.authorities) {
      try {
        if (
          !identifier(a.id) ||
          !identifier(a.organization) ||
          a.sponsorAffiliated !== false ||
          uniqueIds.has(a.id)
        )
          throw Error('invalid authority');
        const key = createPublicKey(a.publicKeyPem);
        const normalized = String(key.export({ type: 'spki', format: 'pem' }));
        if (key.asymmetricKeyType !== 'ed25519' || uniqueKeys.has(normalized))
          throw Error('invalid key');
        uniqueIds.add(a.id);
        uniqueKeys.add(normalized);
        if (a.id === evaluatorId) authority = a;
      } catch {
        issues.push(`invalid evaluator authority:${a?.id ?? 'unknown'}`);
      }
    }
  if (!authority) issues.push('untrusted evaluator');
  else
    try {
      if (
        typeof signature !== 'string' ||
        !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
        !verify(
          null,
          Buffer.from(payload),
          createPublicKey(authority.publicKeyPem),
          Buffer.from(signature, 'base64'),
        )
      )
        issues.push('invalid evaluator signature');
    } catch {
      issues.push('invalid evaluator signature');
    }
  return { authority, issues };
}

/** Verify signed evaluator claims and all linked evidence bytes. Hosting and protected judge validation remain separate release gates. */
export function evaluateSignedEvidence(
  receipt: EvaluationReceipt,
  expected: ExpectedEvaluation,
  policy: EvaluatorPolicy,
  store: EvidenceStore,
) {
  const issues: string[] = [];
  if (!object(receipt) || !object(expected) || !object(policy))
    return {
      valid: false,
      issues: ['missing receipt, expectation or evaluator policy'],
      metrics: null,
    };
  const { signature, ...unsigned } = receipt;
  issues.push(
    ...trustedEvaluatorSignature(policy, receipt.evaluatorId, receiptPayload(unsigned), signature)
      .issues,
  );
  if (
    receipt.schemaVersion !== 1 ||
    receipt.protocol !== OFFICIAL_PROTOCOL ||
    receipt.protocol !== expected.protocol ||
    !isCommit(receipt.sourceCommit) ||
    receipt.sourceCommit !== expected.sourceCommit ||
    receipt.track !== expected.track ||
    !['tasks', 'operations'].includes(receipt.track) ||
    !identifier(receipt.entrantId) ||
    receipt.entrantId !== expected.entrantId ||
    !isDigest(receipt.entrantDigest) ||
    !isDigest(receipt.populationDigest) ||
    receipt.populationDigest !== expected.populationDigest ||
    !isDigest(receipt.evaluatorImageDigest) ||
    (receipt.hostQualificationDigest !== undefined && !isDigest(receipt.hostQualificationDigest)) ||
    (expected.hostQualificationDigest !== undefined &&
      (receipt.hostQualificationDigest !== expected.hostQualificationDigest ||
        !isDigest(expected.hostQualificationDigest))) ||
    !isFrozenDate(expected.frozenAt) ||
    !isFrozenDate(receipt.startedAt) ||
    !isFrozenDate(receipt.completedAt) ||
    Date.parse(receipt.startedAt) < Date.parse(expected.frozenAt) ||
    Date.parse(receipt.completedAt) < Date.parse(receipt.startedAt)
  )
    issues.push('receipt freeze, entrant, track or population mismatch');
  if (!verifiedJson(store, receipt.aggregateReportDigest))
    issues.push('missing aggregate report artifact');
  const planned = new Set<string>();
  if (!Array.isArray(expected.coordinates) || !expected.coordinates.length)
    issues.push('empty expected population');
  else
    for (const coordinate of expected.coordinates) {
      const key = canonicalise(coordinate);
      if (!coordinateValid(coordinate, expected.track) || planned.has(key))
        issues.push('invalid expected coordinate');
      planned.add(key);
    }
  const observed = new Set<string>();
  const artifacts = new Set<string>();
  const providers = new Set<string>();
  const totals = Object.fromEntries(numericFields.map((k) => [k, 0])) as Record<
    (typeof numericFields)[number],
    number
  >;
  const roleTotals = new Map<
    string,
    {
      role: string;
      provider: string;
      modelRevision: string;
      calls: number;
      inputTokens: number;
      outputTokens: number;
      costMicroUsd: number;
    }
  >();
  let inputTokens = 0;
  let outputTokens = 0;
  let entrantProviderMicroUsd = 0;
  let providerRequests = 0;
  if (!Array.isArray(receipt.cells)) issues.push('missing receipt cells');
  else
    for (const cell of receipt.cells) {
      const key = canonicalise(cell?.coordinate);
      if (
        !cell ||
        !coordinateValid(cell.coordinate, expected.track) ||
        !planned.has(key) ||
        observed.has(key)
      ) {
        issues.push(`invalid or repeated cell:${key}`);
        continue;
      }
      observed.add(key);
      for (const d of [cell.runArtifactDigest, cell.replayProofDigest, cell.usageDigest]) {
        if (!isDigest(d) || artifacts.has(d))
          issues.push(`duplicate or invalid cell artifact:${key}`);
        artifacts.add(d);
      }
      if (!verifiedBytes(store, cell.runArtifactDigest)) issues.push(`missing run artifact:${key}`);
      const proof = verifiedJson(store, cell.replayProofDigest);
      if (
        !proof ||
        proof.schemaVersion !== 1 ||
        proof.protocol !== receipt.protocol ||
        proof.sourceCommit !== receipt.sourceCommit ||
        proof.track !== receipt.track ||
        canonicalise(proof.coordinate) !== key ||
        proof.entrantDigest !== receipt.entrantDigest ||
        proof.evaluatorImageDigest !== receipt.evaluatorImageDigest ||
        proof.runArtifactDigest !== cell.runArtifactDigest ||
        proof.verified !== true
      )
        issues.push(`invalid replay attestation:${key}`);
      const usage = verifiedJson(store, cell.usageDigest);
      if (
        !usage ||
        usage.schemaVersion !== 1 ||
        usage.source !== 'evaluator_meter' ||
        canonicalise(usage.coordinate) !== key ||
        !Array.isArray(usage.providerRequests) ||
        numericFields.some((f) => !integer(usage[f]))
      ) {
        issues.push(`invalid metering evidence:${key}`);
        continue;
      }
      for (const field of numericFields) totals[field] += Number(usage[field]);
      for (const request of usage.providerRequests) {
        if (
          !object(request) ||
          !identifier(request.provider) ||
          !identifier(request.modelRevision) ||
          !identifier(request.role) ||
          !identifier(request.requestId) ||
          !integer(request.inputTokens) ||
          !integer(request.outputTokens) ||
          !integer(request.costMicroUsd)
        ) {
          issues.push(`invalid provider usage:${key}`);
          continue;
        }
        const requestKey = canonicalise([request.provider, request.requestId]);
        const { evidenceDigest, ...fields } = request;
        const native = verifiedJson(store, evidenceDigest);
        if (
          providers.has(requestKey) ||
          !native ||
          canonicalise(native) !== canonicalise({ ...fields, source: 'provider_native' })
        ) {
          issues.push(`duplicate or mismatched provider evidence:${key}`);
          continue;
        }
        providers.add(requestKey);
        providerRequests++;
        inputTokens += request.inputTokens;
        outputTokens += request.outputTokens;
        entrantProviderMicroUsd += request.costMicroUsd;
        const roleKey = canonicalise([request.role, request.provider, request.modelRevision]);
        const row = roleTotals.get(roleKey) ?? {
          role: request.role,
          provider: request.provider,
          modelRevision: request.modelRevision,
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          costMicroUsd: 0,
        };
        row.calls++;
        row.inputTokens += request.inputTokens;
        row.outputTokens += request.outputTokens;
        row.costMicroUsd += request.costMicroUsd;
        roleTotals.set(roleKey, row);
      }
    }
  if (
    observed.size !== planned.size ||
    !Array.isArray(receipt.cells) ||
    receipt.cells.length !== planned.size
  )
    issues.push('incomplete receipt population');
  const entrantMicroUsd = entrantProviderMicroUsd + totals.entrantOtherMicroUsd;
  const totalMicroUsd =
    entrantMicroUsd +
    totals.infrastructureMicroUsd +
    totals.counterpartyMicroUsd +
    totals.graderMicroUsd;
  if (
    [
      ...Object.values(totals),
      inputTokens,
      outputTokens,
      providerRequests,
      entrantMicroUsd,
      totalMicroUsd,
    ].some((v) => !integer(v))
  )
    issues.push('meter totals exceed exact integer range');
  if (expected.entrantId === 'human' && totals.humanSeconds === 0)
    issues.push('missing observed human benchmark workload');
  if (['llm', 'pylota'].includes(expected.entrantId) && providerRequests === 0)
    issues.push('missing provider-native inference evidence');
  const receiptKeys = [
    'schemaVersion',
    'protocol',
    'sourceCommit',
    'track',
    'entrantId',
    'entrantDigest',
    'populationDigest',
    'evaluatorId',
    'evaluatorImageDigest',
    ...(receipt.hostQualificationDigest === undefined ? [] : ['hostQualificationDigest']),
    'startedAt',
    'completedAt',
    'aggregateReportDigest',
    'cells',
    'signature',
  ];
  if (
    Object.keys(receipt).length !== receiptKeys.length ||
    receiptKeys.some((k) => !Object.hasOwn(receipt, k))
  )
    issues.push('unexpected or missing receipt field');
  const valid = issues.length === 0;
  const observedOutcomes = totals.manualOutcomes + totals.automatedOutcomes;
  return {
    valid,
    issues,
    providerUsageFingerprints: valid
      ? [...providers].map((key) => hash(Buffer.from(key))).sort()
      : [],
    metrics: valid
      ? {
          EFF01: {
            providerRequests,
            byRoleModel: [...roleTotals.values()],
            inputTokens,
            outputTokens,
            entrantMicroUsd,
            infrastructureMicroUsd: totals.infrastructureMicroUsd,
            counterpartyMicroUsd: totals.counterpartyMicroUsd,
            graderMicroUsd: totals.graderMicroUsd,
            totalMicroUsd,
            observedOutcomes,
            costPerObservedOutcomeMicroUsd: observedOutcomes
              ? totalMicroUsd / observedOutcomes
              : null,
            wallClockMs: totals.wallClockMs,
            source: 'signed evaluator and matched provider-native observations',
          },
          EFF03: {
            humanSeconds: totals.humanSeconds,
            interventions: totals.interventions,
            manualOutcomes: totals.manualOutcomes,
            automatedOutcomes: totals.automatedOutcomes,
            pendingReviewItems: totals.pendingReviewItems,
            observedAutomationFraction:
              totals.manualOutcomes + totals.automatedOutcomes
                ? totals.automatedOutcomes / (totals.manualOutcomes + totals.automatedOutcomes)
                : null,
            source:
              'signed evaluator observations; human effort relative to matched baseline requires separate comparison',
          },
        }
      : null,
  };
}

export function compareSignedHumanWorkload(
  candidate: EvaluationReceipt,
  candidateExpected: ExpectedEvaluation,
  human: EvaluationReceipt,
  humanExpected: ExpectedEvaluation,
  policy: EvaluatorPolicy,
  store: EvidenceStore,
) {
  const a = evaluateSignedEvidence(candidate, candidateExpected, policy, store);
  const b = evaluateSignedEvidence(human, humanExpected, policy, store);
  if (
    !a.valid ||
    !b.valid ||
    !a.metrics ||
    !b.metrics ||
    humanExpected.entrantId !== 'human' ||
    candidateExpected.track !== humanExpected.track ||
    candidateExpected.sourceCommit !== humanExpected.sourceCommit ||
    candidateExpected.populationDigest !== humanExpected.populationDigest ||
    canonicalise(candidateExpected.coordinates) !== canonicalise(humanExpected.coordinates)
  )
    return {
      valid: false,
      reason: 'matched independently signed human and candidate evidence required',
    };
  const c = a.metrics.EFF03;
  const h = b.metrics.EFF03;
  return {
    valid: true,
    EFF03: {
      candidateHumanSeconds: c.humanSeconds,
      baselineHumanSeconds: h.humanSeconds,
      humanTimeRatio: h.humanSeconds ? c.humanSeconds / h.humanSeconds : null,
      candidateOutcomes: c.automatedOutcomes + c.manualOutcomes,
      baselineOutcomes: h.automatedOutcomes + h.manualOutcomes,
      candidateInterventions: c.interventions,
      baselineInterventions: h.interventions,
      candidatePendingReviewItems: c.pendingReviewItems,
      baselinePendingReviewItems: h.pendingReviewItems,
      scope: 'matched observed workload; compare business outcome qualification separately',
    },
  };
}
