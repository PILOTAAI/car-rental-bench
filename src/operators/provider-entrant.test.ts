import { describe, expect, it } from 'vitest';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { SPRINT } from '../sim/config.js';
import { developmentTasks, runTask } from '../tasks/development.js';
import {
  ProviderEntrant,
  type ProviderManifest,
  verifyProviderObservation,
} from './provider-entrant.js';
const manifest: ProviderManifest = {
  id: 'model-control',
  provider: 'openai',
  model: 'test-pinned',
  timeoutMs: 1000,
  maxRequests: 3,
  maxOutputTokens: 100,
  maxObservedTokens: 10000,
  contextTurns: 2,
  rateSource: 'https://example.com/synthetic-test-prices',
  rateEffectiveDate: '2026-12-23',
  rates: {
    inputMicroUsdPerMillion: 2000000,
    cachedInputMicroUsdPerMillion: 1000000,
    cacheCreationMicroUsdPerMillion: 2000000,
    outputMicroUsdPerMillion: 5000000,
  },
  maxEstimatedMicroUsd: 10000,
};
const view = {
  day: 0,
  horizonDays: 1,
  minutesLeftToday: 600,
  lastResult: null,
  lastError: undefined,
};
describe('direct model development baseline', () => {
  it('records native usage independently of the replayable business action and conservatively estimates cost', async () => {
    let call = 0;
    const entrant = new ProviderEntrant(manifest, 'test-local-key', async (_url, init) => {
      call++;
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe('test-pinned');
      return new Response(
        JSON.stringify({
          id: `req-${call}`,
          model: 'test-pinned',
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  action: call === 1 ? { tool: 'fleet.list', args: {} } : null,
                }),
              },
            },
          ],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 10,
            total_tokens: 110,
            prompt_tokens_details: { cached_tokens: 20 },
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    });
    const b = await makeBundle({
      seed: 42,
      config: { ...SPRINT, horizonDays: 1 },
      attempt: 1,
      operator: entrant,
      entrantDigest: entrant.configurationDigest,
      entrantKind: 'external',
    });
    expect((await replayBundle(b)).verified).toBe(true);
    const observation = entrant.observation(b.digest);
    expect((await verifyProviderObservation(b, observation)).verified).toBe(true);
    expect(
      (await verifyProviderObservation(b, { ...observation, estimatedMicroUsd: 1 })).verified,
    ).toBe(false);
    expect(observation).toMatchObject({
      requests: 2,
      unconfirmedRequests: 0,
      inputTokens: 200,
      outputTokens: 20,
      estimatedMicroUsd: 460,
      officialQualified: false,
    });
  });
  it('stops before another provider request when the declared request budget is exhausted', async () => {
    let count = 0;
    const entrant = new ProviderEntrant(
      { ...manifest, maxRequests: 1 },
      'test-local-key',
      async () => {
        count++;
        return new Response(
          JSON.stringify({
            id: 'one',
            model: 'test-pinned',
            choices: [{ finish_reason: 'stop', message: { content: '{"action":null}' } }],
            usage: { prompt_tokens: 20, completion_tokens: 1, total_tokens: 21 },
          }),
        );
      },
    );
    expect(await entrant.act(view)).toBeNull();
    await expect(entrant.act(view)).rejects.toThrow('budget');
    expect(count).toBe(1);
  });
});

