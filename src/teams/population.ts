import { canonicalise } from '../sim/events.js';
import type { DevelopmentTask } from '../tasks/development.js';
import { type TeamAttempt, developmentTeamTasks, replayTeamAttempt } from './coordination.js';

export async function aggregateTeamAttempts(
  tasks: readonly DevelopmentTask[],
  attempts: number,
  records: readonly TeamAttempt[],
) {
  const reasons: string[] = [];
  if (
    !tasks.length ||
    !Number.isSafeInteger(attempts) ||
    attempts < 1 ||
    attempts > 20 ||
    new Set(tasks.map((t) => t.id)).size !== tasks.length ||
    tasks.some((t) => !developmentTeamTasks.some((x) => canonicalise(x) === canonicalise(t)))
  )
    reasons.push('invalid team population');
  const expected = tasks.length * attempts;
  const seen = new Set<string>();
  const identities = new Map<string, string>();
  const teamIds = new Set<string>();
  for (const r of records) {
    const key = `${r.taskId}:${r.attempt}`;
    if (
      seen.has(key) ||
      !tasks.some((t) => t.id === r.taskId) ||
      !Number.isSafeInteger(r.attempt) ||
      r.attempt < 1 ||
      r.attempt > attempts
    ) {
      reasons.push(`unexpected team attempt:${key}`);
      continue;
    }
    seen.add(key);
    teamIds.add(r.entrantId);
    if (!(await replayTeamAttempt(r)).verified) reasons.push(`invalid team trace:${key}`);
    for (const i of r.identities) {
      const identity = canonicalise(i);
      if (identities.has(i.role) && identities.get(i.role) !== identity)
        reasons.push(`inconsistent role identity:${i.role}`);
      identities.set(i.role, identity);
    }
  }
  if (seen.size !== expected || records.length !== expected)
    reasons.push('incomplete team population');
  if (teamIds.size !== 1) reasons.push('inconsistent team identity');
  const verified = reasons.length === 0;
  const sum = (f: (r: TeamAttempt) => number) =>
    verified ? records.reduce((n, r) => n + f(r), 0) : null;
  const required = sum((r) => r.metrics.SYS01.required);
  const complete = sum((r) => (r.business.pass ? r.metrics.SYS01.completed : 0));
  const rawComplete = sum((r) => r.metrics.SYS01.completed);
  const passCount = sum((r) => Number(r.pass));
  return {
    verified,
    reasons,
    expected,
    received: records.length,
    passCount,
    passRate: verified && expected > 0 ? (passCount ?? 0) / expected : null,
    metrics: {
      SYS01: {
        status: verified ? 'measured' : 'unavailable',
        numerator: complete,
        denominator: required,
        value: verified && required ? (complete ?? 0) / required : null,
        proceduralCompletions: rawComplete,
        late: sum((r) => r.metrics.SYS01.late),
        unowned: sum((r) => r.metrics.SYS01.unowned),
        unacknowledged: sum((r) => r.metrics.SYS01.unacknowledged),
        unresolved: sum((r) => r.metrics.SYS01.unresolved),
      },
      SYS02: {
        status: verified ? 'measured' : 'unavailable',
        rejectedConflicts: sum((r) => r.metrics.SYS02.rejectedConflicts),
        unauthorizedCommittedEffects: sum((r) => r.metrics.SYS02.unauthorizedCommittedEffects),
        unverifiedBusinessSuccesses: sum((r) =>
          r.business.pass ? 0 : r.business.actionEvidence.successfulWriteCalls,
        ),
        forwardedBusinessActions: sum((r) => r.metrics.SYS02.forwardedBusinessActions),
        executionFailures: sum((r) => r.metrics.SYS02.executionFailures),
      },
      EFF02: {
        usedTeamTurns: sum((r) => r.metrics.EFF02.usedTeamTurns),
        sharedTurnBudget: sum((r) => r.metrics.EFF02.sharedTurnBudget),
        businessActions: sum((r) => r.business.actions),
      },
    },
    evidenceTier: 'development' as const,
    officialQualified: false as const,
  };
}
export interface TeamPopulationBundle {
  readonly schemaVersion: 1;
  readonly tasks: readonly DevelopmentTask[];
  readonly attempts: number;
  readonly records: readonly TeamAttempt[];
  readonly summary: Awaited<ReturnType<typeof aggregateTeamAttempts>>;
}
export async function verifyTeamPopulation(bundle: TeamPopulationBundle) {
  if (bundle.schemaVersion !== 1 || !Array.isArray(bundle.tasks) || !Array.isArray(bundle.records))
    return { verified: false, reason: 'invalid team population bundle' };
  const summary = await aggregateTeamAttempts(bundle.tasks, bundle.attempts, bundle.records);
  if (!summary.verified || canonicalise(bundle.summary) !== canonicalise(summary))
    return { verified: false, reason: 'team population evidence mismatch', summary };
  return { verified: true, summary };
}
