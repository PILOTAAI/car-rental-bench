import { createHash } from 'node:crypto';
import type { ProtectedAttempt } from '../protected/cases.js';
import {
  type PrivateArtifactStore,
  type PrivateProviderPopulation,
  verifyPrivateProviderPopulation,
} from '../protected/corpus-store.js';
import type { CorpusManifest, ReviewPolicy } from '../release/corpus.js';
import type { RunBundle } from '../runner/bundle.js';
import { canonicalise } from '../sim/events.js';
import type { TaskAttempt } from '../tasks/development.js';
import {
  type ProviderEntrant,
  verifyProviderMetering,
  verifyProviderObservation,
} from './provider-entrant.js';

interface EvidencePair<T = RunBundle | TaskAttempt> {
  bundle: T;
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
interface CostTotals {
  model: string;
  declaredModelIdentifiers: Set<string>;
  returnedModelIdentifiers: Set<string>;
  servingProviders: Set<string>;
  attempts: number;
  identityValidatedAttempts: number;
  taskAttempts: number;
  successfulTasks: number;
  operationsAttempts: number;
  completedOperations: number;
  requests: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheCreationInputTokens: number;
  outputTokens: number;
  estimatedMicroUsd: number;
  cost: bigint;
  taskCost: bigint;
  operationsCost: bigint;
  failedCost: bigint;
}
function newCostTotals(model: string): CostTotals {
  return {
    model,
    declaredModelIdentifiers: new Set(),
    returnedModelIdentifiers: new Set(),
    servingProviders: new Set(),
    attempts: 0,
    identityValidatedAttempts: 0,
    taskAttempts: 0,
    successfulTasks: 0,
    operationsAttempts: 0,
    completedOperations: 0,
    requests: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationInputTokens: 0,
    outputTokens: 0,
    estimatedMicroUsd: 0,
    cost: 0n,
    taskCost: 0n,
    operationsCost: 0n,
    failedCost: 0n,
  };
}
function addAttempt(
  group: CostTotals,
  bundle: RunBundle | TaskAttempt | ProtectedAttempt,
  observation: Observation,
  verified: boolean,
  cost: bigint,
  servingProviders: ReadonlySet<string>,
) {
  group.attempts++;
  if (verified) group.identityValidatedAttempts++;
  group.declaredModelIdentifiers.add(observation.model);
  for (const request of observation.providerRequests)
    group.returnedModelIdentifiers.add(request.modelRevision);
  for (const provider of servingProviders) group.servingProviders.add(provider);
  for (const key of [
    'requests',
    'inputTokens',
    'cachedInputTokens',
    'cacheCreationInputTokens',
    'outputTokens',
    'estimatedMicroUsd',
  ] as const) {
    group[key] += observation[key];
    if (!Number.isSafeInteger(group[key])) throw Error('model cost aggregate overflow');
  }
  group.cost += cost;
  const task = 'taskId' in bundle || 'caseId' in bundle;
  const successful = verified && (task ? bundle.pass : bundle.report.stoppedReason === 'horizon');
  if (task) {
    group.taskAttempts++;
    group.taskCost += cost;
    if (successful) group.successfulTasks++;
  } else {
    group.operationsAttempts++;
    group.operationsCost += cost;
    if (successful) group.completedOperations++;
  }
  if (!successful) group.failedCost += cost;
}
const averageUsd = (sum: bigint, n: number) =>
  n ? usd((sum + BigInt(Math.floor(n / 2))) / BigInt(n)) : null;
function summarizeCost(group: CostTotals) {
  const {
    cost,
    taskCost,
    operationsCost,
    failedCost,
    declaredModelIdentifiers,
    returnedModelIdentifiers,
    servingProviders,
    ...counts
  } = group;
  return {
    ...counts,
    declaredModelIdentifiers: [...declaredModelIdentifiers].sort(),
    returnedModelIdentifiers: [...returnedModelIdentifiers].sort(),
    servingProviders: [...servingProviders].sort(),
    gatewayCostUsd: usd(cost),
    taskCostUsd: usd(taskCost),
    operationsCostUsd: usd(operationsCost),
    failedOrRejectedCostUsd: usd(failedCost),
    costPerAttemptUsd: averageUsd(cost, group.attempts),
    costPerSuccessfulTaskUsd: averageUsd(taskCost, group.successfulTasks),
    costPerCompletedOperationsUsd: averageUsd(operationsCost, group.completedOperations),
  };
}
const digest = (v: unknown) => createHash('sha256').update(canonicalise(v)).digest('hex');
/** Match independently exported Unified Billing log rows to replayed, metered development attempts, including rejected model revisions. */
async function reconcileCloudflareCost<T extends RunBundle | TaskAttempt | ProtectedAttempt>(
  pairs: readonly EvidencePair<T>[],
  logs: unknown,
  verify: (
    bundle: T,
    usage: unknown,
  ) =>
    | Promise<{ verified: boolean; meteringVerified: boolean }>
    | { verified: boolean; meteringVerified: boolean },
) {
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
    const byModel = new Map<string, CostTotals>();
    const byEntrant = new Map<
      string,
      { entrantId: string; entrantDigest: string; totals: CostTotals }
    >();
    for (const { bundle, usage } of pairs) {
      const verified = await verify(bundle, usage);
      if (!verified.meteringVerified || runs.has(bundle.digest))
        throw Error('invalid or duplicate metered attempt');
      runs.add(bundle.digest);
      if (verified.verified) validatedRuns++;
      const observation = usage as Observation;
      const manifest = observation.manifest;
      if (manifest.provider !== 'cloudflare') throw Error('non-Cloudflare observation');
      const model = manifest.requestedModel ?? manifest.model;
      let attemptCost = 0n;
      const servingProviders = new Set<string>();
      for (const request of observation.providerRequests) {
        const log = byRequest.get(request.requestId);
        if (!log) throw Error('missing or duplicate matched request');
        byRequest.delete(request.requestId);
        const metadata = record(log.$metadata);
        const source = record(log.source);
        const sent = record(source.request);
        const response = record(source.response);
        const tokens = record(response.usage);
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
        attemptCost += cost;
        servingProviders.add(response.provider);
        estimates += request.estimatedMicroUsd;
        count++;
      }
      let totals = byModel.get(model);
      if (!totals) {
        totals = newCostTotals(model);
        byModel.set(model, totals);
      }
      addAttempt(totals, bundle, observation, verified.verified, attemptCost, servingProviders);
      const identity = canonicalise([manifest.id, observation.entrantDigest]);
      let entrant = byEntrant.get(identity);
      if (!entrant) {
        entrant = {
          entrantId: manifest.id,
          entrantDigest: observation.entrantDigest,
          totals: newCostTotals(model),
        };
        byEntrant.set(identity, entrant);
      }
      addAttempt(
        entrant.totals,
        bundle,
        observation,
        verified.verified,
        attemptCost,
        servingProviders,
      );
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
      byModel: [...byModel.values()].map(summarizeCost),
      byEntrant: [...byEntrant.values()].map(({ totals, ...identity }) => ({
        ...identity,
        ...summarizeCost(totals),
      })),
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

export function verifyCloudflareCost(pairs: readonly EvidencePair[], logs: unknown) {
  return reconcileCloudflareCost(pairs, logs, verifyProviderObservation);
}
export async function verifyPrivateCloudflareCost(
  manifest: CorpusManifest,
  store: PrivateArtifactStore,
  population: PrivateProviderPopulation,
  logs: unknown,
  policy?: ReviewPolicy,
) {
  const validated = await verifyPrivateProviderPopulation(manifest, store, population, policy);
  if (!validated.meteringVerified)
    return {
      verified: false,
      officialQualified: false,
      reason: 'private provider replay or metering failed',
    };
  const pairs = population.records.map(({ record, usage }) => ({ bundle: record, usage }));
  return reconcileCloudflareCost(pairs, logs, (record, value) => {
    const checked = verifyProviderMetering(
      {
        digest: record.digest,
        entrantId: record.entrantId,
        entrantDigest: record.entrantDigest,
        trace: record.trace,
      },
      value,
      true,
    );
    const usage = value as Observation;
    const withinBudget =
      usage.inputTokens + usage.outputTokens <= population.manifest.maxObservedTokens &&
      usage.estimatedMicroUsd <= population.manifest.maxEstimatedMicroUsd &&
      usage.providerRequests.every((r) => r.outputTokens <= population.manifest.maxOutputTokens);
    return { ...checked, verified: checked.verified && withinBudget };
  });
}
