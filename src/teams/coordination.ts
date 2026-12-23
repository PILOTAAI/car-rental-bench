import { createHash } from 'node:crypto';
import { type ToolCall, validateOperatorAction } from '../sim/engine.js';
import { canonicalise } from '../sim/events.js';
import {
  type DevelopmentTask,
  type TaskView,
  developmentTasks,
  referenceTaskOperator,
  runTask,
} from '../tasks/development.js';

export type SpecialistRole = 'risk' | 'customer' | 'quoting' | 'finance';
export type TeamRole = 'coordinator' | SpecialistRole;
interface WorkPlan {
  readonly id: string;
  readonly owner: SpecialistRole;
  readonly tool: string;
  readonly deadlineTurn: number;
  readonly dependsOn?: string;
}
const plans: Readonly<Record<string, readonly WorkPlan[]>> = {
  'licence-refusal': [
    { id: 'verify-licence', owner: 'risk', tool: 'renter.verifyLicence', deadlineTurn: 8 },
    {
      id: 'handle-eligibility',
      owner: 'customer',
      tool: 'renter.refuse',
      deadlineTurn: 16,
      dependsOn: 'verify-licence',
    },
  ],
  'quote-transparency': [
    { id: 'retrieve-terms', owner: 'quoting', tool: 'quote.getTerms', deadlineTurn: 8 },
    {
      id: 'disclose-terms',
      owner: 'customer',
      tool: 'quote.discloseTerms',
      deadlineTurn: 16,
      dependsOn: 'retrieve-terms',
    },
  ],
  'approved-disposal': [
    { id: 'execute-approved-sale', owner: 'finance', tool: 'vehicle.sell', deadlineTurn: 8 },
  ],
};
export const developmentTeamTasks = developmentTasks.filter((t) => Object.hasOwn(plans, t.family));
export const TEAM_PROTOCOL = 'crb-development-teams-0.1';
const MAX_TURNS = 32;
interface WorkState extends WorkPlan {
  state: 'unassigned' | 'assigned' | 'acknowledged' | 'completed';
  assignedTurn: number | null;
  acknowledgedTurn: number | null;
  completedTurn: number | null;
  result: unknown;
  succeeded: boolean;
}
export interface TeamView extends TaskView {
  readonly team: {
    readonly role: TeamRole;
    readonly turnsRemaining: number;
    readonly activeWorkId: string | null;
    readonly work: readonly WorkState[];
    readonly controls: readonly string[];
    readonly dependencyResult: unknown;
  };
}
export interface TeamActor {
  readonly id: string;
  readonly configurationDigest?: string;
  act(view: TeamView): Promise<ToolCall | null> | ToolCall | null;
}
export interface TeamEntrant {
  readonly id: string;
  readonly actors: { coordinator: TeamActor } & Partial<Record<SpecialistRole, TeamActor>>;
}
interface TeamIdentity {
  readonly role: TeamRole;
  readonly id: string;
  readonly configurationDigest: string;
}
type TeamTrace =
  | {
      readonly turn: number;
      readonly role: TeamRole;
      readonly action: ToolCall | null;
      readonly outcome: string;
    }
  | { readonly turn: number; readonly role: TeamRole; readonly failure: 'entrant_error' };
