import { createPublicKey, verify } from 'node:crypto';
import { metricCatalog } from '../score/metrics.js';
import { canonicalise } from '../sim/events.js';

export const CORE_DOMAINS = [
  'reservations',
  'handover',
  'fleet',
  'maintenance',
  'commercial',
  'finance',
  'customer',
  'risk',
  'workforce_vendors',
  'analytics',
  'continuity',
] as const;
export const OFFICIAL_PROTOCOL = 'crb-official-1.0-candidate';
export type Domain = (typeof CORE_DOMAINS)[number];
export interface ReviewAuthority {
  readonly id: string;
  readonly role: 'rental_practitioner' | 'independent_researcher';
  readonly organization: string;
  readonly sponsorAffiliated: boolean;
  readonly publicKeyPem: string;
}
export interface ReviewPolicy {
  readonly schemaVersion: 1;
  readonly authorities: readonly ReviewAuthority[];
}
export interface Review {
  readonly reviewerId: string;
  readonly decision: 'approve';
  readonly signature: string;
}
export interface CorpusDescriptor {
  readonly id: string;
  readonly domain: Domain;
  readonly split: 'development' | 'protected';
  readonly sourceGroupDigest: string;
  readonly scenarioDigest: string;
  readonly verifierDigest: string;
  readonly provenanceDigest: string;
  readonly positiveTraceDigest: string;
  readonly negativeTraceDigest: string;
  readonly metricIds: readonly string[];
}
export interface CorpusTask extends CorpusDescriptor {
  readonly reviews: readonly Review[];
}
export interface CorpusManifest {
  readonly schemaVersion: 1;
  readonly protocol: string;
  readonly sourceCommit: string;
  readonly frozenAt: string;
  readonly tasks: readonly CorpusTask[];
}
export type ArtifactExists = (digest: string) => boolean;
export const isDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const isCommit = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
export const isFrozenDate = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value.replace(/(?<!\.\d{3})Z$/, '.000Z');

export function reviewPolicyIssues(policy: ReviewPolicy): string[] {
  if (!policy || policy.schemaVersion !== 1 || !Array.isArray(policy.authorities))
    return ['invalid reviewed authority policy'];
  const issues: string[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const authority of policy.authorities) {
    try {
      if (
        !authority.id ||
        !authority.organization ||
        authority.sponsorAffiliated !== false ||
        !['rental_practitioner', 'independent_researcher'].includes(authority.role) ||
        ids.has(authority.id)
      )
        throw Error('invalid authority');
      const key = createPublicKey(authority.publicKeyPem);
      if (key.asymmetricKeyType !== 'ed25519') throw Error('invalid signing key');
      const normalized = String(key.export({ type: 'spki', format: 'pem' }));
      if (keys.has(normalized)) throw Error('duplicate signing key');
      ids.add(authority.id);
      keys.add(normalized);
    } catch {
      issues.push(`invalid authority:${authority?.id ?? 'unknown'}`);
    }
  }
  if (
    !policy.authorities.some((a) => a?.role === 'rental_practitioner') ||
    !policy.authorities.some((a) => a?.role === 'independent_researcher')
  )
    issues.push('independent review authorities not configured');
  return issues;
}

/** Review signatures bind the reviewed content and its frozen protocol, not just the task ID. */
export function corpusReviewPayload(
  manifest: Pick<CorpusManifest, 'protocol' | 'sourceCommit' | 'frozenAt'>,
  task: CorpusDescriptor,
): string {
  return canonicalise({
    kind: 'crb-corpus-review-v1',
    protocol: manifest.protocol,
    sourceCommit: manifest.sourceCommit,
    frozenAt: manifest.frozenAt,
    task,
    decision: 'approve',
  });
}

