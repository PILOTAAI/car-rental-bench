import { createHash } from 'node:crypto';
import { type HumanTaskEntrant, verifyHumanTaskObservation } from '../operators/human-entrant.js';
import { canonicalise } from '../sim/events.js';
import { TASK_PROTOCOL, type TaskAttempt } from '../tasks/development.js';
import { passK } from '../tasks/evaluation.js';
import { providerFamilyTasks } from './provider-family.js';
const digest = (value: unknown) => createHash('sha256').update(canonicalise(value)).digest('hex');
export function createHumanFamilyPlan(participants: readonly string[], attempts: number) {
  if (
    !Array.isArray(participants) ||
    !participants.length ||
    participants.length > providerFamilyTasks.length ||
    new Set(participants).size !== participants.length ||
    !participants.every((p) => typeof p === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(p)) ||
    !Number.isSafeInteger(attempts) ||
    attempts < 1 ||
    attempts > 20 ||
    attempts > participants.length
  )
    throw Error('invalid participant roster or repeat assignment');
  const cells = Array.from({ length: attempts }, (_, round) =>
    providerFamilyTasks.map((task, index) => ({
      taskId: task.id,
      taskVersion: task.version,
      family: task.family,
      attempt: round + 1,
      participantRef: participants[(index + round) % participants.length] as string,
    })),
  ).flat();
  const plan = {
    schemaVersion: 1,
    protocol: TASK_PROTOCOL,
    participants: [...participants],
    attemptsPerFamily: attempts,
    cells,
    officialQualified: false as const,
  };
  return { ...plan, planDigest: digest(plan) };
}
export type HumanFamilyPlan = ReturnType<typeof createHumanFamilyPlan>;
interface Pair {
  record: TaskAttempt;
  workload: ReturnType<HumanTaskEntrant['observation']>;
}
/** Human workload and pass statistics from the exact preassigned public family population. */
export async function verifyHumanFamilyPopulation(plan: HumanFamilyPlan, pairs: readonly Pair[]) {
  try {
    const expected = createHumanFamilyPlan(plan.participants, plan.attemptsPerFamily);
    if (
      canonicalise(plan) !== canonicalise(expected) ||
      !Array.isArray(pairs) ||
      pairs.length !== expected.cells.length
    )
      throw Error('invalid or incomplete human family population');
    const planned = new Map(expected.cells.map((c) => [`${c.taskId}:${c.attempt}`, c]));
    const byFamily = new Map<string, { attempts: number; passes: number; interactionMs: number }>();
    const byParticipant = new Map(
      plan.participants.map((p) => [p, { attempts: 0, passes: 0, interactionMs: 0 }]),
    );
    let interactionMs = 0;
    let successes = 0;
    let failedInteractionMs = 0;
    let entrantErrors = 0;
    const traceDigests = [];
    for (const { record, workload } of pairs) {
      const key = `${record.taskId}:${record.attempt}`;
      const cell = planned.get(key);
      if (
        !cell ||
        record.taskVersion !== cell.taskVersion ||
        record.family !== cell.family ||
        record.faultProfile !== 'none' ||
        workload.participantRef !== cell.participantRef
      )
        throw Error('unexpected, duplicate or incorrectly assigned human trial');
      const result = await verifyHumanTaskObservation(record, workload);
      if (!result.verified || result.interactionMs === undefined)
        throw Error('invalid human workload observation');
      planned.delete(key);
      const participant = byParticipant.get(cell.participantRef);
      if (!participant) throw Error('unknown participant');
      const family = byFamily.get(cell.family) ?? { attempts: 0, passes: 0, interactionMs: 0 };
      byFamily.set(cell.family, family);
      for (const group of [participant, family]) {
        group.attempts++;
        group.passes += Number(record.pass);
        group.interactionMs += result.interactionMs;
      }
      interactionMs += result.interactionMs;
      successes += Number(record.pass);
      if (!record.pass) failedInteractionMs += result.interactionMs;
      if (record.status === 'entrant_error') entrantErrors++;
      traceDigests.push({ key, record: record.digest, workload: workload.observationDigest });
    }
    if (planned.size || !Number.isSafeInteger(interactionMs))
      throw Error('incomplete or overflowed human population');
    const families = [...byFamily.entries()].map(([family, stats]) => ({
      family,
      ...stats,
      pass1: stats.passes / stats.attempts,
      pass5: passK(stats.passes, stats.attempts, 5),
    }));
    return {
      verified: true,
      officialQualified: false,
      evidenceTier: 'development',
      families: providerFamilyTasks.length,
      attemptsPerFamily: plan.attemptsPerFamily,
      attempts: pairs.length,
      taskPasses: successes,
      pass1: successes / pairs.length,
      pass5:
        plan.attemptsPerFamily >= 5
          ? families.reduce((sum, f) => sum + (f.pass5 ?? 0), 0) / families.length
          : null,
      entrantErrors,
      interactionMs,
      failedInteractionMs,
      interactionMsPerAttempt: interactionMs / pairs.length,
      interactionMsPerSuccessfulTask: successes ? interactionMs / successes : null,
      byFamily: families,
      byParticipant: [...byParticipant.entries()].map(([participantRef, counts]) => ({
        participantRef,
        ...counts,
      })),
      populationDigest: digest({
        plan: plan.planDigest,
        traceDigests: traceDigests.sort((a, b) => a.key.localeCompare(b.key)),
      }),
    };
  } catch (error) {
    return {
      verified: false,
      officialQualified: false,
      reason: error instanceof Error ? error.message : 'invalid human family population',
    };
  }
}