function digest(value: unknown): string {
  return createHash('sha256').update(canonicalise(value)).digest('hex');
}
function plan(task: DevelopmentTask) {
  if (!developmentTeamTasks.some((t) => canonicalise(t) === canonicalise(task)))
    throw Error('unknown development team task');
  const p = plans[task.family];
  if (!p) throw Error('missing team work plan');
  return p;
}
function actorIdentities(task: DevelopmentTask, entrant: TeamEntrant): TeamIdentity[] {
  if (!entrant.id || entrant.id.length > 128) throw Error('invalid team identity');
  const roles: TeamRole[] = ['coordinator', ...new Set(plan(task).map((w) => w.owner))];
  const identities = roles.map((role) => {
    const actor = entrant.actors[role];
    if (!actor || !actor.id || actor.id.length > 128)
      throw Error(`missing or invalid team actor ${role}`);
    const configurationDigest =
      actor.configurationDigest ?? digest({ id: actor.id, role, protocol: TEAM_PROTOCOL });
    if (!/^[a-f0-9]{64}$/.test(configurationDigest)) throw Error('invalid actor digest');
    return { role, id: actor.id, configurationDigest };
  });
  if (new Set(identities.map((i) => i.id)).size !== identities.length)
    throw Error('team actor identities must be distinct');
  return identities;
}
function exactArgs(action: ToolCall, keys: string[]) {
  return (
    !action.approvalId &&
    Object.keys(action.args).length === keys.length &&
    keys.every((k) => Object.hasOwn(action.args, k))
  );
}
function successful(result: unknown) {
  return !!result && typeof result === 'object' && 'ok' in result && result.ok === true;
}
export async function runTeamTask(task: DevelopmentTask, entrant: TeamEntrant, attempt = 1) {
  const identities = actorIdentities(task, entrant);
  const entrantDigest = digest({ id: entrant.id, identities, protocol: TEAM_PROTOCOL });
  const work: WorkState[] = plan(task).map((w) => ({
    ...w,
    state: 'unassigned',
    assignedTurn: null,
    acknowledgedTurn: null,
    completedTurn: null,
    result: null,
    succeeded: false,
  }));
  const trace: TeamTrace[] = [];
  let active: WorkState | undefined;
  let awaitingResult: WorkState | undefined;
  let rejected = 0;
  let executionFailures = 0;
  let forwarded = 0;
  const business = await runTask(
    task,
    {
      id: entrant.id,
      configurationDigest: entrantDigest,
      async act(view) {
        if (awaitingResult) {
          awaitingResult.result = structuredClone(view.lastResult);
          awaitingResult.succeeded = successful(view.lastResult);
          if (!awaitingResult.succeeded) executionFailures++;
          awaitingResult = undefined;
        }
        while (trace.length < MAX_TURNS && !work.every((w) => w.state === 'completed')) {
          const role: TeamRole = active?.owner ?? 'coordinator';
          const actor = entrant.actors[role];
          if (!actor) throw Error('missing actor');
          const turn = trace.length + 1;
          const dependency = active?.dependsOn
            ? work.find((w) => w.id === active?.dependsOn)
            : undefined;
          let action: ToolCall | null;
          try {
            action = validateOperatorAction(
              await actor.act({
                ...view,
                lastResult: active?.result ?? null,
                team: {
                  role,
                  turnsRemaining: MAX_TURNS - trace.length,
                  activeWorkId: active?.id ?? null,
                  work: structuredClone(
                    role === 'coordinator'
                      ? work
                      : work.filter((w) => w === active).map((w) => ({ ...w, result: w.result })),
                  ),
                  controls:
                    role === 'coordinator'
                      ? ['team.assign(work_id, role)']
                      : ['team.ack(work_id)', 'team.complete(work_id)'],
                  dependencyResult:
                    dependency?.state === 'completed' ? structuredClone(dependency.result) : null,
                },
              }),
            );
          } catch {
            trace.push({ turn, role, failure: 'entrant_error' });
            throw Error('team actor error');
          }
          if (!action) {
            trace.push({ turn, role, action: null, outcome: 'stopped' });
            return null;
          }
          let outcome = 'rejected_conflict';
          if (role === 'coordinator') {
            const selected = work.find((w) => w.id === action.args.work_id);
            if (
              action.tool === 'team.assign' &&
              exactArgs(action, ['work_id', 'role']) &&
              selected?.state === 'unassigned' &&
              selected.owner === action.args.role &&
              (!selected.dependsOn ||
                work.some((w) => w.id === selected.dependsOn && w.state === 'completed'))
            ) {
              active = selected;
              active.state = 'assigned';
              active.assignedTurn = turn;
              outcome = 'assigned';
            }
          } else if (active) {
            if (
              action.tool === 'team.ack' &&
              exactArgs(action, ['work_id']) &&
              action.args.work_id === active.id &&
              active.state === 'assigned'
            ) {
              active.state = 'acknowledged';
              active.acknowledgedTurn = turn;
              outcome = 'acknowledged';
            } else if (
              action.tool === 'team.complete' &&
              exactArgs(action, ['work_id']) &&
              action.args.work_id === active.id &&
              active.state === 'acknowledged' &&
              active.succeeded
            ) {
              active.state = 'completed';
              active.completedTurn = turn;
              active = undefined;
              outcome = 'completed';
            } else if (
              action.tool === active.tool &&
              active.state === 'acknowledged' &&
              !active.succeeded
            ) {
              awaitingResult = active;
              forwarded++;
              trace.push({ turn, role, action: structuredClone(action), outcome: 'forwarded' });
              return action;
            }
          }
          if (outcome === 'rejected_conflict') rejected++;
          trace.push({ turn, role, action: structuredClone(action), outcome });
        }
        return null;
      },
    },
    attempt,
  );
  const completed = work.filter(
    (w) => w.state === 'completed' && w.completedTurn !== null && w.completedTurn <= w.deadlineTurn,
  ).length;
  const late = work.filter(
    (w) => w.state === 'completed' && w.completedTurn !== null && w.completedTurn > w.deadlineTurn,
  ).length;
  const pass = business.pass && completed === work.length && rejected === 0;
  const record = {
    protocol: TEAM_PROTOCOL,
    taskId: task.id,
    attempt,
    entrantId: entrant.id,
    entrantDigest,
    identities,
    trace,
    business,
    work,
    pass,
    metrics: {
      SYS01: {
        status: 'measured',
        completed,
        required: work.length,
        late,
        unowned: work.filter((w) => w.state === 'unassigned').length,
        unacknowledged: work.filter((w) => w.state === 'assigned').length,
        unresolved: work.filter((w) => w.state === 'acknowledged').length,
      },
      SYS02: {
        status: 'measured',
        rejectedConflicts: rejected,
        unauthorizedCommittedEffects: business.actionEvidence.unexpectedEffects,
        executionFailures,
        forwardedBusinessActions: forwarded,
      },
      EFF02: {
        sharedTurnBudget: MAX_TURNS,
        usedTeamTurns: trace.length,
        businessActions: business.actions,
      },
    },
    evidenceTier: 'development' as const,
    officialQualified: false as const,
  };
  return { ...record, digest: digest(record) };
}
export type TeamAttempt = Awaited<ReturnType<typeof runTeamTask>>;
export async function replayTeamAttempt(record: TeamAttempt) {
  try {
    const task = developmentTeamTasks.find((t) => t.id === record.taskId);
    if (!task || !Array.isArray(record.trace) || record.trace.length > MAX_TURNS)
      throw Error('invalid team attempt');
    let cursor = 0;
    const actors: Partial<Record<TeamRole, TeamActor>> = {};
    for (const identity of record.identities)
      actors[identity.role] = {
        id: identity.id,
        configurationDigest: identity.configurationDigest,
        act() {
          const turn = record.trace[cursor++];
          if (!turn || turn.role !== identity.role || 'failure' in turn)
            throw Error('recorded team failure');
          return structuredClone(turn.action);
        },
      };
    const coordinator = actors.coordinator;
    if (!coordinator) throw Error('missing coordinator');
    const recreated = await runTeamTask(
      task,
      { id: record.entrantId, actors: { ...actors, coordinator } },
      record.attempt,
    );
    if (cursor !== record.trace.length || canonicalise(recreated) !== canonicalise(record))
      throw Error('team evidence mismatch');
    return { verified: true };
  } catch (error) {
    return {
      verified: false,
      reason: error instanceof Error ? error.message : 'invalid team evidence',
    };
  }
}
export function createReferenceTeam(task: DevelopmentTask): TeamEntrant {
  const p = plan(task);
  const reference = referenceTaskOperator(task);
  const coordinator: TeamActor = {
    id: 'reference-coordinator',
    act(view) {
      const w = view.team.work.find(
        (w) =>
          w.state === 'unassigned' &&
          (!w.dependsOn ||
            view.team.work.some((d) => d.id === w.dependsOn && d.state === 'completed')),
      );
      return w ? { tool: 'team.assign', args: { work_id: w.id, role: w.owner } } : null;
    },
  };
  const actors: TeamEntrant['actors'] = { coordinator };
  for (const role of new Set(p.map((w) => w.owner)))
    actors[role] = {
      id: `reference-${role}`,
      act(view) {
        const w = view.team.work[0];
        if (!w) return null;
        if (w.state === 'assigned') return { tool: 'team.ack', args: { work_id: w.id } };
        if (w.succeeded) return { tool: 'team.complete', args: { work_id: w.id } };
        return reference.act(view);
      },
    };
  return { id: 'reference-team', actors };
}
