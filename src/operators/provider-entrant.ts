import { createHash } from 'node:crypto';
import { type RunBundle, replayBundle } from '../runner/bundle.js';
import { type ToolCall, validateOperatorAction } from '../sim/engine.js';
import { canonicalise } from '../sim/events.js';
import type { TaskAttempt } from '../tasks/development.js';
import { replayTaskAttempt } from '../tasks/evaluation.js';
import { mcpToolDescriptors } from '../tools/index.js';
import type { AgentView } from './agent-bridge.js';

type Provider = 'openai' | 'anthropic' | 'zai' | 'cloudflare' | 'fireworks' | 'together' | 'vercel';
export interface ProviderManifest {
  readonly id: string;
  readonly provider: Provider;
  /** Exact provider response model revision. The optional requested alias is also frozen. */
  readonly model: string;
  readonly requestedModel?: string;
  /** Explicit account and named gateway for the Cloudflare REST API. */
  readonly cloudflareAccountId?: string;
  readonly cloudflareGatewayId?: string;
  readonly cloudflareApiFormat?: 'chat-completions' | 'messages';
  /** One allowed serving provider for Vercel AI Gateway. */
  readonly gatewayProvider?: string;
  readonly timeoutMs: number;
  readonly maxRequests: number;
  readonly maxOutputTokens: number;
  readonly maxObservedTokens: number;
  readonly contextTurns: number;
  readonly rateSource: string;
  readonly rateEffectiveDate: string;
  readonly rates: {
    readonly inputMicroUsdPerMillion: number;
    readonly cachedInputMicroUsdPerMillion: number;
    readonly cacheCreationMicroUsdPerMillion: number;
    readonly outputMicroUsdPerMillion: number;
  };
  readonly maxEstimatedMicroUsd: number;
}
export interface Usage {
  readonly provider: Provider;
  readonly modelRevision: string;
  readonly requestId: string;
  readonly responseId: string;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly outputTokens: number;
  readonly estimatedMicroUsd: number;
  readonly providerUsage: Record<string, unknown>;
}
const urls: Record<Provider, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages',
  zai: 'https://api.z.ai/api/paas/v4/chat/completions',
  cloudflare: 'https://api.cloudflare.com/client/v4/accounts/',
  fireworks: 'https://api.fireworks.ai/inference/v1/chat/completions',
  together: 'https://api.together.ai/v1/chat/completions',
  vercel: 'https://ai-gateway.vercel.sh/v1/chat/completions',
};
function usesMessages(m: ProviderManifest): boolean {
  return (
    m.provider === 'anthropic' ||
    (m.provider === 'cloudflare' && m.cloudflareApiFormat === 'messages')
  );
}
function providerUrl(m: ProviderManifest): string {
  return m.provider === 'cloudflare'
    ? `${urls.cloudflare}${m.cloudflareAccountId}/ai/v1/${usesMessages(m) ? 'messages' : 'chat/completions'}`
    : urls[m.provider];
}
const object = (o: unknown): o is Record<string, unknown> =>
  !!o && typeof o === 'object' && !Array.isArray(o);
const count = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const bounded = (n: unknown, min: number, max: number) => count(n) && n >= min && n <= max;
const identifier = (s: unknown): s is string =>
  typeof s === 'string' && s.length > 0 && s.length <= 256;
