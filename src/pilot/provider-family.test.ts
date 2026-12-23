import { describe, expect, it } from 'vitest';
import { ProviderEntrant, type ProviderManifest } from '../operators/provider-entrant.js';
import { runTask } from '../tasks/development.js';
import { providerFamilyTasks, verifyProviderFamilyPopulation } from './provider-family.js';
const manifest: ProviderManifest = {
  id: 'family-control',
  provider: 'openai',
  model: 'synthetic',
  timeoutMs: 1000,
  maxRequests: 1,
  maxOutputTokens: 100,
  maxObservedTokens: 1000,
  contextTurns: 0,
  rateSource: 'https://example.com/rates',
  rateEffectiveDate: '2026-12-23',
  rates: {
    inputMicroUsdPerMillion: 1000000,
    cachedInputMicroUsdPerMillion: 1000000,
    cacheCreationMicroUsdPerMillion: 1000000,
    outputMicroUsdPerMillion: 1000000,
  },
  maxEstimatedMicroUsd: 1000,
};
describe('matched family model population', () => {
  it('requires exactly one replay-valid, metered attempt per public family and rejects missing or duplicate attempts', async () => {
    expect(providerFamilyTasks).toHaveLength(39);
    const pairs = [];
    for (const task of providerFamilyTasks) {
      const entrant = new ProviderEntrant(
        manifest,
        'test-key',
        async () =>
          new Response(
            JSON.stringify({
              id: `synthetic-${task.id}`,
              model: 'synthetic',
              choices: [{ finish_reason: 'stop', message: { content: '{"action":null}' } }],
              usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
            }),
          ),
      );
      const bundle = await runTask(task, entrant, 1);
      pairs.push({ bundle, usage: entrant.observation(bundle.digest) });
    }
    const result = await verifyProviderFamilyPopulation(pairs, ['family-control']);
    expect(result).toMatchObject({
      verified: true,
      officialQualified: false,
      families: 39,
      attemptsPerFamily: 1,
      entrants: [
        {
          entrantId: 'family-control',
          attempts: 39,
          taskPasses: 0,
          pass1: 0,
          inputTokens: 390,
          outputTokens: 39,
          estimatedMicroUsd: 429,
          estimatedCostPerAttemptMicroUsd: 11,
          estimatedCostPerSuccessfulTaskMicroUsd: null,
          estimatedFailedAttemptMicroUsd: 429,
        },
      ],
    });
    expect(
      (await verifyProviderFamilyPopulation(pairs.slice(1), ['family-control'])).verified,
    ).toBe(false);
    const first = pairs[0];
    if (!first) throw Error('missing test pair');
    expect(
      (
        await verifyProviderFamilyPopulation(
          [...pairs.slice(1), pairs[1] ?? first],
          ['family-control'],
        )
      ).verified,
    ).toBe(false);
    expect(
      (await verifyProviderFamilyPopulation(pairs, ['family-control', 'missing-model'])).verified,
    ).toBe(false);
    const firstTask = providerFamilyTasks[0];
    if (!firstTask) throw Error('missing test task');
    const different = new ProviderEntrant(
      { ...manifest, contextTurns: 1 },
      'test-key',
      async () =>
        new Response(
          JSON.stringify({
            id: 'different-limits',
            model: 'synthetic',
            choices: [{ finish_reason: 'stop', message: { content: '{"action":null}' } }],
            usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
          }),
        ),
    );
    const record = await runTask(firstTask, different, 1);
    expect(
      await verifyProviderFamilyPopulation(
        [{ bundle: record, usage: different.observation(record.digest) }, ...pairs.slice(1)],
        ['family-control'],
      ),
    ).toMatchObject({ verified: false, reason: 'inconsistent comparative resource envelope' });
  });
});
