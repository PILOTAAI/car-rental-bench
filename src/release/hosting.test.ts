import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { expect, it } from 'vitest';
import draft from '../../fixtures/release-candidate.draft.json';
import { OFFICIAL_PROTOCOL, type ReviewPolicy } from './corpus.js';
import {
  type ExpectedHostingQualification,
  HOSTING_CONTROLS,
  type HostedQualification,
  hostedQualificationPayload,
  hostedQualificationReviewPayload,
  verifyHostedQualification,
} from './hosting.js';
import { type ReleaseCandidate, auditRelease, releaseHostingExpectation } from './readiness.js';
import type { EvaluatorPolicy } from './signed-evidence.js';

function fixture(override?: ExpectedHostingQualification) {
  const host = generateKeyPairSync('ed25519');
  const practitioner = generateKeyPairSync('ed25519');
  const researcher = generateKeyPairSync('ed25519');
  const pem = (key: typeof host.publicKey) => String(key.export({ type: 'spki', format: 'pem' }));
  const evaluatorPolicy: EvaluatorPolicy = {
    schemaVersion: 1,
    authorities: [
      {
        id: 'host',
        organization: 'independent-host',
        sponsorAffiliated: false,
        publicKeyPem: pem(host.publicKey),
      },
    ],
  };
  const reviewPolicy: ReviewPolicy = {
    schemaVersion: 1,
    authorities: [
      {
        id: 'practitioner',
        role: 'rental_practitioner',
        organization: 'rental-operator',
        sponsorAffiliated: false,
        publicKeyPem: pem(practitioner.publicKey),
      },
      {
        id: 'researcher',
        role: 'independent_researcher',
        organization: 'research-lab',
        sponsorAffiliated: false,
        publicKeyPem: pem(researcher.publicKey),
      },
    ],
  };
  const blobs = new Map<string, Buffer>();
  const put = (value: unknown) => {
    const data = Buffer.from(JSON.stringify(value));
    const digest = createHash('sha256').update(data).digest('hex');
    blobs.set(digest, data);
    return digest;
  };
  const expected = override ?? {
    protocol: OFFICIAL_PROTOCOL,
    sourceCommit: 'a'.repeat(40),
    frozenAt: '2026-12-23T08:00:00Z',
    corpusDigest: 'b'.repeat(64),
    taskPopulationDigest: 'c'.repeat(64),
    operationsPopulationDigest: 'd'.repeat(64),
  };
  const identity = {
    evaluatorId: 'host',
    hostId: 'test-host',
    evaluatorImageDigest: 'e'.repeat(64),
  };
  const qualification = {
    schemaVersion: 1 as const,
    ...expected,
    ...identity,
    startedAt: '2026-12-23T09:00:00Z',
    completedAt: '2026-12-23T10:00:00Z',
    controls: HOSTING_CONTROLS.map((id) => ({
      id,
      proofDigest: put({
        schemaVersion: 1,
        id,
        ...expected,
        ...identity,
        observedAt: '2026-12-23T09:30:00Z',
        observations: 1,
        failures: 0,
        resultDigest: put({ fixture: id }),
      }),
    })),
  };
  function attest(body = qualification, review = true): HostedQualification {
    const evaluatorSignature = sign(
      null,
      Buffer.from(hostedQualificationPayload(body)),
      host.privateKey,
    ).toString('base64');
    const unsigned = { ...body, evaluatorSignature };
    const reviewPayload = hostedQualificationReviewPayload(unsigned);
    return {
      ...unsigned,
      reviews: review
        ? [
            {
              reviewerId: 'practitioner',
              decision: 'approve',
              signature: sign(null, Buffer.from(reviewPayload), practitioner.privateKey).toString(
                'base64',
              ),
            },
            {
              reviewerId: 'researcher',
              decision: 'approve',
              signature: sign(null, Buffer.from(reviewPayload), researcher.privateKey).toString(
                'base64',
              ),
            },
          ]
        : [],
    };
  }
  return {
    expected,
    qualification,
    attest,
    evaluatorPolicy,
    reviewPolicy,
    put,
    store: (digest: string) => blobs.get(digest) ?? null,
    blobs,
  };
}

it('requires actual linked hosting control artifacts, an appointed evaluator signature and independent reviewer approvals', () => {
  const f = fixture();
  const verify = (record: HostedQualification) =>
    verifyHostedQualification(record, f.expected, f.evaluatorPolicy, f.reviewPolicy, f.store);
  expect(verify(f.attest())).toMatchObject({ valid: true, issues: [] });
  expect(verify(f.attest(f.qualification, false)).valid).toBe(false);
  expect(
    verify(f.attest({ ...f.qualification, controls: f.qualification.controls.slice(1) })).valid,
  ).toBe(false);
  expect(verify({ ...f.attest(), hostId: 'different-host' }).valid).toBe(false);
  const first = f.qualification.controls[0];
  if (!first) throw Error('missing control');
  f.blobs.delete(first.proofDigest);
  expect(verify(f.attest()).valid).toBe(false);
});

it('rejects a host qualification for a different frozen population or one reviewed by an organization operating the host', () => {
  const f = fixture();
  expect(
    verifyHostedQualification(
      f.attest(),
      { ...f.expected, taskPopulationDigest: 'f'.repeat(64) },
      f.evaluatorPolicy,
      f.reviewPolicy,
      f.store,
    ).valid,
  ).toBe(false);
  const conflictedPolicy = {
    ...f.reviewPolicy,
    authorities: f.reviewPolicy.authorities.map((r) =>
      r.role === 'independent_researcher' ? { ...r, organization: 'independent-host' } : r,
    ),
  };
  expect(
    verifyHostedQualification(f.attest(), f.expected, f.evaluatorPolicy, conflictedPolicy, f.store)
      .valid,
  ).toBe(false);
});

it('uses validated hosting evidence in the release audit while retaining all other unmet gates', () => {
  const candidate: ReleaseCandidate = {
    ...(draft as ReleaseCandidate),
    sourceCommit: 'a'.repeat(40),
    frozenAt: '2026-12-23T08:00:00Z',
    corpus: {
      ...(draft as ReleaseCandidate).corpus,
      sourceCommit: 'a'.repeat(40),
      frozenAt: '2026-12-23T08:00:00Z',
    },
  };
  const f = fixture(releaseHostingExpectation(candidate));
  const qualification = f.attest();
  const hostingQualificationDigest = f.put(qualification);
  const withHosting: ReleaseCandidate = {
    ...candidate,
    hostingQualificationDigest,
    gates: candidate.gates.map((g) =>
      g.id === 'evaluation'
        ? { ...g, status: 'complete', artifacts: [hostingQualificationDigest] }
        : g,
    ),
  };
  const result = auditRelease(withHosting, f.reviewPolicy, f.store, f.evaluatorPolicy);
  expect(result.ready).toBe(false);
  expect(result.issues.some((i) => i.startsWith('hosting:'))).toBe(false);
  expect(result.issues).not.toContain('release gate incomplete:evaluation');
  expect(result.issues).toContain('official baseline incomplete:pylota');
  expect(result.issues).toContain('release gate incomplete:simulator');
  expect(
    auditRelease(
      { ...withHosting, hostingQualificationDigest: '' },
      f.reviewPolicy,
      f.store,
      f.evaluatorPolicy,
    ).issues,
  ).toContain('hosting:missing hosted qualification');
});
