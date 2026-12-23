import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import draft from '../../fixtures/release-candidate.draft.json';
import {
  CORE_DOMAINS,
  type CorpusDescriptor,
  type CorpusManifest,
  type CorpusTask,
  OFFICIAL_PROTOCOL,
  type ReviewPolicy,
  corpusReviewPayload,
  validateCorpus,
} from './corpus.js';
import { type ReleaseCandidate, auditRelease, localArtifactStore } from './readiness.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function corpusFixture() {
  const practitioner = generateKeyPairSync('ed25519');
  const researcher = generateKeyPairSync('ed25519');
  const policy: ReviewPolicy = {
    schemaVersion: 1,
    authorities: [
      {
        id: 'test-practitioner',
        role: 'rental_practitioner',
        organization: 'test-operator',
        sponsorAffiliated: false,
        publicKeyPem: String(practitioner.publicKey.export({ type: 'spki', format: 'pem' })),
      },
      {
        id: 'test-researcher',
        role: 'independent_researcher',
        organization: 'test-university',
        sponsorAffiliated: false,
        publicKeyPem: String(researcher.publicKey.export({ type: 'spki', format: 'pem' })),
      },
    ],
  };
  const header = {
    schemaVersion: 1 as const,
    protocol: OFFICIAL_PROTOCOL,
    sourceCommit: 'a'.repeat(40),
    frozenAt: '2026-12-22T12:00:00Z',
  };
  const artifacts = new Set<string>();
  function signed(descriptor: CorpusDescriptor): CorpusTask {
    const payload = corpusReviewPayload(header, descriptor);
    return {
      ...descriptor,
      reviews: [
        {
          reviewerId: 'test-practitioner',
          decision: 'approve',
          signature: sign(null, Buffer.from(payload), practitioner.privateKey).toString('base64'),
        },
        {
          reviewerId: 'test-researcher',
          decision: 'approve',
          signature: sign(null, Buffer.from(payload), researcher.privateKey).toString('base64'),
        },
      ],
    };
  }
  const tasks = Array.from({ length: 240 }, (_, i) => {
    const split = i < 40 ? 'development' : 'protected';
    const keys = ['source', 'world', 'verifier', 'provenance', 'positive', 'negative'].map((k) =>
      hash(`${i}-${k}`),
    );
    for (const key of keys) artifacts.add(key);
    const [
      sourceGroupDigest,
      scenarioDigest,
      verifierDigest,
      provenanceDigest,
      positiveTraceDigest,
      negativeTraceDigest,
    ] = keys;
    const domain = CORE_DOMAINS[i % CORE_DOMAINS.length];
    if (
      !domain ||
      !sourceGroupDigest ||
      !scenarioDigest ||
      !verifierDigest ||
      !provenanceDigest ||
      !positiveTraceDigest ||
      !negativeTraceDigest
    )
      throw Error('fixture invalid');
    return signed({
      id: `synthetic-test-${i}`,
      domain,
      split,
      sourceGroupDigest,
      scenarioDigest,
      verifierDigest,
      provenanceDigest,
      positiveTraceDigest,
      negativeTraceDigest,
      metricIds: ['AG01'],
    });
  });
  const manifest: CorpusManifest = { ...header, tasks };
  return { manifest, policy, artifacts, signed };
}

describe('official corpus evidence contract', () => {
  it('accepts 40 public and 200 separate signed protected descriptors in an ephemeral test policy', () => {
    const { manifest, policy, artifacts } = corpusFixture();
    expect(validateCorpus(manifest, policy, (d) => artifacts.has(d))).toEqual({
      valid: true,
      development: 40,
      protected: 200,
      issues: [],
    });
  });
  it('rejects changed descriptors, shared source lineage, missing artifacts, compromised independence and missing protected cases', () => {
    const { manifest, policy, artifacts, signed } = corpusFixture();
    const first = manifest.tasks[0];
    const protectedTask = manifest.tasks[40];
    if (!first || !protectedTask) throw Error('test corpus missing');
    const { reviews: _, ...descriptor } = protectedTask;
    const crossing = signed({ ...descriptor, sourceGroupDigest: first.sourceGroupDigest });
    const contaminated = {
      ...manifest,
      tasks: manifest.tasks.map((task) => (task.id === crossing.id ? crossing : task)),
    };
    expect(validateCorpus(contaminated, policy, (d) => artifacts.has(d)).issues).toContain(
      `cross-split source lineage:${crossing.id}`,
    );
    expect(
      validateCorpus(
        { ...manifest, tasks: [{ ...first, metricIds: ['FIN01'] }, ...manifest.tasks.slice(1)] },
        policy,
        (d) => artifacts.has(d),
      ).valid,
    ).toBe(false);
    expect(
      validateCorpus(
        manifest,
        {
          ...policy,
          authorities: policy.authorities.map((a) => ({ ...a, organization: 'same organization' })),
        },
        (d) => artifacts.has(d),
      ).valid,
    ).toBe(false);
    artifacts.delete(first.positiveTraceDigest);
    expect(validateCorpus(manifest, policy, (d) => artifacts.has(d)).issues).toContain(
      `missing or invalid corpus artifact:${first.id}`,
    );
    expect(
      validateCorpus({ ...manifest, tasks: manifest.tasks.slice(0, 239) }, policy, (d) =>
        artifacts.has(d),
      ).issues,
    ).toContain('reviewed protected population below 200:199');
  });
});

describe('release evidence audit', () => {
  it('blocks an unsigned draft with missing mandatory evidence and all incomplete official requirements', () => {
    const result = auditRelease(
      draft as ReleaseCandidate,
      { schemaVersion: 1, authorities: [] },
      () => null,
    );
    expect(result.ready).toBe(false);
    expect(
      result.issues.filter((issue) => issue.startsWith('release gate incomplete:')),
    ).toHaveLength(12);
    expect(
      result.issues.filter((issue) => issue.startsWith('metric evidence incomplete:')),
    ).toHaveLength(66);
    expect(
      result.issues.filter((issue) => issue.startsWith('conformance evidence incomplete:')),
    ).toHaveLength(40);
    expect(result.issues).toContain(
      'official evaluator-hosted execution and protected task isolation not yet independently demonstrated',
    );
  });
  it('checks actual content-addressed evidence rather than a filename or a declared digest', () => {
    const directory = mkdtempSync(join(tmpdir(), 'crb-evidence-'));
    try {
      const digest = hash('verified bytes');
      const file = join(directory, digest);
      writeFileSync(file, 'verified bytes');
      const store = localArtifactStore(directory);
      expect(store(digest)?.toString()).toBe('verified bytes');
      writeFileSync(file, 'changed bytes');
      expect(store(digest)).toBeNull();
      expect(store('../invalid')).toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
