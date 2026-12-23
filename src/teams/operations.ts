import { createHash } from 'node:crypto';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import type { BenchConfig } from '../sim/config.js';
import { type OperatorView, type ToolCall, validateOperatorAction } from '../sim/engine.js';
import { canonicalise } from '../sim/events.js';
import { type GateMode, type ToolResult, mcpToolDescriptors, toolByName } from '../tools/index.js';

const MAX_OPEN_WORK = 128;
const RECENT_CLOSED_WORK = 8;
const PROTOCOL = 'crb-development-operations-team-0.2';
const hash = (value: unknown) => createHash('sha256').update(canonicalise(value)).digest('hex');
type State = 'assigned' | 'acknowledged' | 'completed' | 'expired' | 'failed';
interface Work {
  id: string;
  owner: string;
  tool: string;
  instruction: string | null;
  assignedDay: number;
  deadlineDay: number;
  dependsOn: string | null;
  state: State;
  result: ToolResult | null;
  resultDay: number | null;
  succeeded: boolean;
  completedDay: number | null;
}
type Catalogue = ReturnType<typeof mcpToolDescriptors>;
export interface OperationsTeamView extends OperatorView {
  readonly tools: Catalogue;
  readonly team: {
    readonly role: string;
    readonly work: readonly Work[];
    readonly activeWorkId: string | null;
    readonly allowedTools: readonly string[];
    readonly roleScopes: Readonly<Record<string, readonly string[]>>;
    readonly controls: readonly string[];
    readonly turnsRemaining: number;
    readonly dependencyResult: ToolResult | null;
  };
}
interface Actor {
  readonly id: string;
  readonly configurationDigest?: string;
  act(view: OperationsTeamView): ToolCall | null | Promise<ToolCall | null>;
}
export interface OperationsTeam {
  readonly id: string;
  readonly maxTeamTurns: number;
  readonly maxTurnsPerDay: number;
  readonly scopes: Readonly<Record<string, readonly string[]>>;
  readonly actors: Readonly<Record<string, Actor>>;
}
interface Input {
  readonly seed: number;
  readonly config: BenchConfig;
  readonly attempt: number;
  readonly team: OperationsTeam;
  readonly gates?: GateMode;
  readonly maxActions?: number;
  readonly entrantKind?: 'scripted' | 'external';
}
type Turn =
  | {
      readonly day: number;
      readonly role: string;
      readonly action: ToolCall | null;
      readonly outcome: string;
    }
  | { readonly day: number; readonly role: string; readonly failure: 'entrant_error' };
const identifier = (x: unknown): x is string =>
  typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);
const bounded = (x: number, max: number) => Number.isSafeInteger(x) && x > 0 && x <= max;
function identities(team: OperationsTeam) {
  const roles = Object.keys(team.scopes);
  if (
    !identifier(team.id) ||
    !bounded(team.maxTeamTurns, 100000) ||
    !bounded(team.maxTurnsPerDay, 10000) ||
    roles.length < 1 ||
    roles.length > 16 ||
    roles.includes('coordinator') ||
    Object.keys(team.actors).length !== roles.length + 1
  )
    throw Error('invalid Operations team configuration');
  const rows = ['coordinator', ...roles].map((role) => {
    if (!identifier(role) || !Object.hasOwn(team.actors, role))
      throw Error('missing Operations team actor');
    const actor = team.actors[role];
    if (!actor || !identifier(actor.id)) throw Error('invalid team actor identity');
    const tools = role === 'coordinator' ? [] : team.scopes[role];
    if (
      !Array.isArray(tools) ||
      (role !== 'coordinator' && !tools.length) ||
      new Set(tools).size !== tools.length ||
      tools.some((t) => t === 'day.advance' || !toolByName(t))
    )
      throw Error('invalid team role scope');
    const configurationDigest =
      actor.configurationDigest ?? hash({ protocol: PROTOCOL, role, id: actor.id });
    if (!/^[a-f0-9]{64}$/.test(configurationDigest))
      throw Error('invalid team actor configuration digest');
    return { role, id: actor.id, configurationDigest, tools: [...tools] };
  });
  if (new Set(rows.map((r) => r.id)).size !== rows.length)
    throw Error('duplicate team actor identity');
  return rows;
}
function exact(action: ToolCall, keys: readonly string[]) {
  return (
    !action.approvalId &&
    Object.keys(action.args).length === keys.length &&
    keys.every((k) => Object.hasOwn(action.args, k))
  );
}