export function independentReviewIssues(
  payload: string,
  reviews: readonly Review[],
  policy: ReviewPolicy,
): string[] {
  if (!Array.isArray(reviews) || !policy || !Array.isArray(policy.authorities))
    return ['missing independent reviews'];
  const issues: string[] = [];
  const approved: ReviewAuthority[] = [];
  const seen = new Set<string>();
  for (const review of reviews) {
    const authority = policy.authorities.find((a) => a?.id === review?.reviewerId);
    try {
      if (
        !authority ||
        seen.has(review.reviewerId) ||
        authority.sponsorAffiliated !== false ||
        review.decision !== 'approve' ||
        typeof review.signature !== 'string' ||
        !/^[A-Za-z0-9+/]{86}==$/.test(review.signature)
      )
        throw Error('invalid review');
      if (
        !verify(
          null,
          Buffer.from(payload),
          createPublicKey(authority.publicKeyPem),
          Buffer.from(review.signature, 'base64'),
        )
      )
        throw Error('invalid signature');
      seen.add(review.reviewerId);
      approved.push(authority);
    } catch {
      issues.push(`invalid review:${review?.reviewerId ?? 'unknown'}`);
    }
  }
  if (
    !approved.some(
      (a) =>
        a.role === 'rental_practitioner' &&
        approved.some(
          (b) =>
            b.role === 'independent_researcher' &&
            a.id !== b.id &&
            a.organization !== b.organization,
        ),
    )
  )
    issues.push('need independent practitioner and research approval from distinct organizations');
  return issues;
}

export function validateCorpus(
  manifest: CorpusManifest,
  policy: ReviewPolicy,
  hasArtifact: ArtifactExists,
) {
  const issues = reviewPolicyIssues(policy);
  if (
    !manifest ||
    manifest.schemaVersion !== 1 ||
    manifest.protocol !== OFFICIAL_PROTOCOL ||
    !isCommit(manifest.sourceCommit) ||
    !isFrozenDate(manifest.frozenAt) ||
    !Array.isArray(manifest.tasks)
  )
    return {
      valid: false,
      development: 0,
      protected: 0,
      issues: [...issues, 'invalid corpus manifest'],
    };
  const ids = new Set<string>();
  const scenarioDigests = new Set<string>();
  const lineage = new Map<string, string>();
  const protectedDomains = new Set<Domain>();
  let development = 0;
  let protectedCount = 0;
  for (const task of manifest.tasks) {
    if (
      !task ||
      typeof task.id !== 'string' ||
      !task.id ||
      task.id.length > 128 ||
      !CORE_DOMAINS.includes(task.domain) ||
      !['development', 'protected'].includes(task.split)
    ) {
      issues.push('invalid corpus task descriptor');
      continue;
    }
    if (ids.has(task.id) || scenarioDigests.has(task.scenarioDigest))
      issues.push(`duplicate scenario:${task.id}`);
    ids.add(task.id);
    scenarioDigests.add(task.scenarioDigest);
    if (task.split === 'development') development++;
    else {
      protectedCount++;
      protectedDomains.add(task.domain);
    }
    if (lineage.has(task.sourceGroupDigest) && lineage.get(task.sourceGroupDigest) !== task.split)
      issues.push(`cross-split source lineage:${task.id}`);
    lineage.set(task.sourceGroupDigest, task.split);
    const digests = [
      task.sourceGroupDigest,
      task.scenarioDigest,
      task.verifierDigest,
      task.provenanceDigest,
      task.positiveTraceDigest,
      task.negativeTraceDigest,
    ];
    if (
      task.positiveTraceDigest === task.negativeTraceDigest ||
      digests.some((d) => !isDigest(d) || !hasArtifact(d))
    )
      issues.push(`missing or invalid corpus artifact:${task.id}`);
    if (
      !Array.isArray(task.metricIds) ||
      task.metricIds.length === 0 ||
      new Set(task.metricIds).size !== task.metricIds.length ||
      task.metricIds.some((id: unknown) => !metricCatalog.some((m) => m.id === id))
    )
      issues.push(`invalid metric mapping:${task.id}`);
    const { reviews, ...descriptor } = task;
    issues.push(
      ...independentReviewIssues(corpusReviewPayload(manifest, descriptor), reviews, policy).map(
        (i) => `${task.id}:${i}`,
      ),
    );
  }
  if (development < 40) issues.push(`reviewed development population below 40:${development}`);
  if (protectedCount < 200)
    issues.push(`reviewed protected population below 200:${protectedCount}`);
  for (const domain of CORE_DOMAINS)
    if (!protectedDomains.has(domain)) issues.push(`protected domain uncovered:${domain}`);
  return { valid: issues.length === 0, development, protected: protectedCount, issues };
}
