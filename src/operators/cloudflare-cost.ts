import { createHash } from 'node:crypto';
import type { RunBundle } from '../runner/bundle.js';
import { canonicalise } from '../sim/events.js';
import type { TaskAttempt } from '../tasks/development.js';
import { type ProviderEntrant, verifyProviderObservation } from './provider-entrant.js';

interface EvidencePair {
  bundle: RunBundle | TaskAttempt;
  usage: unknown;
}
type Observation = ReturnType<ProviderEntrant['observation']>;
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('invalid gateway log field');
  return value as Record<string, unknown>;
}
function picoUsd(value: unknown): bigint {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw Error('invalid gateway USD cost');
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(value));
  if (!match?.[1]) throw Error('invalid gateway USD cost');
  const fraction = match[2] ?? '';
  const shift = 12 + Number(match[3] ?? 0) - fraction.length;
  if (shift < 0 || shift > 16) throw Error('unsupported gateway cost precision');
  return BigInt(match[1] + fraction) * 10n ** BigInt(shift);
}
function usd(value: bigint): string {
  const digits = value.toString().padStart(13, '0');
  const fraction = digits.slice(-12).replace(/0+$/, '');
  return `${digits.slice(0, -12)}${fraction ? `.${fraction}` : ''}`;
}
const digest = (v: unknown) => createHash('sha256').update(canonicalise(v)).digest('hex');
/** Match independently exported Unified Billing log rows to replayed, metered development attempts, including rejected model revisions. */
export async function verifyCloudflareCost(pairs: readonly EvidencePair[], logs: unknown) {
  try {
    if (!Array.isArray(pairs) || !pairs.length || !Array.isArray(logs) || !logs.length)
      throw Error('empty gateway evidence population');
    const byRequest = new Map<string, Record<string, unknown>>();
    for (const entry of logs) {
      const log = record(entry);
      const id = record(log.$metadata).requestId;
      if (typeof id !== 'string' || !id || byRequest.has(id))
        throw Error('duplicate or missing gateway request ID');
      byRequest.set(id, log);
    }
    const runs = new Set<string>();
    let total = 0n;
    let estimates = 0;
    let count = 0;
    let validatedRuns = 0;
    for (const { bundle, usage } of pairs) {
      const verified = await verifyProviderObservation(bundle, usage);
      if (!verified.meteringVerified || runs.has(bundle.digest))
        throw Error('invalid or duplicate metered attempt');
      runs.add(bundle.digest);
      if (verified.verified) validatedRuns++;
      const observation = usage as Observation;
      const manifest = observation.manifest;
      if (manifest.provider !== 'cloudflare') throw Error('non-Cloudflare observation');
      for (const request of observation.providerRequests) {
        const log = byRequest.get(request.requestId);
        if (!log) throw Error('missing or duplicate matched request');
        byRequest.delete(request.requestId);
        const metadata = record(log.$metadata);
        const source = record(log.source);
        const sent = record(source.request);
        const response = record(source.response);
        const tokens = record(response.usage);
        const model = manifest.requestedModel ?? manifest.model;
        if (
          metadata.account !== manifest.cloudflareAccountId ||
          source.gateway_id !== manifest.cloudflareGatewayId ||
          sent.model !== model ||
          response.model !== model ||
          typeof response.provider !== 'string' ||
          sent.key_source !== 'Unified' ||
          response.status_code !== 200 ||
          response.outcome !== 'success' ||
          response.cached !== false ||
          response.retry_count !== 0 ||
          Object.hasOwn(sent, 'body') ||
          Object.hasOwn(response, 'body') ||
          tokens.input_tokens !== request.inputTokens ||
          tokens.output_tokens !== request.outputTokens
        )
          throw Error('gateway scope, model, request or token evidence mismatch');
        const cost = picoUsd(response.cost_usd);
        if ((cost + 999999n) / 1000000n !== BigInt(request.estimatedMicroUsd))
          throw Error('gateway cost differs from observed per-request estimate');
        total += cost;
        estimates += request.estimatedMicroUsd;
        count++;
      }
    }
    if (byRequest.size || !Number.isSafeInteger(estimates))
      throw Error('extra gateway request or aggregate overflow');
    return {
      verified: true,
      officialQualified: false,
      requests: count,
      runs: runs.size,
      validatedRuns,
      rejectedModelRuns: runs.size - validatedRuns,
      gatewayCostUsd: usd(total),
      estimatedMicroUsd: estimates,
      gatewayExportDigest: digest(logs),
      populationDigest: digest(
        pairs.map((p) => ({
          run: p.bundle.digest,
          usage: (p.usage as Observation).observationDigest,
        })),
      ),
    };
  } catch (error) {
    return {
      verified: false,
      officialQualified: false,
      reason: error instanceof Error ? error.message : 'invalid gateway evidence',
    };
  }
}