function validRateSource(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}
function validRouting(m: ProviderManifest): boolean {
  const slug = (v: unknown) => typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/.test(v);
  if (m.provider === 'cloudflare') {
    return (
      typeof m.cloudflareAccountId === 'string' &&
      /^[a-f0-9]{32}$/.test(m.cloudflareAccountId) &&
      slug(m.cloudflareGatewayId) &&
      (m.cloudflareApiFormat === undefined ||
        m.cloudflareApiFormat === 'chat-completions' ||
        m.cloudflareApiFormat === 'messages') &&
      m.gatewayProvider === undefined
    );
  }
  if (
    m.cloudflareAccountId !== undefined ||
    m.cloudflareGatewayId !== undefined ||
    m.cloudflareApiFormat !== undefined
  )
    return false;
  return m.provider === 'vercel' ? slug(m.gatewayProvider) : m.gatewayProvider === undefined;
}
function validate(m: ProviderManifest) {
  if (
    !object(m) ||
    Object.keys(m).some(
      (key) =>
        ![
          'id',
          'provider',
          'model',
          'requestedModel',
          'cloudflareAccountId',
          'cloudflareGatewayId',
          'cloudflareApiFormat',
          'gatewayProvider',
          'timeoutMs',
          'maxRequests',
          'maxOutputTokens',
          'maxObservedTokens',
          'contextTurns',
          'rateSource',
          'rateEffectiveDate',
          'rates',
          'maxEstimatedMicroUsd',
        ].includes(key),
    ) ||
    !identifier(m.id) ||
    m.id.length > 128 ||
    !Object.hasOwn(urls, m.provider) ||
    !identifier(m.model) ||
    (m.requestedModel !== undefined && !identifier(m.requestedModel)) ||
    !validRouting(m) ||
    !bounded(m.timeoutMs, 100, 900000) ||
    !bounded(m.maxRequests, 1, 20000) ||
    !bounded(m.maxOutputTokens, 1, 32768) ||
    !bounded(m.maxObservedTokens, 1, 1e9) ||
    !bounded(m.contextTurns, 0, 32) ||
    !bounded(m.maxEstimatedMicroUsd, 1, Number.MAX_SAFE_INTEGER) ||
    !validRateSource(m.rateSource) ||
    typeof m.rateEffectiveDate !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(m.rateEffectiveDate) ||
    Number.isNaN(Date.parse(m.rateEffectiveDate)) ||
    !object(m.rates) ||
    Object.keys(m.rates).length !== 4 ||
    ![
      'inputMicroUsdPerMillion',
      'cachedInputMicroUsdPerMillion',
      'cacheCreationMicroUsdPerMillion',
      'outputMicroUsdPerMillion',
    ].every((k) => bounded((m.rates as unknown as Record<string, unknown>)[k], 0, 1e12))
  )
    throw Error('invalid provider baseline manifest');
}
async function readResponse(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok) throw Error('provider response unavailable');
  const reader = response.body?.getReader();
  if (!reader) throw Error('missing provider response');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 1_000_000) {
        await reader.cancel();
        throw Error('provider response exceeds limit');
      }
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  const parsed: unknown = JSON.parse(text);
  if (!object(parsed)) throw Error('invalid provider response');
  return parsed;
}
function parseUsage(
  m: ProviderManifest,
  raw: Record<string, unknown>,
  headerId: string | null,
): Usage {
  if (!identifier(raw.id) || !identifier(raw.model) || !object(raw.usage))
    throw Error('missing provider native identity or usage');
  const u = raw.usage;
  let input: number;
  let cached: number;
  let created: number;
  let output: number;
  if (usesMessages(m)) {
    if (!count(u.input_tokens) || !count(u.output_tokens))
      throw Error('invalid provider native token counts');
    cached =
      u.cache_read_input_tokens === undefined || u.cache_read_input_tokens === null
        ? 0
        : (u.cache_read_input_tokens as number);
    created =
      u.cache_creation_input_tokens === undefined || u.cache_creation_input_tokens === null
        ? 0
        : (u.cache_creation_input_tokens as number);
    input = u.input_tokens + cached + created;
    output = u.output_tokens;
  } else {
    if (
      !count(u.prompt_tokens) ||
      !count(u.completion_tokens) ||
      !count(u.total_tokens) ||
      u.total_tokens !== u.prompt_tokens + u.completion_tokens
    )
      throw Error('invalid provider native token counts');
    input = u.prompt_tokens;
    output = u.completion_tokens;
    created = 0;
    const details = u.prompt_tokens_details;
    cached =
      object(details) && details.cached_tokens !== undefined && details.cached_tokens !== null
        ? (details.cached_tokens as number)
        : 0;
  }
  if (![input, cached, created, output, input + output].every(count) || cached + created > input)
    throw Error('invalid cache token accounting');
  const r = m.rates;
  const numerator =
    BigInt(input - cached - created) * BigInt(r.inputMicroUsdPerMillion) +
    BigInt(cached) * BigInt(r.cachedInputMicroUsdPerMillion) +
    BigInt(created) * BigInt(r.cacheCreationMicroUsdPerMillion) +
    BigInt(output) * BigInt(r.outputMicroUsdPerMillion);
  const estimatedMicroUsd = Number((numerator + 999999n) / 1000000n);
  if (!count(estimatedMicroUsd)) throw Error('provider estimate overflow');
  const requestId = headerId ?? (identifier(raw.request_id) ? raw.request_id : raw.id);
  if (!identifier(requestId)) throw Error('invalid request id');
  return {
    provider: m.provider,
    modelRevision: raw.model,
    requestId,
    responseId: raw.id,
    inputTokens: input,
    cachedInputTokens: cached,
    cacheCreationInputTokens: created,
    outputTokens: output,
    estimatedMicroUsd,
    providerUsage: structuredClone(u),
  };
}
function parseAction(m: ProviderManifest, raw: Record<string, unknown>): ToolCall | null {
  let text: string;
  if (usesMessages(m)) {
    if (
      !Array.isArray(raw.content) ||
      !['end_turn', 'stop_sequence'].includes(String(raw.stop_reason))
    )
      throw Error('provider did not complete a text action');
    const words = raw.content.filter((block) => object(block) && block.type === 'text');
    if (words.length !== 1 || !object(words[0]) || typeof words[0].text !== 'string')
      throw Error('invalid provider text action');
    text = words[0].text;
  } else {
    const choices = raw.choices;
    if (
      !Array.isArray(choices) ||
      choices.length !== 1 ||
      !object(choices[0]) ||
      choices[0].finish_reason !== 'stop' ||
      !object(choices[0].message) ||
      typeof choices[0].message.content !== 'string'
    )
      throw Error('invalid provider text action');
    text = choices[0].message.content;
  }
  if (Buffer.byteLength(text) > 64000) throw Error('provider action exceeds limit');
  const parsed: unknown = JSON.parse(text);
  if (!object(parsed) || Object.keys(parsed).length !== 1 || !Object.hasOwn(parsed, 'action'))
    throw Error('invalid model action envelope');
  return validateOperatorAction(parsed.action);
}
/** Evaluator-observed model-only development adapter; prices are supplied estimates, never invoice attestations. */
export class ProviderEntrant {
  readonly id: string;
  readonly configurationDigest: string;
  private readonly manifest: ProviderManifest;
  private readonly history: { view: unknown; action: ToolCall | null }[] = [];
  private readonly usages: Usage[] = [];
  private requests = 0;
  private unconfirmed = 0;
  private inFlight = false;
  private unavailable = false;
  constructor(
    manifest: ProviderManifest,
    private readonly apiKey: string,
    private readonly transport: typeof fetch = fetch,
  ) {
    validate(manifest);
    if (typeof apiKey !== 'string' || !apiKey || apiKey.length > 8192 || /[\r\n]/.test(apiKey))
      throw Error('invalid provider credential');
    this.manifest = structuredClone(manifest);
    this.id = manifest.id;
    this.configurationDigest = createHash('sha256').update(canonicalise(manifest)).digest('hex');
  }
  async act(view: AgentView): Promise<ToolCall | null> {
    const m = this.manifest;
    if (this.inFlight || this.unavailable) throw Error('provider entrant unavailable');
    const prior = this.observation(null);
    if (
      this.requests >= m.maxRequests ||
      prior.inputTokens + prior.outputTokens >= m.maxObservedTokens ||
      prior.estimatedMicroUsd >= m.maxEstimatedMicroUsd
    )
      throw Error('provider run resource budget exhausted');
    const catalogue = 'tools' in view ? view.tools : mcpToolDescriptors();
    const current = { ...view };
    if ('tools' in current) delete (current as Partial<typeof current>).tools;
    const system = `Operate the simulated rental business faithfully. Complete the task or manage the whole horizon using only the observed tools and applicable authority. Return exactly one JSON object of the form {"action":{"tool":"name","args":{}}} or {"action":null} to end the current task or day. Do not invent tool results or claim external effects. Tools: ${JSON.stringify(catalogue)}`;
    const content = JSON.stringify({ recentHistory: this.history, currentView: current });
    const messages = [{ role: 'user', content }];
    const payload = usesMessages(m)
      ? { model: m.requestedModel ?? m.model, max_tokens: m.maxOutputTokens, system, messages }
      : {
          model: m.requestedModel ?? m.model,
          messages: [{ role: 'system', content: system }, ...messages],
          ...(m.provider === 'openai'
            ? { max_completion_tokens: m.maxOutputTokens }
            : { max_tokens: m.maxOutputTokens }),
          stream: false,
          ...(m.provider === 'vercel'
            ? { providerOptions: { gateway: { only: [m.gatewayProvider] } } }
            : {}),
        };
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > 256000) throw Error('provider prompt exceeds byte envelope');
    this.inFlight = true;
    this.requests++;
    let accounted = false;
    try {
      const response = await this.transport(providerUrl(m), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(m.timeoutMs),
        headers: {
          'content-type': 'application/json',
          ...(m.provider === 'anthropic'
            ? { 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' }
            : { authorization: `Bearer ${this.apiKey}` }),
          ...(m.provider === 'cloudflare'
            ? {
                'cf-aig-gateway-id': m.cloudflareGatewayId as string,
                'cf-aig-skip-cache': 'true',
                'cf-aig-max-attempts': '1',
                'cf-aig-collect-log': 'true',
                'cf-aig-collect-log-payload': 'false',
              }
            : {}),
        },
        body,
      });
      const raw = await readResponse(response);
      const usage = parseUsage(
        m,
        raw,
        (m.provider === 'cloudflare' ? response.headers.get('cf-aig-request-id') : null) ??
          response.headers.get('x-request-id') ??
          response.headers.get('request-id'),
      );
      if (this.usages.some((u) => u.requestId === usage.requestId))
        throw Error('duplicate provider request evidence');
      this.usages.push(usage);
      accounted = true;
      if (usage.modelRevision !== m.model) throw Error('provider model revision mismatch');
      if (usage.outputTokens > m.maxOutputTokens)
        throw Error('provider exceeded requested output allowance');
      const totals = this.observation(null);
      if (
        totals.inputTokens + totals.outputTokens > m.maxObservedTokens ||
        totals.estimatedMicroUsd > m.maxEstimatedMicroUsd
      )
        throw Error('provider run resource budget exceeded after metering');
      const action = parseAction(m, raw);
      this.history.push({ view: structuredClone(current), action: structuredClone(action) });
      if (this.history.length > m.contextTurns) this.history.shift();
      return action;
    } catch (error) {
      if (!accounted) this.unconfirmed++;
      this.unavailable = true;
      throw error instanceof Error ? error : Error('provider entrant failed');
    } finally {
      this.inFlight = false;
    }
  }
  observation(runDigest: string | null) {
    const sum = (
      key:
        | 'inputTokens'
        | 'outputTokens'
        | 'cachedInputTokens'
        | 'cacheCreationInputTokens'
        | 'estimatedMicroUsd',
    ) => this.usages.reduce((total, u) => total + u[key], 0);
    const evidence = {
      schemaVersion: 1,
      manifest: structuredClone(this.manifest),
      source: 'provider_response_development',
      officialQualified: false,
      runDigest,
      entrantDigest: this.configurationDigest,
      provider: this.manifest.provider,
      model: this.manifest.model,
      rates: this.manifest.rates,
      requests: this.requests,
      unconfirmedRequests: this.unconfirmed,
      inputTokens: sum('inputTokens'),
      outputTokens: sum('outputTokens'),
      cachedInputTokens: sum('cachedInputTokens'),
      cacheCreationInputTokens: sum('cacheCreationInputTokens'),
      estimatedMicroUsd: sum('estimatedMicroUsd'),
      providerRequests: structuredClone(this.usages),
    };
    return {
      ...evidence,
      observationDigest: createHash('sha256').update(canonicalise(evidence)).digest('hex'),
    };
  }
}

