import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { OFFICIAL_PROTOCOL } from './corpus.js';
import {
  type EvaluationReceipt,
  type EvaluatorPolicy,
  type ExpectedEvaluation,
  evaluateSignedEvidence,
  receiptPayload,
} from './signed-evidence.js';

function fixture() {
  const pair = generateKeyPairSync('ed25519');
  const policy: EvaluatorPolicy = {
    schemaVersion: 1,
    authorities: [
      {
        id: 'test-evaluator',
        organization: 'test-independent-university',
        sponsorAffiliated: false,
        publicKeyPem: String(pair.publicKey.export({ format: 'pem', type: 'spki' })),
      },
    ],
  };
  const bytes = new Map<string, Buffer>();
  const put = (value: unknown) => {
    const data = Buffer.from(JSON.stringify(value));
    const hash = createHash('sha256').update(data).digest('hex');
    bytes.set(hash, data);
    return hash;
  };
  const coordinate = { taskId: 'protected-example', attempt: 1 };
  const expected: ExpectedEvaluation = {
    protocol: OFFICIAL_PROTOCOL,
    sourceCommit: 'a'.repeat(40),
    frozenAt: '2026-12-22T10:00:00Z',
    track: 'tasks',
    entrantId: 'llm',
    populationDigest: 'b'.repeat(64),
    coordinates: [coordinate],
  };
  const entrantDigest = 'c'.repeat(64);
  const imageDigest = 'd'.repeat(64);
  const runArtifactDigest = put({ simulated: 'test-only-run' });
  const replayProofDigest = put({
    schemaVersion: 1,
    protocol: OFFICIAL_PROTOCOL,
    sourceCommit: expected.sourceCommit,
    track: 'tasks',
    coordinate,
    entrantDigest,
    evaluatorImageDigest: imageDigest,
    runArtifactDigest,
    verified: true,
  });
  const provider = {
    provider: 'fixture-provider',
    modelRevision: 'fixture-model',
    requestId: 'request-1',
    role: 'coordinator',
    inputTokens: 100,
    outputTokens: 25,
    costMicroUsd: 5000,
  };
  const usageDigest = put({
    schemaVersion: 1,
    source: 'evaluator_meter',
    coordinate,
    providerRequests: [
      { ...provider, evidenceDigest: put({ ...provider, source: 'provider_native' }) },
    ],
    humanSeconds: 0,
    interventions: 0,
    manualOutcomes: 0,
    automatedOutcomes: 1,
    pendingReviewItems: 0,
    infrastructureMicroUsd: 100,
    counterpartyMicroUsd: 50,
    graderMicroUsd: 20,
    entrantOtherMicroUsd: 0,
    wallClockMs: 1200,
  });
  const aggregateReportDigest = put({ fixture: 'aggregate' });
  const unsigned = {
    schemaVersion: 1 as const,
    protocol: OFFICIAL_PROTOCOL,
    sourceCommit: expected.sourceCommit,
    track: 'tasks' as const,
    entrantId: expected.entrantId,
    entrantDigest,
    populationDigest: expected.populationDigest,
    evaluatorId: 'test-evaluator',
    evaluatorImageDigest: imageDigest,
    startedAt: '2026-12-22T11:00:00Z',
    completedAt: '2026-12-22T11:05:00Z',
    aggregateReportDigest,
    cells: [{ coordinate, runArtifactDigest, replayProofDigest, usageDigest }],
  };
  const seal = (value: Omit<EvaluationReceipt, 'signature'>): EvaluationReceipt => ({
    ...value,
    signature: sign(null, Buffer.from(receiptPayload(value)), pair.privateKey).toString('base64'),
  });
  return {
    policy,
    bytes,
    expected,
    seal,
    unsigned,
    receipt: seal(unsigned),
    store: (digest: string) => bytes.get(digest) ?? null,
    put,
  };
}
describe('independent signed evaluator evidence', () => {
  it('verifies content-addressed receipts and derives exact provider and human metering', () => {
    const f = fixture();
    const result = evaluateSignedEvidence(f.receipt, f.expected, f.policy, f.store);
    expect(result).toMatchObject({
      valid: true,
      issues: [],
      metrics: {
        EFF01: {
          inputTokens: 100,
          outputTokens: 25,
          entrantMicroUsd: 5000,
          infrastructureMicroUsd: 100,
          totalMicroUsd: 5170,
        },
        EFF03: { humanSeconds: 0, automatedOutcomes: 1, manualOutcomes: 0 },
      },
    });
  });
  it('rejects a duplicate provider charge even if the enclosing receipt was signed', () => {
    const f = fixture();
    const cell = f.unsigned.cells[0];
    if (!cell) throw Error('missing cell');
    const original = f.bytes.get(cell.usageDigest);
    if (!original) throw Error('missing usage');
    const usage = JSON.parse(original.toString());
    usage.providerRequests.push(usage.providerRequests[0]);
    const changed = f.seal({ ...f.unsigned, cells: [{ ...cell, usageDigest: f.put(usage) }] });
    expect(evaluateSignedEvidence(changed, f.expected, f.policy, f.store)).toMatchObject({
      valid: false,
      metrics: null,
    });
  });
  it('rejects modified receipts, empty trust roots, duplicate cells and missing or changed evidence bytes', () => {
    const f = fixture();
    const check = (receipt: EvaluationReceipt, policy = f.policy) =>
      evaluateSignedEvidence(receipt, f.expected, policy, f.store);
    expect(check({ ...f.receipt, entrantId: 'different' }).valid).toBe(false);
    expect(check(f.receipt, { schemaVersion: 1, authorities: [] }).valid).toBe(false);
    expect(
      check(f.seal({ ...f.unsigned, cells: [...f.unsigned.cells, ...f.unsigned.cells] })).valid,
    ).toBe(false);
    const cell = f.receipt.cells[0];
    if (!cell) throw Error('fixture missing');
    f.bytes.set(cell.usageDigest, Buffer.from('{}'));
    expect(check(f.receipt).valid).toBe(false);
  });
});

it('binds a signed receipt to the qualified host when required by the frozen evaluation', () => {
  const f = fixture();
  const hostQualificationDigest = 'e'.repeat(64);
  const expected = { ...f.expected, hostQualificationDigest };
  expect(evaluateSignedEvidence(f.receipt, expected, f.policy, f.store).valid).toBe(false);
  const sealed = f.seal({ ...f.unsigned, hostQualificationDigest });
  expect(evaluateSignedEvidence(sealed, expected, f.policy, f.store).valid).toBe(true);
  expect(
    evaluateSignedEvidence(
      sealed,
      { ...expected, hostQualificationDigest: 'f'.repeat(64) },
      f.policy,
      f.store,
    ).valid,
  ).toBe(false);
});
