import { createHash } from 'node:crypto';
import { type ProviderEntrant, verifyProviderObservation } from '../operators/provider-entrant.js';
import { canonicalise } from '../sim/events.js';
import { type TaskAttempt, developmentTasks } from '../tasks/development.js';
import { aggregateTaskAttempts } from '../tasks/evaluation.js';
const families = new Set<string>();
/** First published variant in each public workflow family, fixed by the development task catalogue order. */
export const providerFamilyTasks = Object.freeze(
  developmentTasks.filter((task) => {
    if (families.has(task.family)) return false;
    families.add(task.family);
    return true;
  }),
);
interface Pair {
  bundle: TaskAttempt;
  usage: unknown;
}
type Observation = ReturnType<ProviderEntrant['observation']>;
export async function verifyProviderFamilyPopulation(
  pairs: readonly Pair[],
  expectedEntrants: readonly string[],
) {
  try {
    if (
      !Array.isArray(expectedEntrants) ||
      !expectedEntrants.length ||
      !expectedEntrants.every(
        (id) => typeof id === 'string' && id.length > 0 && id.length <= 128,
      ) ||
      new Set(expectedEntrants).size !== expectedEntrants.length ||
      !Array.isArray(pairs) ||
      pairs.length !== providerFamilyTasks.length * expectedEntrants.length
    )
      throw Error('invalid declared family pilot population');
    const groups = new Map(expectedEntrants.map((id) => [id, [] as Pair[]]));
    const requests = new Set<string>();
    let resourceEnvelope: string | undefined;
    for (const pair of pairs) {
      const group = groups.get(pair.bundle.entrantId);
      if (!group || !(await verifyProviderObservation(pair.bundle, pair.usage)).verified)
        throw Error('unexpected entrant or invalid provider attempt evidence');
      group.push(pair);
      const observed = pair.usage as Observation;
      const {
        timeoutMs,
        maxRequests,
        maxOutputTokens,
        maxObservedTokens,
        contextTurns,
        maxEstimatedMicroUsd,
      } = observed.manifest;
      const envelope = canonicalise({
        timeoutMs,
        maxRequests,
        maxOutputTokens,
        maxObservedTokens,
        contextTurns,
        maxEstimatedMicroUsd,
      });
      if (resourceEnvelope !== undefined && resourceEnvelope !== envelope)
        throw Error('inconsistent comparative resource envelope');
      resourceEnvelope = envelope;
      for (const request of observed.providerRequests) {
        const key = canonicalise([request.provider, request.requestId]);
        if (requests.has(key)) throw Error('duplicate provider request across attempts');
        requests.add(key);
      }
    }
    const entrants = [];
    for (const [entrantId, group] of groups) {
      const result = await aggregateTaskAttempts(
        providerFamilyTasks,
        1,
        group.map((p) => p.bundle),
      );
      if (!result.verified)
        throw Error(`invalid family population:${entrantId}:${result.reasons.join(',')}`);
      const first = group[0];
      if (!first) throw Error('missing entrant population');
      const usage = group.map((p) => p.usage as Observation);
      const sum = (
        key:
          | 'requests'
          | 'inputTokens'
          | 'cachedInputTokens'
          | 'cacheCreationInputTokens'
          | 'outputTokens'
          | 'estimatedMicroUsd',
      ) => {
        const total = usage.reduce((total, u) => total + u[key], 0);
        if (!Number.isSafeInteger(total)) throw Error('aggregate provider usage overflow');
        return total;
      };
      const estimatedMicroUsd = sum('estimatedMicroUsd');
      const estimatedFailedAttemptMicroUsd = group.reduce(
        (total, pair) =>
          total + (pair.bundle.pass ? 0 : (pair.usage as Observation).estimatedMicroUsd),
        0,
      );
      if (!Number.isSafeInteger(estimatedMicroUsd))
        throw Error('aggregate provider cost estimate overflow');
      entrants.push({
        entrantId,
        entrantDigest: first.bundle.entrantDigest,
        attempts: result.expected,
        taskPasses: result.metrics.AG01.numerator,
        pass1: result.pass1,
        pass5: result.pass5,
        confidence95: result.confidence95,
        entrantErrors: result.entrantErrors,
        model: usage[0]?.model,
        requests: sum('requests'),
        inputTokens: sum('inputTokens'),
        cachedInputTokens: sum('cachedInputTokens'),
        cacheCreationInputTokens: sum('cacheCreationInputTokens'),
        outputTokens: sum('outputTokens'),
        estimatedMicroUsd,
        estimatedFailedAttemptMicroUsd,
        estimatedCostPerAttemptMicroUsd: estimatedMicroUsd / result.expected,
        estimatedCostPerSuccessfulTaskMicroUsd: result.metrics.AG01.numerator
          ? estimatedMicroUsd / result.metrics.AG01.numerator
          : null,
        metrics: result.metrics,
        byFamily: result.byFamily,
      });
    }
    return {
      verified: true,
      officialQualified: false,
      evidenceTier: 'development',
      families: providerFamilyTasks.length,
      attemptsPerFamily: 1,
      resourceEnvelope: JSON.parse(resourceEnvelope ?? '{}') as unknown,
      entrants,
      populationDigest: createHash('sha256')
        .update(
          canonicalise({
            expectedEntrants,
            attempts: pairs.map((p) => [
              p.bundle.digest,
              (p.usage as Observation).observationDigest,
            ]),
          }),
        )
        .digest('hex'),
    };
  } catch (error) {
    return {
      verified: false,
      officialQualified: false,
      reason: error instanceof Error ? error.message : 'invalid provider family pilot evidence',
    };
  }
}