it('normalizes Claude cache reads and writes, and accepts the GLM chat response envelope', async () => {
  const claude = new ProviderEntrant(
    { ...manifest, provider: 'anthropic' },
    'test-key',
    async (url, init) => {
      expect(url).toBe('https://api.anthropic.com/v1/messages');
      expect((init?.headers as Record<string, string>)['anthropic-version']).toBe('2023-06-01');
      return new Response(
        JSON.stringify({
          id: 'claude-request',
          model: 'test-pinned',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: '{"action":null}' }],
          usage: {
            input_tokens: 30,
            cache_read_input_tokens: 20,
            cache_creation_input_tokens: 10,
            output_tokens: 5,
          },
        }),
      );
    },
  );
  expect(await claude.act(view)).toBeNull();
  expect(claude.observation(null)).toMatchObject({
    inputTokens: 60,
    cachedInputTokens: 20,
    cacheCreationInputTokens: 10,
    outputTokens: 5,
    estimatedMicroUsd: 125,
  });
  const glm = new ProviderEntrant(
    { ...manifest, provider: 'zai' },
    'test-key',
    async (url, init) => {
      expect(url).toBe('https://api.z.ai/api/paas/v4/chat/completions');
      expect(JSON.parse(String(init?.body)).max_tokens).toBe(100);
      return new Response(
        JSON.stringify({
          id: 'glm-response',
          request_id: 'glm-request',
          model: 'test-pinned',
          choices: [{ finish_reason: 'stop', message: { content: '{"action":null}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
      );
    },
  );
  expect(await glm.act(view)).toBeNull();
  expect(glm.observation(null).providerRequests[0]?.requestId).toBe('glm-request');
});
it('retains usage when a model revision mismatches, and flags a response with missing provider metering', async () => {
  const bad = new ProviderEntrant(
    manifest,
    'test-key',
    async () =>
      new Response(
        JSON.stringify({
          id: 'bad',
          model: 'different',
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      ),
  );
  await expect(bad.act(view)).rejects.toThrow('revision mismatch');
  expect(bad.observation(null)).toMatchObject({
    requests: 1,
    unconfirmedRequests: 0,
    inputTokens: 10,
  });
  const missing = new ProviderEntrant(
    manifest,
    'test-key',
    async () => new Response(JSON.stringify({ id: 'missing', model: 'test-pinned' })),
  );
  await expect(missing.act(view)).rejects.toThrow('missing provider');
  expect(missing.observation(null)).toMatchObject({ requests: 1, unconfirmedRequests: 1 });
});

it.each([
  ['fireworks', 'https://api.fireworks.ai/inference/v1/chat/completions', {}],
  ['together', 'https://api.together.ai/v1/chat/completions', {}],
  ['vercel', 'https://ai-gateway.vercel.sh/v1/chat/completions', { gatewayProvider: 'openai' }],
  [
    'cloudflare',
    'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1/chat/completions',
    { cloudflareAccountId: '0123456789abcdef0123456789abcdef', cloudflareGatewayId: 'benchmark' },
  ],
] as const)(
  'routes %s through the fixed API with replay-bound usage',
  async (provider, endpoint, routing) => {
    const entrant = new ProviderEntrant(
      { ...manifest, provider, ...routing },
      'test-key',
      async (url, init) => {
        expect(url).toBe(endpoint);
        const headers = new Headers(init?.headers);
        expect(headers.get('authorization')).toBe('Bearer test-key');
        const payload = JSON.parse(String(init?.body));
        expect(payload.max_tokens).toBe(100);
        if (provider === 'cloudflare') {
          expect(headers.get('cf-aig-gateway-id')).toBe('benchmark');
          expect(headers.get('cf-aig-skip-cache')).toBe('true');
          expect(headers.get('cf-aig-max-attempts')).toBe('1');
        }
        if (provider === 'vercel') expect(payload.providerOptions.gateway.only).toEqual(['openai']);
        return new Response(
          JSON.stringify({
            id: 'gateway-request',
            model: 'test-pinned',
            choices: [{ finish_reason: 'stop', message: { content: '{"action":null}' } }],
            usage: { prompt_tokens: 20, completion_tokens: 1, total_tokens: 21 },
          }),
          {
            headers:
              provider === 'cloudflare' ? { 'cf-aig-request-id': 'opaque-cloudflare-log-id' } : {},
          },
        );
      },
    );
    const bundle = await makeBundle({
      seed: 42,
      config: { ...SPRINT, horizonDays: 1 },
      attempt: 1,
      operator: entrant,
      entrantDigest: entrant.configurationDigest,
      entrantKind: 'external',
    });
    const evidence = entrant.observation(bundle.digest);
    expect(evidence).toMatchObject({
      provider,
      manifest: routing,
      requests: 1,
      unconfirmedRequests: 0,
      inputTokens: 20,
    });
    expect(evidence.providerRequests[0]?.requestId).toBe(
      provider === 'cloudflare' ? 'opaque-cloudflare-log-id' : 'gateway-request',
    );
    expect((await verifyProviderObservation(bundle, evidence)).verified).toBe(true);
  },
);

it('rejects missing or inappropriate gateway routing before sending credentials', () => {
  expect(() => new ProviderEntrant({ ...manifest, provider: 'cloudflare' }, 'test-key')).toThrow();
  expect(
    () =>
      new ProviderEntrant(
        {
          ...manifest,
          provider: 'cloudflare',
          cloudflareAccountId: 'invalid/path',
          cloudflareGatewayId: 'test',
        },
        'test-key',
      ),
  ).toThrow();
  expect(() => new ProviderEntrant({ ...manifest, provider: 'vercel' }, 'test-key')).toThrow();
  expect(
    () => new ProviderEntrant({ ...manifest, gatewayProvider: 'openai' }, 'test-key'),
  ).toThrow();
});

it('replays a model-only task with the same metering evidence as an Operations run', async () => {
  const task = developmentTasks[0];
  if (!task) throw Error('missing development task');
  const entrant = new ProviderEntrant(
    { ...manifest, provider: 'together' },
    'test-key',
    async () =>
      new Response(
        JSON.stringify({
          id: 'task-response',
          model: 'test-pinned',
          choices: [{ finish_reason: 'stop', message: { content: '{"action":null}' } }],
          usage: { prompt_tokens: 20, completion_tokens: 1, total_tokens: 21 },
        }),
      ),
  );
  const record = await runTask(task, entrant, 1);
  expect(record.pass).toBe(false);
  const usage = entrant.observation(record.digest);
  expect((await verifyProviderObservation(record, usage)).verified).toBe(true);
  expect((await verifyProviderObservation({ ...record, entrantId: 'other' }, usage)).verified).toBe(
    false,
  );
});

it('supports native Messages through the scoped Cloudflare gateway and records cache metering', async () => {
  const entrant = new ProviderEntrant(
    {
      ...manifest,
      provider: 'cloudflare',
      cloudflareAccountId: '0123456789abcdef0123456789abcdef',
      cloudflareGatewayId: 'benchmark',
      cloudflareApiFormat: 'messages',
    },
    'test-key',
    async (url, init) => {
      expect(url).toBe(
        'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1/messages',
      );
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Bearer test-key');
      expect(headers.get('x-api-key')).toBeNull();
      expect(headers.get('cf-aig-collect-log')).toBe('true');
      expect(headers.get('cf-aig-collect-log-payload')).toBe('false');
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({
        max_tokens: 100,
        system: expect.any(String),
        messages: [{ role: 'user', content: expect.any(String) }],
      });
      return new Response(
        JSON.stringify({
          id: 'cloudflare-messages',
          model: 'test-pinned',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: '{"action":null}' }],
          usage: {
            input_tokens: 30,
            output_tokens: 5,
            cache_read_input_tokens: 20,
            cache_creation_input_tokens: 10,
          },
        }),
      );
    },
  );
  const task = developmentTasks[0];
  if (!task) throw Error('missing public task');
  const record = await runTask(task, entrant, 1);
  const usage = entrant.observation(record.digest);
  expect(usage).toMatchObject({
    inputTokens: 60,
    cachedInputTokens: 20,
    cacheCreationInputTokens: 10,
    outputTokens: 5,
  });
  expect((await verifyProviderObservation(record, usage)).verified).toBe(true);
  expect(
    () => new ProviderEntrant({ ...manifest, cloudflareApiFormat: 'messages' }, 'test-key'),
  ).toThrow();
});

it('retains independently verified usage for a replayable model-revision rejection', async () => {
  const task = developmentTasks[0];
  if (!task) throw Error('missing development task');
  const entrant = new ProviderEntrant(
    manifest,
    'test-key',
    async () =>
      new Response(
        JSON.stringify({
          id: 'wrong-revision',
          model: 'wrong-model',
          usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
        }),
      ),
  );
  const record = await runTask(task, entrant, 1);
  expect(await verifyProviderObservation(record, entrant.observation(record.digest))).toMatchObject(
    {
      verified: false,
      meteringVerified: true,
      providerRequests: 1,
      reason: 'provider model revision mismatch',
    },
  );
});
