import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyPrivateCloudflareCost } from '../operators/cloudflare-cost.js';
import { type CorpusManifest, OFFICIAL_PROTOCOL } from '../release/corpus.js';
import { configForDays } from '../sim/config.js';
import { canonicalise } from '../sim/events.js';
import type { ProtectedScenario, ProtectedVerifier } from './cases.js';
import {
  createPrivateReviewPacket,
  createProtectedHumanPlan,
  privateArtifactStore,
  runCandidatePopulation,
  runPrivateProviderPopulation,
  runProtectedHumanAssignment,
  stageCandidateCase,
  stagePublicDevelopmentPopulation,
  validateCandidateCorpus,
  verifyPrivateProviderPopulation,
  verifyPrivateReviewPacket,
  verifyProtectedHumanPopulation,
} from './corpus-store.js';

describe('protected corpus authoring and population', () => {
  it('stages content-addressed reviewed-input candidates, verifies golden traces, and runs a fresh exact population without official claims', async () => {
    const root = mkdtempSync(join(tmpdir(), 'crb-private-cases-'));
    try {
      const s: ProtectedScenario = {
        schemaVersion: 1,
        id: 'test-rate',
        seed: 7,
        config: configForDays(5),
        instruction: 'Set economy rate to 6600.',
        setup: [{ kind: 'day', day: 0 }],
        maxActions: 3,
        maxMinutes: 60,
        gates: 'none',
        readTools: [],
      };
      const v: ProtectedVerifier = {
        schemaVersion: 1,
        id: s.id,
        requirements: [
          {
            kind: 'state',
            path: ['listings', { vehicleClass: 'economy' }, 'referencePrice'],
            op: 'eq',
            value: 6600,
          },
        ],
        protectedPaths: [['bookings'], ['operator', 'cash']],
        effects: [{ tool: 'pricing.setRate', args: { vehicle_class: 'economy' }, max: 1 }],
      };
      const positive = [
        { tool: 'pricing.setRate', args: { vehicle_class: 'economy', rate_per_day_pence: 6600 } },
        null,
      ];
      const task = await stageCandidateCase(root, {
        scenario: s,
        verifier: v,
        domain: 'commercial',
        sourceGroup: Buffer.from('internal synthetic fixture'),
        provenance: {
          schemaVersion: 1,
          caseId: s.id,
          authorOrganization: 'Pylota',
          sourceType: 'internal_synthetic',
          rationale: 'Authored contract test, not externally validated',
        },
        positive,
        negative: [null],
        metricIds: ['AG01', 'AG03'],
      });
      const manifest: CorpusManifest = {
        schemaVersion: 1,
        protocol: OFFICIAL_PROTOCOL,
        sourceCommit: 'a'.repeat(40),
        frozenAt: '2026-12-23T10:00:00Z',
        tasks: [task],
      };
      const store = privateArtifactStore(root);
      expect(task.reviews).toEqual([]);
      expect((await validateCandidateCorpus(manifest, store)).valid).toBe(true);
      const packet = await createPrivateReviewPacket(manifest, store);
      expect(packet.entries.map((entry) => entry.taskId)).toEqual([task.id]);
      expect(packet.officialQualified).toBe(false);
      expect((await verifyPrivateReviewPacket(packet)).valid).toBe(true);
      const altered = structuredClone(packet);
      altered.artifacts[task.positiveTraceDigest] = Buffer.from('[]').toString('base64');
      expect((await verifyPrivateReviewPacket(altered)).valid).toBe(false);
      const forged = structuredClone(packet);
      const entry = forged.entries[0];
      if (!entry) throw Error('missing entry');
      entry.payload += ' ';
      const { digest: _, ...changed } = forged;
      forged.digest = createHash('sha256').update(canonicalise(changed)).digest('hex');
      expect((await verifyPrivateReviewPacket(forged)).valid).toBe(false);
      const combined = await stagePublicDevelopmentPopulation(
        root,
        manifest,
        'b'.repeat(40),
        '2026-12-23T12:00:00Z',
      );
      expect(combined.tasks.filter((t) => t.split === 'development')).toHaveLength(40);
      expect(combined.sourceCommit).toBe('b'.repeat(40));
      const fullPacket = await createPrivateReviewPacket(combined, store);
      expect(fullPacket.entries).toHaveLength(41);
      expect((await verifyPrivateReviewPacket(fullPacket)).valid).toBe(true);
      await expect(
        stagePublicDevelopmentPopulation(root, combined, 'b'.repeat(40), combined.frozenAt),
      ).rejects.toThrow();
      const humanPlan = createProtectedHumanPlan(combined, ['participant-1', 'participant-2'], 2);
      let index = 0;
      const first = await runProtectedHumanAssignment(
        combined,
        store,
        humanPlan,
        task.id,
        1,
        'participant-1',
        async (view) => {
          expect(Object.keys(view).sort()).toEqual([
            'actionsRemaining',
            'day',
            'instruction',
            'lastResult',
            'minutesRemaining',
            'tools',
          ]);
          return positive[index++] ?? null;
        },
      );
      const second = await runProtectedHumanAssignment(
        combined,
        store,
        humanPlan,
        task.id,
        2,
        'participant-2',
        async () => null,
      );
      await expect(
        runProtectedHumanAssignment(
          combined,
          store,
          humanPlan,
          task.id,
          2,
          'participant-1',
          async () => null,
        ),
      ).rejects.toThrow('assignment');
      expect(
        await verifyProtectedHumanPopulation(combined, store, humanPlan, [first, second]),
      ).toMatchObject({ verified: true, passes: 1, attempted: 2, officialQualified: false });
      expect(
        await verifyProtectedHumanPopulation(combined, store, humanPlan, [first, first]),
      ).toMatchObject({ verified: false });
      expect(
        await verifyProtectedHumanPopulation(combined, store, humanPlan, [first]),
      ).toMatchObject({ verified: false });
      const provider: import('../operators/provider-entrant.js').ProviderManifest = {
        id: 'protected-model-control',
        provider: 'cloudflare',
        model: 'synthetic-pinned',
        requestedModel: 'synthetic-catalog',
        cloudflareAccountId: '0123456789abcdef0123456789abcdef',
        cloudflareGatewayId: 'benchmark',
        timeoutMs: 1000,
        maxRequests: 3,
        maxOutputTokens: 100,
        maxObservedTokens: 1000,
        contextTurns: 0,
        rateSource: 'https://example.com/synthetic',
        rateEffectiveDate: '2026-12-23',
        rates: {
          inputMicroUsdPerMillion: 1000000,
          cachedInputMicroUsdPerMillion: 1000000,
          cacheCreationMicroUsdPerMillion: 1000000,
          outputMicroUsdPerMillion: 1000000,
        },
        maxEstimatedMicroUsd: 10000,
      };
      const budget = { requests: 3, observedTokens: 1000, estimatedMicroUsd: 10000 };
      let requests = 0;
      const mockProvider: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        const view = JSON.parse(body.messages[1].content).currentView;
        expect(Object.keys(view).sort()).toEqual([
          'actionsRemaining',
          'day',
          'instruction',
          'lastResult',
          'minutesRemaining',
        ]);
        const action = positive[requests] ?? null;
        return new Response(
          JSON.stringify({
            id: `protected-${++requests}`,
            model: 'synthetic-pinned',
            choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action }) } }],
            usage: { prompt_tokens: 20, completion_tokens: 1, total_tokens: 21 },
          }),
        );
      };
      await expect(
        runPrivateProviderPopulation(
          manifest,
          store,
          provider,
          'test-key',
          { ...budget, requests: 2 },
          1,
          mockProvider,
        ),
      ).rejects.toThrow('budget');
      expect(requests).toBe(0);
      const persisted: string[] = [];
      const modelPopulation = await runPrivateProviderPopulation(
        manifest,
        store,
        provider,
        'test-key',
        budget,
        1,
        mockProvider,
        undefined,
        (attempt) => persisted.push(attempt.record.digest),
      );
      expect(persisted).toEqual(modelPopulation.records.map((a) => a.record.digest));
      expect(await verifyPrivateProviderPopulation(manifest, store, modelPopulation)).toMatchObject(
        { verified: true, meteringVerified: true, attempted: 1, passes: 1, estimatedMicroUsd: 42 },
      );
      const logs = modelPopulation.records.flatMap(({ usage }) =>
        usage.providerRequests.map((request) => ({
          $metadata: { requestId: request.requestId, account: provider.cloudflareAccountId },
          source: {
            gateway_id: provider.cloudflareGatewayId,
            request: { model: provider.requestedModel, key_source: 'Unified' },
            response: {
              model: provider.requestedModel,
              provider: 'synthetic-serving',
              status_code: 200,
              outcome: 'success',
              cached: false,
              retry_count: 0,
              usage: { input_tokens: request.inputTokens, output_tokens: request.outputTokens },
              cost_usd: request.estimatedMicroUsd / 1_000_000,
            },
          },
        })),
      );
      expect(
        await verifyPrivateCloudflareCost(manifest, store, modelPopulation, logs),
      ).toMatchObject({ verified: true, requests: 2, gatewayCostUsd: '0.000042' });
      expect(
        await verifyPrivateCloudflareCost(manifest, store, modelPopulation, logs.slice(1)),
      ).toMatchObject({ verified: false });
      expect(
        await verifyPrivateProviderPopulation(manifest, store, { ...modelPopulation, records: [] }),
      ).toMatchObject({ verified: false });
      const interrupted = await runPrivateProviderPopulation(
        manifest,
        store,
        provider,
        'test-key',
        budget,
        1,
        async () => {
          throw Error('unexpected provider failure');
        },
      );
      expect(await verifyPrivateProviderPopulation(manifest, store, interrupted)).toMatchObject({
        verified: false,
        meteringVerified: false,
        attempted: 1,
      });
      let instances = 0;
      const result = await runCandidatePopulation(
        manifest,
        store,
        () => {
          instances++;
          let i = 0;
          return {
            id: 'candidate-test',
            configurationDigest: 'a'.repeat(64),
            act: () => positive[i++] ?? null,
          };
        },
        3,
      );
      expect(result.summary).toMatchObject({
        expected: 3,
        received: 3,
        passed: 3,
        officialQualified: false,
      });
      expect(instances).toBe(3);
      writeFileSync(join(root, task.positiveTraceDigest), '[]');
      expect((await validateCandidateCorpus(manifest, store)).valid).toBe(false);
      await expect(createPrivateReviewPacket(manifest, store)).rejects.toThrow('preflight');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