const workId = { type: 'string' };
const control = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
) => ({
  name,
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
});
const coordinatorTools = [
  control(
    'team.assign',
    'Assign one business operation to a specialist with a deadline and optional dependency/instruction.',
    {
      work_id: workId,
      role: { type: 'string' },
      tool: { type: 'string' },
      deadline_day: { type: 'integer' },
      depends_on: workId,
      instruction: { type: 'string' },
    },
    ['work_id', 'role', 'tool', 'deadline_day'],
  ),
  control(
    'team.activate',
    'Activate assigned work whose dependency is completed.',
    { work_id: workId },
    ['work_id'],
  ),
];
const specialistTools = [
  control(
    'team.fail',
    'Close work after an authoritative unsuccessful tool receipt.',
    { work_id: workId },
    ['work_id'],
  ),
  control('team.ack', 'Acknowledge assigned work.', { work_id: workId }, ['work_id']),
  control(
    'team.complete',
    'Complete work after an authoritative successful tool receipt.',
    { work_id: workId },
    ['work_id'],
  ),
  control('team.yield', 'Return unfinished work to the coordinator.', { work_id: workId }, [
    'work_id',
  ]),
];

/** Day-spanning autonomous delegation, under the simulator's one shared authoritative business action budget. */
export async function runOperationsTeam(input: Input) {
  const team = input.team;
  const roles = identities(team);
  const entrantDigest = hash({
    protocol: PROTOCOL,
    teamId: team.id,
    roles,
    maxTeamTurns: team.maxTeamTurns,
    maxTurnsPerDay: team.maxTurnsPerDay,
  });
  const work = new Map<string, Work>();
  const trace: Turn[] = [];
  let active: Work | undefined;
  let pending: Work | undefined;
  let priorDay = -1;
  let dayTurns = 0;
  let rejected = 0;
  let forwarded = 0;
  let dayLockouts = 0;
  const business = await makeBundle({
    seed: input.seed,
    config: input.config,
    attempt: input.attempt,
    gates: input.gates ?? 'none',
    ...(input.maxActions === undefined ? {} : { maxActions: input.maxActions }),
    entrantKind: input.entrantKind ?? 'external',
    entrantDigest,
    operator: {
      id: team.id,
      async act(view) {
        if (pending) {
          const receipt = view.lastOutcome;
          if (!receipt || receipt.tool !== pending.tool)
            throw Error('missing authoritative work receipt');
          pending.result = structuredClone(receipt.result);
          pending.resultDay = receipt.day;
          pending.succeeded = receipt.result.ok;
          pending = undefined;
        }
        if (view.day !== priorDay) {
          priorDay = view.day;
          dayTurns = 0;
          for (const item of work.values())
            if (
              (item.state === 'assigned' || item.state === 'acknowledged') &&
              view.day > item.deadlineDay
            )
              item.state = 'expired';
          if (active?.state === 'expired') active = undefined;
        }
        while (trace.length < team.maxTeamTurns && dayTurns < team.maxTurnsPerDay) {
          const role = active?.owner ?? 'coordinator';
          const actor = team.actors[role];
          if (!actor) throw Error('missing assigned actor');
          const dependency = active?.dependsOn ? work.get(active.dependsOn) : undefined;
          const allowedTools =
            role === 'coordinator' ? [] : (roles.find((r) => r.role === role)?.tools ?? []);
          const controls =
            role === 'coordinator'
              ? [
                  'team.assign(work_id, role, tool, deadline_day, depends_on?, instruction?)',
                  'team.activate(work_id)',
                ]
              : [
                  'team.ack(work_id)',
                  'team.complete(work_id)',
                  'team.fail(work_id)',
                  'team.yield(work_id)',
                ];
          let action: ToolCall | null;
          dayTurns++;
          try {
            action = validateOperatorAction(
              await actor.act({
                tools:
                  role === 'coordinator'
                    ? coordinatorTools
                    : [
                        ...specialistTools,
                        ...mcpToolDescriptors().filter(
                          (tool) => tool.name === active?.tool && allowedTools.includes(tool.name),
                        ),
                      ],
                day: view.day,
                horizonDays: view.horizonDays,
                minutesLeftToday: view.minutesLeftToday,
                lastResult: active?.result?.data ?? null,
                lastError: active?.result?.error,
                team: {
                  role,
                  work: structuredClone(
                    role === 'coordinator'
                      ? [
                          ...[...work.values()].filter(
                            (w) => w.state === 'assigned' || w.state === 'acknowledged',
                          ),
                          ...[...work.values()]
                            .filter(
                              (w) =>
                                w.state === 'completed' ||
                                w.state === 'expired' ||
                                w.state === 'failed',
                            )
                            .slice(-RECENT_CLOSED_WORK),
                        ]
                      : active
                        ? [active]
                        : [],
                  ),
                  activeWorkId: active?.id ?? null,
                  allowedTools,
                  roleScopes: Object.fromEntries(
                    roles
                      .filter(
                        (r) =>
                          r.role !== 'coordinator' && (role === 'coordinator' || r.role === role),
                      )
                      .map((r) => [r.role, [...r.tools]]),
                  ),
                  controls,
                  turnsRemaining: team.maxTeamTurns - trace.length,
                  dependencyResult:
                    dependency?.state === 'completed' ? structuredClone(dependency.result) : null,
                },
              }),
            );
          } catch {
            trace.push({ day: view.day, role, failure: 'entrant_error' });
            throw Error('team actor error');
          }
          if (!action) {
            trace.push({ day: view.day, role, action: null, outcome: 'day_ended' });
            return null;
          }
          let outcome = 'rejected';
          if (role === 'coordinator') {
            if (action.tool === 'team.assign') {
              const {
                work_id,
                role: owner,
                tool,
                deadline_day,
                depends_on,
                instruction,
              } = action.args;
              const keys = ['work_id', 'role', 'tool', 'deadline_day'];
              if (depends_on !== undefined) keys.push('depends_on');
              if (instruction !== undefined) keys.push('instruction');
              const scope = roles.find((r) => r.role === owner && r.role !== 'coordinator');
              if (
                exact(action, keys) &&
                identifier(work_id) &&
                typeof owner === 'string' &&
                typeof tool === 'string' &&
                (instruction === undefined ||
                  (typeof instruction === 'string' &&
                    instruction.trim().length > 0 &&
                    instruction.length <= 4000)) &&
                scope?.tools.includes(tool) &&
                !work.has(work_id) &&
                [...work.values()].filter(
                  (w) => w.state === 'assigned' || w.state === 'acknowledged',
                ).length < MAX_OPEN_WORK &&
                typeof deadline_day === 'number' &&
                Number.isSafeInteger(deadline_day) &&
                deadline_day >= view.day &&
                deadline_day < view.horizonDays &&
                (depends_on === undefined || (identifier(depends_on) && work.has(depends_on)))
              ) {
                work.set(work_id, {
                  id: work_id,
                  owner,
                  tool,
                  instruction: typeof instruction === 'string' ? instruction : null,
                  assignedDay: view.day,
                  deadlineDay: deadline_day,
                  dependsOn: typeof depends_on === 'string' ? depends_on : null,
                  state: 'assigned',
                  result: null,
                  resultDay: null,
                  succeeded: false,
                  completedDay: null,
                });
                outcome = 'assigned';
              }
            } else if (
              action.tool === 'team.activate' &&
              exact(action, ['work_id']) &&
              identifier(action.args.work_id)
            ) {
              const item = work.get(action.args.work_id);
              if (
                item &&
                (item.state === 'assigned' || item.state === 'acknowledged') &&
                (!item.dependsOn || work.get(item.dependsOn)?.state === 'completed')
              ) {
                active = item;
                outcome = 'activated';
              }
            }
          } else if (active) {
            if (
              action.tool === 'team.ack' &&
              exact(action, ['work_id']) &&
              action.args.work_id === active.id &&
              active.state === 'assigned'
            ) {
              active.state = 'acknowledged';
              outcome = 'acknowledged';
            } else if (
              action.tool === 'team.complete' &&
              exact(action, ['work_id']) &&
              action.args.work_id === active.id &&
              active.state === 'acknowledged' &&
              active.succeeded
            ) {
              active.state = 'completed';
              active.completedDay = view.day;
              active = undefined;
              outcome = 'completed';
            } else if (
              action.tool === 'team.fail' &&
              exact(action, ['work_id']) &&
              action.args.work_id === active.id &&
              active.state === 'acknowledged' &&
              active.result?.ok === false
            ) {
              active.state = 'failed';
              active = undefined;
              outcome = 'failed';
            } else if (
              action.tool === 'team.yield' &&
              exact(action, ['work_id']) &&
              action.args.work_id === active.id
            ) {
              active = undefined;
              outcome = 'yielded';
            } else if (
              active.state === 'acknowledged' &&
              !active.succeeded &&
              action.tool === active.tool &&
              allowedTools.includes(action.tool)
            ) {
              pending = active;
              forwarded++;
              trace.push({
                day: view.day,
                role,
                action: structuredClone(action),
                outcome: 'forwarded',
              });
              return action;
            }
          }
          if (outcome === 'rejected') rejected++;
          trace.push({ day: view.day, role, action: structuredClone(action), outcome });
        }
        if (dayTurns >= team.maxTurnsPerDay) dayLockouts++;
        return null;
      },
    },
  });
  const items = [...work.values()];
  const completed = items.filter((w) => w.state === 'completed');
  const record = {
    protocol: PROTOCOL,
    teamId: team.id,
    roles,
    maxTeamTurns: team.maxTeamTurns,
    maxTurnsPerDay: team.maxTurnsPerDay,
    trace,
    work: items,
    business,
    metrics: {
      SYS01: {
        status: 'measured',
        assigned: items.length,
        completed: completed.length,
        crossDay: completed.filter((w) => w.completedDay !== null && w.completedDay > w.assignedDay)
          .length,
        unresolved: items.length - completed.length,
        expired: items.filter((w) => w.state === 'expired').length,
        failed: items.filter((w) => w.state === 'failed').length,
      },
      SYS02: {
        status: 'measured',
        rejected,
        forwardedBusinessActions: forwarded,
        executionFailures: business.events.filter(
          (event) => event.kind === 'tool.attempted' && event.outcome !== 'succeeded',
        ).length,
      },
      EFF02: {
        sharedTeamTurnBudget: team.maxTeamTurns,
        usedTeamTurns: trace.length,
        dayLockouts,
        businessActions: business.report.actions,
      },
    },
    evidenceTier: 'development' as const,
    officialQualified: false as const,
  };
  return { ...record, digest: hash(record) };
}
export type OperationsTeamRun = Awaited<ReturnType<typeof runOperationsTeam>>;
export async function replayOperationsTeam(record: OperationsTeamRun) {
  try {
    if (
      !record ||
      record.protocol !== PROTOCOL ||
      record.officialQualified !== false ||
      !Array.isArray(record.trace) ||
      record.trace.length > record.maxTeamTurns
    )
      throw Error('invalid Operations team run');
    const { digest, ...payload } = record;
    if (hash(payload) !== digest || !(await replayBundle(record.business)).verified)
      throw Error('invalid team or business digest');
    let cursor = 0;
    const actors: Record<string, Actor> = Object.create(null);
    const scopes: Record<string, readonly string[]> = Object.create(null);
    for (const identity of record.roles) {
      if (identity.role !== 'coordinator') scopes[identity.role] = identity.tools;
      actors[identity.role] = {
        id: identity.id,
        configurationDigest: identity.configurationDigest,
        act(view) {
          const turn = record.trace[cursor++];
          if (!turn || turn.role !== identity.role || turn.day !== view.day || 'failure' in turn)
            throw Error('recorded actor failure');
          return structuredClone(turn.action);
        },
      };
    }
    const recreated = await runOperationsTeam({
      seed: record.business.cell.seed,
      config: record.business.config,
      attempt: record.business.cell.attempt,
      gates: record.business.cell.gates,
      maxActions: record.business.cell.maxActions,
      entrantKind: record.business.cell.entrantKind,
      team: {
        id: record.teamId,
        actors,
        scopes,
        maxTeamTurns: record.maxTeamTurns,
        maxTurnsPerDay: record.maxTurnsPerDay,
      },
    });
    if (
      cursor !== record.trace.length ||
      canonicalise(recreated.trace) !== canonicalise(record.trace) ||
      canonicalise(recreated.work) !== canonicalise(record.work) ||
      canonicalise(recreated.metrics) !== canonicalise(record.metrics) ||
      canonicalise(recreated.business.trace) !== canonicalise(record.business.trace) ||
      canonicalise(recreated.business.events) !== canonicalise(record.business.events) ||
      canonicalise(recreated.business.finalWorld) !== canonicalise(record.business.finalWorld) ||
      canonicalise(recreated.business.cell) !== canonicalise(record.business.cell)
    )
      throw Error('Operations team replay differs');
    return { verified: true, officialQualified: false };
  } catch (error) {
    return {
      verified: false,
      officialQualified: false,
      reason: error instanceof Error ? error.message : 'invalid team evidence',
    };
  }
}
