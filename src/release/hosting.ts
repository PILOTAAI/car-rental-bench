import { createPublicKey } from 'node:crypto';
import { canonicalise } from '../sim/events.js';
import {
  OFFICIAL_PROTOCOL,
  type Review,
  type ReviewPolicy,
  independentReviewIssues,
  isCommit,
  isDigest,
  isFrozenDate,
  reviewPolicyIssues,
} from './corpus.js';
import {
  type EvaluatorPolicy,
  type EvidenceStore,
  trustedEvaluatorSignature,
  verifiedBytes,
  verifiedJson,
} from './signed-evidence.js';

export const HOSTING_CONTROLS = [
  'hosted-protected-tasks',
  'hosted-operations',
  'independent-replay',
  'protected-evaluator-separation',
  'resource-metering',
  'restart-provenance',
] as const;
export interface ExpectedHostingQualification {
  readonly protocol: string;
  readonly sourceCommit: string;
  readonly frozenAt: string;
  readonly corpusDigest: string;
  readonly taskPopulationDigest: string;
  readonly operationsPopulationDigest: string;
}
export interface HostedQualification extends ExpectedHostingQualification {
  readonly schemaVersion: 1;
  readonly evaluatorId: string;
  readonly evaluatorImageDigest: string;
  readonly hostId: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly controls: readonly {
    readonly id: (typeof HOSTING_CONTROLS)[number];
    readonly proofDigest: string;
  }[];
  readonly evaluatorSignature: string;
  readonly reviews: readonly Review[];
}
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= 256;
const ownKeys = (value: object, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const expectedKeys = [
  'protocol',
  'sourceCommit',
  'frozenAt',
  'corpusDigest',
  'taskPopulationDigest',
  'operationsPopulationDigest',
] as const;
const identityKeys = ['evaluatorId', 'evaluatorImageDigest', 'hostId'] as const;
export function hostedQualificationPayload(
  qualification: Omit<HostedQualification, 'evaluatorSignature' | 'reviews'>,
): string {
  return canonicalise({ kind: 'crb-hosted-qualification-v1', qualification });
}
export function hostedQualificationReviewPayload(
  qualification: Omit<HostedQualification, 'reviews'>,
): string {
  return canonicalise({
    kind: 'crb-hosted-qualification-review-v1',
    qualification,
    decision: 'approve',
  });
}
/** Verify externally observed host evidence and independent approvals. A local development run cannot attest itself. */
export function verifyHostedQualification(
  record: HostedQualification | null,
  expected: ExpectedHostingQualification,
  evaluatorPolicy: EvaluatorPolicy,
  reviewPolicy: ReviewPolicy,
  store: EvidenceStore,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  if (!record || typeof record !== 'object' || Array.isArray(record))
    return { valid: false, issues: ['missing hosted qualification'] };
  if (
    !ownKeys(record, [
      'schemaVersion',
      ...expectedKeys,
      ...identityKeys,
      'startedAt',
      'completedAt',
      'controls',
      'evaluatorSignature',
      'reviews',
    ]) ||
    record.schemaVersion !== 1 ||
    record.protocol !== OFFICIAL_PROTOCOL ||
    !isCommit(record.sourceCommit) ||
    !isFrozenDate(record.frozenAt) ||
    !isFrozenDate(record.startedAt) ||
    !isFrozenDate(record.completedAt) ||
    Date.parse(record.startedAt) < Date.parse(record.frozenAt) ||
    Date.parse(record.completedAt) < Date.parse(record.startedAt) ||
    !identifier(record.evaluatorId) ||
    !identifier(record.hostId) ||
    ![
      record.corpusDigest,
      record.taskPopulationDigest,
      record.operationsPopulationDigest,
      record.evaluatorImageDigest,
    ].every(isDigest) ||
    expectedKeys.some((key) => record[key] !== expected[key])
  )
    issues.push('host qualification freeze or identity mismatch');
  const { reviews, evaluatorSignature, ...body } = record;
  const signed = trustedEvaluatorSignature(
    evaluatorPolicy,
    record.evaluatorId,
    hostedQualificationPayload(body),
    evaluatorSignature,
  );
  issues.push(...signed.issues);
  issues.push(...reviewPolicyIssues(reviewPolicy));
  if (signed.authority && reviewPolicy && Array.isArray(reviewPolicy.authorities)) {
    const authority = signed.authority;
    const hostKey = String(
      createPublicKey(authority.publicKeyPem).export({ type: 'spki', format: 'pem' }),
    );
    const independent = {
      ...reviewPolicy,
      authorities: reviewPolicy.authorities.filter((r) => {
        try {
          return (
            r.organization !== authority.organization &&
            String(createPublicKey(r.publicKeyPem).export({ type: 'spki', format: 'pem' })) !==
              hostKey
          );
        } catch {
          return false;
        }
      }),
    };
    issues.push(
      ...independentReviewIssues(
        hostedQualificationReviewPayload({ ...body, evaluatorSignature }),
        reviews,
        independent,
      ),
    );
  } else issues.push('missing independent hosted qualification reviewers');
  const controls = Array.isArray(record.controls) ? record.controls : [];
  const proofHashes = new Set<string>();
  const resultHashes = new Set<string>();
  for (const id of HOSTING_CONTROLS) {
    const matches = controls.filter((c) => c?.id === id);
    const control = matches[0];
    if (
      matches.length !== 1 ||
      !control ||
      !ownKeys(control, ['id', 'proofDigest']) ||
      !isDigest(control.proofDigest) ||
      proofHashes.has(control.proofDigest)
    ) {
      issues.push(`missing or duplicate host control:${id}`);
      continue;
    }
    proofHashes.add(control.proofDigest);
    const proof = verifiedJson(store, control.proofDigest);
    if (
      !proof ||
      !ownKeys(proof, [
        'schemaVersion',
        'id',
        ...expectedKeys,
        ...identityKeys,
        'observedAt',
        'observations',
        'failures',
        'resultDigest',
      ]) ||
      proof.id !== id ||
      proof.schemaVersion !== 1 ||
      [...expectedKeys, ...identityKeys].some((key) => proof[key] !== record[key]) ||
      !isFrozenDate(proof.observedAt) ||
      Date.parse(proof.observedAt) < Date.parse(record.startedAt) ||
      Date.parse(proof.observedAt) > Date.parse(record.completedAt) ||
      typeof proof.observations !== 'number' ||
      !Number.isSafeInteger(proof.observations) ||
      proof.observations <= 0 ||
      proof.failures !== 0 ||
      !isDigest(proof.resultDigest) ||
      resultHashes.has(proof.resultDigest) ||
      !verifiedBytes(store, proof.resultDigest)?.length
    ) {
      issues.push(`invalid host control evidence:${id}`);
      continue;
    }
    resultHashes.add(proof.resultDigest);
  }
  if (
    controls.length !== HOSTING_CONTROLS.length ||
    controls.some((c) => !HOSTING_CONTROLS.includes(c?.id))
  )
    issues.push('unexpected host control');
  if ([...proofHashes].some((d) => resultHashes.has(d)))
    issues.push('host test proof reused as a result artifact');
  return { valid: issues.length === 0, issues };
}
