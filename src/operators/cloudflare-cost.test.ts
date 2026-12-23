import { describe, expect, it } from 'vitest';
import { developmentTasks, runTask } from '../tasks/development.js';
import { verifyCloudflareCost } from './cloudflare-cost.js';
import { ProviderEntrant, type ProviderManifest } from './provider-entrant.js';
const manifest: ProviderManifest = {
  id: 'model-control',
  provider: 'cloudflare',
  model: 'test-pinned',
  requestedModel: 'catalog-model',
  cloudflareAccountId: '0123456789abcdef0123456789abcdef',
  cloudflareGatewayId: 'benchmark',
  timeoutMs: 1000,
  maxRequests: 1,
  maxOutputTokens: 100,
  maxObservedTokens: 1000,
  contextTurns: 0,
  rateSource: 'https://example.com/synthetic-rates',
  rateEffectiveDate: '2026-12-23',
  rates: {
    inputMicroUsdPerMillion: 400000,
    cachedInputMicroUsdPerMillion: 100000,
    cacheCreationMicroUsdPerMillion: 400000,
    outputMicroUsdPerMillion: 1600000,
  },
  maxEstimatedMicroUsd: 1000,
};
async function fixture(model: string) {
  const task = developmentTasks[0];
  if (!task) throw Error('missing task');
  const entrant = new ProviderEntrant(
    manifest,
    'test-key',
    async () =>
      new Response(
        JSON.stringify({
          id: 'native',
          model,
          choices: [{ finish_reason: 'stop', message: { content: '{"action":null}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        }),
        { headers: { 'cf-aig-request-id': 'request-1' } },
      ),
  );
  const bundle = await runTask(task, entrant, 1);
  const usage = entrant.observation(bundle.digest);
  const log = {
    $metadata: { requestId: 'request-1', account: manifest.cloudflareAccountId },
    source: {
      gateway_id: 'benchmark',
      request: { model: 'catalog-model', key_source: 'Unified' },
      response: {
        model: 'catalog-model',
        provider: 'test-provider',
        status_code: 200,
        outcome: 'success',
        cached: false,
        retry_count: 0,
        usage: { input_tokens: 10, output_tokens: 2 },
        cost_usd: 0.0000072,
      },
    },
  };
  return { pair: { bundle, usage }, log };
}
describe('Cloudflare Unified Billing cost evidence', () => {
  it('reconciles exact request identities, token counts and fractional microdollar rounding; rejects incomplete, duplicate or modified evidence', async () => {
    const { pair, log } = await fixture('test-pinned');
    expect(await verifyCloudflareCost([pair], [log])).toMatchObject({
      verified: true,
      officialQualified: false,
      requests: 1,
      runs: 1,
      validatedRuns: 1,
      gatewayCostUsd: '0.0000072',
      estimatedMicroUsd: 8,
      byModel: [
        {
          model: 'catalog-model',
          attempts: 1,
          taskAttempts: 1,
          successfulTasks: 0,
          gatewayCostUsd: '0.0000072',
          costPerAttemptUsd: '0.0000072',
          costPerSuccessfulTaskUsd: null,
          failedOrRejectedCostUsd: '0.0000072',
        },
      ],
      byEntrant: [{ entrantId: 'model-control', gatewayCostUsd: '0.0000072' }],
    });
    expect((await verifyCloudflareCost([pair], [log, log])).verified).toBe(false);
    expect((await verifyCloudflareCost([pair, pair], [log])).verified).toBe(false);
    expect(
      (
        await verifyCloudflareCost(
          [pair],
          [
            {
              ...log,
              source: { ...log.source, response: { ...log.source.response, cost_usd: 0.000009 } },
            },
          ],
        )
      ).verified,
    ).toBe(false);
    expect(
      (
        await verifyCloudflareCost(
          [pair],
          [
            {
              ...log,
              source: {
                ...log.source,
                response: { ...log.source.response, usage: { input_tokens: 9, output_tokens: 2 } },
              },
            },
          ],
        )
      ).verified,
    ).toBe(false);
  });
  it('accounts for paid usage on a rejected model identity without qualifying the agent attempt', async () => {
    const { pair, log } = await fixture('different');
    expect(await verifyCloudflareCost([pair], [log])).toMatchObject({
      verified: true,
      officialQualified: false,
      requests: 1,
      validatedRuns: 0,
      rejectedModelRuns: 1,
    });
  });
});