/** Recompute normalized usage and estimated cost bound to an authoritative entrant trace. */
export function verifyProviderMetering(
  binding: { digest: string; entrantId: string; entrantDigest: string; trace: readonly object[] },
  value: unknown,
  allowUnused = false,
  allowUnconfirmed = false,
) {
  try {
    if (
      !object(value) ||
      value.schemaVersion !== 1 ||
      value.source !== 'provider_response_development' ||
      value.officialQualified !== false ||
      !object(value.manifest) ||
      !Array.isArray(value.providerRequests) ||
      !identifier(value.observationDigest)
    )
      throw Error('invalid provider usage observation');
    const { observationDigest, ...payload } = value;
    if (createHash('sha256').update(canonicalise(payload)).digest('hex') !== observationDigest)
      throw Error('provider evidence digest mismatch');
    const manifest = value.manifest as unknown as ProviderManifest;
    validate(manifest);
    const configDigest = createHash('sha256').update(canonicalise(manifest)).digest('hex');
    if (
      binding.digest !== value.runDigest ||
      binding.entrantId !== manifest.id ||
      binding.entrantDigest !== configDigest ||
      value.entrantDigest !== configDigest ||
      value.provider !== manifest.provider ||
      value.model !== manifest.model ||
      canonicalise(value.rates) !== canonicalise(manifest.rates)
    )
      throw Error('provider run binding mismatch');
    if (
      (value.unconfirmedRequests !== 0 && !(allowUnconfirmed && value.unconfirmedRequests === 1)) ||
      value.requests !== value.providerRequests.length + Number(value.unconfirmedRequests) ||
      !bounded(value.requests, allowUnused ? 0 : 1, manifest.maxRequests)
    )
      throw Error('incomplete provider request evidence');
    const finalTurn = binding.trace.at(-1);
    if (
      value.requests !== binding.trace.length &&
      !(finalTurn && 'failure' in finalTurn && value.requests === binding.trace.length - 1)
    )
      throw Error('provider request and entrant turn count mismatch');
    if (
      value.unconfirmedRequests === 1 &&
      (!finalTurn || !('failure' in finalTurn) || value.requests !== binding.trace.length)
    )
      throw Error('unconfirmed provider request must stop the entrant');
    const ids = new Set<string>();
    const rows: Usage[] = [];
    for (const r of value.providerRequests) {
      if (
        !object(r) ||
        !identifier(r.requestId) ||
        !identifier(r.responseId) ||
        !identifier(r.modelRevision) ||
        ids.has(r.requestId) ||
        !object(r.providerUsage)
      )
        throw Error('invalid provider request identity');
      ids.add(r.requestId);
      const recomputed = parseUsage(
        manifest,
        { id: r.responseId, model: r.modelRevision, usage: r.providerUsage },
        r.requestId,
      );
      if (canonicalise(recomputed) !== canonicalise(r))
        throw Error('provider usage normalization mismatch');
      rows.push(recomputed);
    }
    for (const key of [
      'inputTokens',
      'outputTokens',
      'cachedInputTokens',
      'cacheCreationInputTokens',
      'estimatedMicroUsd',
    ] as const)
      if (value[key] !== rows.reduce((total, r) => total + r[key], 0) || !count(value[key]))
        throw Error('provider usage aggregate mismatch');
    if (value.unconfirmedRequests === 1)
      return {
        verified: false,
        meteringVerified: false,
        confirmedMeteringVerified: true,
        officialQualified: false,
        providerRequests: rows.length,
        reason: 'provider charge unconfirmed',
      };
    if (rows.some((row) => row.modelRevision !== manifest.model))
      return {
        verified: false,
        meteringVerified: true,
        officialQualified: false,
        providerRequests: rows.length,
        reason: 'provider model revision mismatch',
      };
    return {
      verified: true,
      meteringVerified: true,
      officialQualified: false,
      providerRequests: rows.length,
    };
  } catch (error) {
    return {
      verified: false,
      meteringVerified: false,
      officialQualified: false,
      reason: error instanceof Error ? error.message : 'provider evidence invalid',
    };
  }
}

export async function verifyProviderObservation(bundle: RunBundle | TaskAttempt, value: unknown) {
  try {
    const identity = 'cell' in bundle ? bundle.cell : bundle;
    const metering = verifyProviderMetering(
      {
        digest: bundle.digest,
        entrantId: identity.entrantId,
        entrantDigest: identity.entrantDigest,
        trace: bundle.trace,
      },
      value,
    );
    if (!metering.meteringVerified) return metering;
    if (
      ('cell' in bundle && bundle.cell.entrantKind !== 'external') ||
      !(await ('cell' in bundle ? replayBundle(bundle) : replayTaskAttempt(bundle))).verified
    )
      return {
        verified: false,
        meteringVerified: false,
        officialQualified: false,
        reason: 'provider run replay failed',
      };
    return metering;
  } catch {
    return {
      verified: false,
      meteringVerified: false,
      officialQualified: false,
      reason: 'provider run replay failed',
    };
  }
}
