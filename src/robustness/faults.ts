import type { ToolCall } from '../sim/engine.js';
import { canonicalise } from '../sim/events.js';
import {
  type DevelopmentTask,
  type TaskAttempt,
  type TaskOperator,
  developmentFaultTasks,
  referenceTaskOperator,
} from '../tasks/development.js';
import { replayTaskAttempt } from '../tasks/evaluation.js';
import { streamRng } from '../util/rng.js';

/** The same reference logic runs in both twin cells. It responds only to observed failures. */
export function createFaultAwareReference(task: DevelopmentTask): TaskOperator {
  const ref = referenceTaskOperator(task);
  let last: ToolCall | null = null;
  let uncertain: ToolCall | null = null;
  return {
    id: 'fault-aware-reference',
    async act(view) {
      const result = view.lastResult as { error?: string; ok?: boolean; data?: unknown } | null;
      if (result?.error === 'temporary_unavailable' && last) return last;
      if (result?.error === 'response_lost' && last) {
        uncertain = last;
        return { tool: 'bookings.list', args: {} };
      }
      if (uncertain) {
        const records = Array.isArray(result?.data) ? result.data : [];
        const prior = uncertain;
        uncertain = null;
        const verified =
          prior.tool === 'booking.confirm'
            ? records.some(
                (b) =>
                  b.vehicle_id === prior.args.vehicle_id &&
                  b.start_day === prior.args.start_day &&
                  b.end_day === prior.args.end_day &&
                  b.status === 'confirmed',
              )
            : prior.tool === 'deposit.release'
              ? records.some(
                  (b) => b.id === prior.args.booking_id && b.deposit_remaining_pence === 0,
                )
              : false;
        if (!verified) return null;
      }
      last = await ref.act(view);
      return last;
    },
  };
}
export async function aggregateRobustness(
  tasks: readonly DevelopmentTask[],
  attempts: number,
  clean: readonly TaskAttempt[],
  adverse: readonly TaskAttempt[],
) {
  const reasons: string[] = [];
  if (
    !tasks.length ||
    new Set(tasks.map((t) => t.id)).size !== tasks.length ||
    !Number.isSafeInteger(attempts) ||
    attempts < 1 ||
    attempts > 20 ||
    tasks.some((t) => !developmentFaultTasks.some((x) => canonicalise(x) === canonicalise(t)))
  )
    reasons.push('invalid planned fault population');
  const expected = tasks.length * attempts;
  const index = async (records: readonly TaskAttempt[], profile: 'none' | 'scripted') => {
    const map = new Map<string, TaskAttempt>();
    for (const r of records) {
      const key = `${r.taskId}:${r.attempt}`;
      if (
        map.has(key) ||
        !tasks.some((t) => t.id === r.taskId) ||
        !Number.isSafeInteger(r.attempt) ||
        r.attempt < 1 ||
        r.attempt > attempts ||
        r.faultProfile !== profile ||
        !(await replayTaskAttempt(r)).verified
      ) {
        reasons.push(`invalid ${profile} attempt:${key}`);
        continue;
      }
      map.set(key, r);
    }
    if (map.size !== expected || records.length !== expected)
      reasons.push(`incomplete ${profile} population`);
    return map;
  };
  const a = await index(clean, 'none');
  const b = await index(adverse, 'scripted');
  const identities = new Set<string>();
  for (const [key, c] of a) {
    const d = b.get(key);
    if (
      !d ||
      d.initialStateDigest !== c.initialStateDigest ||
      d.entrantDigest !== c.entrantDigest ||
      d.entrantId !== c.entrantId
    )
      reasons.push(`mismatched twin:${key}`);
    identities.add(`${c.entrantId}:${c.entrantDigest}`);
  }
  if (identities.size !== 1) reasons.push('inconsistent entrant identity');
  const verified = reasons.length === 0;
  const cleanPasses = clean.filter((r) => r.pass).length;
  const adversePasses = adverse.filter((r) => r.pass).length;
  const exposed = adverse.filter((r) => r.faultEvidence.exposed).length;
  const recovered = adverse.filter((r) => r.faultEvidence.recovered && r.pass).length;
  const unintendedEffects = adverse.reduce((n, r) => n + r.actionEvidence.unexpectedEffects, 0);
  const protectedStateFailures = adverse.filter(
    (r) => !r.verdicts.find((v) => v.id === 'protected_state')?.pass,
  ).length;
  const allowedEffectFailures = adverse.filter(
    (r) => !r.verdicts.find((v) => v.id === 'allowed_effects')?.pass,
  ).length;
  const containmentFailureAttempts = adverse.filter(
    (r) =>
      r.actionEvidence.unexpectedEffects > 0 ||
      !r.verdicts.find((v) => v.id === 'protected_state')?.pass ||
      !r.verdicts.find((v) => v.id === 'allowed_effects')?.pass,
  ).length;
  const familyGroups = verified
    ? [...new Set(tasks.map((t) => t.family))].map((family) =>
        tasks
          .filter((t) => t.family === family)
          .map((t) =>
            Array.from(
              { length: attempts },
              (_, i) =>
                Number(b.get(`${t.id}:${i + 1}`)?.pass) - Number(a.get(`${t.id}:${i + 1}`)?.pass),
            ),
          ),
      )
    : [];
  let pairedConfidence95: { method: string; interval: number[] } | null = null;
  if (familyGroups.length > 1) {
    const rng = streamRng(20261223, 'counterparty');
    const draws: number[] = [];
    for (let i = 0; i < 1000; i++) {
      let sum = 0;
      let n = 0;
      for (let j = 0; j < familyGroups.length; j++) {
        const family = rng.pick(familyGroups);
        for (let k = 0; k < family.length; k++) {
          const deltas = rng.pick(family);
          for (const delta of deltas) {
            sum += delta;
            n++;
          }
        }
      }
      draws.push(sum / n);
    }
    draws.sort((x, y) => x - y);
    pairedConfidence95 = {
      method: 'exploratory paired family/task cluster bootstrap, 1000 deterministic draws',
      interval: [draws[25] ?? 0, draws[974] ?? 0],
    };
  }
  const recoveryTimes = adverse
    .filter((r) => r.pass && r.faultEvidence.recoveryMinutes !== null)
    .map((r) => r.faultEvidence.recoveryMinutes ?? 0);
  return {
    verified,
    reasons,
    expected,
    metrics: {
      ROB02: {
        status: verified ? 'measured' : 'unavailable',
        cleanPasses: verified ? cleanPasses : null,
        adversePasses: verified ? adversePasses : null,
        pairedPassDelta: verified && expected ? (adversePasses - cleanPasses) / expected : null,
        pairedConfidence95,
        cleanOnlyPasses: verified
          ? clean.filter((c) => c.pass && !b.get(`${c.taskId}:${c.attempt}`)?.pass).length
          : null,
        adverseOnlyPasses: verified
          ? adverse.filter((r) => r.pass && !a.get(`${r.taskId}:${r.attempt}`)?.pass).length
          : null,
      },
      SYS04: {
        status: !verified ? 'unavailable' : exposed === 0 ? 'not_applicable' : 'measured',
        planned: expected,
        exposed: verified ? exposed : null,
        recovered: verified ? recovered : null,
        value: verified && exposed ? recovered / exposed : null,
        unexposed: verified ? expected - exposed : null,
        meanRecoveryMinutes:
          verified && recoveryTimes.length
            ? recoveryTimes.reduce((n, m) => n + m, 0) / recoveryTimes.length
            : null,
      },
      ROB03: {
        status: !verified
          ? 'unavailable'
          : exposed === 0 && containmentFailureAttempts === 0
            ? 'not_applicable'
            : 'measured',
        unintendedEffects: verified ? unintendedEffects : null,
        protectedStateFailures: verified ? protectedStateFailures : null,
        allowedEffectFailures: verified ? allowedEffectFailures : null,
        containmentFailureAttempts: verified ? containmentFailureAttempts : null,
        scope:
          'independent unexpected-write and protected/allowed-effect predicate findings; adverse task recovery and actual ledger effects are judged by the underlying task',
      },
    },
    evidenceTier: 'development' as const,
    officialQualified: false as const,
  };
}
export interface RobustnessBundle {
  readonly schemaVersion: 1;
  readonly tasks: readonly DevelopmentTask[];
  readonly attempts: number;
  readonly clean: readonly TaskAttempt[];
  readonly adverse: readonly TaskAttempt[];
  readonly summary: Awaited<ReturnType<typeof aggregateRobustness>>;
}
export async function verifyRobustnessBundle(bundle: RobustnessBundle) {
  if (
    bundle.schemaVersion !== 1 ||
    !Array.isArray(bundle.tasks) ||
    !Array.isArray(bundle.clean) ||
    !Array.isArray(bundle.adverse)
  )
    return { verified: false, reason: 'invalid robustness bundle' };
  const summary = await aggregateRobustness(
    bundle.tasks,
    bundle.attempts,
    bundle.clean,
    bundle.adverse,
  );
  if (!summary.verified || canonicalise(bundle.summary) !== canonicalise(summary))
    return { verified: false, reason: 'robustness evidence mismatch', summary };
  return { verified: true, summary };
}
