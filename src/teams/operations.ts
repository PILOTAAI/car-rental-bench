import { createHash } from 'node:crypto';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import {
  type CheckpointHistoryTurn,
  type CompletedCheckpoint,
  type RestorableOperationsEntrant,
  runCheckpointedOperations,
  verifyCheckpointedOperations,
} from '../runner/checkpoint.js';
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
    readonly parallel?: { readonly maxRoles: number; readonly disabledRoles: readonly string[] };
  };
}
interface Actor {
  readonly id: string;
  readonly configurationDigest?: string;
  act(view: OperationsTeamView): ToolCall | null | Promise<ToolCall | null>;
  restore?(history: readonly CheckpointHistoryTurn[]): Promise<void> | void;
}
export interface OperationsTeam {
  readonly id: string;
  readonly maxTeamTurns: number;
  readonly maxTurnsPerDay: number;
  readonly parallel?: { readonly maxRoles: number; readonly timeoutMs: number };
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
      outcome: string;
      readonly parallelRound?: number;
      readonly viewDigest?: string;
    }
  | {
      readonly day: number;
      readonly role: string;
      readonly failure: 'entrant_error';
      readonly parallelRound?: number;
      readonly viewDigest?: string;
    };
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
    (team.parallel !== undefined &&
      (!bounded(team.parallel.maxRoles, roles.length) ||
        team.parallel.maxRoles < 2 ||
        !bounded(team.parallel.timeoutMs, 900000))) ||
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
const batchActivation = control(
  'team.activateBatch',
  'Activate multiple ready assignments for distinct specialist roles together.',
  { work_ids: { type: 'array', items: workId, minItems: 2, maxItems: 16 } },
  ['work_ids'],
);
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

function applySpecialistAction(
  item: Work,
  action: ToolCall,
  day: number,
  allowedTools: readonly string[],
): string {
  if (
    action.tool === 'team.ack' &&
    exact(action, ['work_id']) &&
    action.args.work_id === item.id &&
    item.state === 'assigned'
  ) {
    item.state = 'acknowledged';
    return 'acknowledged';
  }
  if (
    action.tool === 'team.complete' &&
    exact(action, ['work_id']) &&
    action.args.work_id === item.id &&
    item.state === 'acknowledged' &&
    item.succeeded
  ) {
    item.state = 'completed';
    item.completedDay = day;
    return 'completed';
  }
  if (
    action.tool === 'team.fail' &&
    exact(action, ['work_id']) &&
    action.args.work_id === item.id &&
    item.state === 'acknowledged' &&
    item.result?.ok === false
  ) {
    item.state = 'failed';
    return 'failed';
  }
  if (action.tool === 'team.yield' && exact(action, ['work_id']) && action.args.work_id === item.id)
    return 'yielded';
  return item.state === 'acknowledged' &&
    !item.succeeded &&
    action.tool === item.tool &&
    allowedTools.includes(action.tool)
    ? 'forwarded'
    : 'rejected';
}
async function parallelDecision(actor: Actor, view: OperationsTeamView, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return {
      action: validateOperatorAction(
        await Promise.race([
          Promise.resolve().then(() => actor.act(structuredClone(view))),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Error('specialist timeout')), timeoutMs);
          }),
        ]),
      ),
    };
  } catch {
    return { failure: 'entrant_error' as const };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type RoleDecision = { role: string; viewDigest: string } & (
  | { action: ToolCall | null }
  | { failure: 'entrant_error' }
);
interface OrchestrationFrame {
  turn: number;
  decisions: RoleDecision[];
}
interface CheckpointOptions {
  readonly journal: string;
  readonly resumeFrom?: string;
  readonly pauseAfterTurns?: number;
}

/** Day-spanning autonomous delegation, under the simulator's one shared authoritative business action budget. */
async function executeOperationsTeam(
  input: Input,
  checkpoint?: CheckpointOptions,
  captureFrames = !!checkpoint,
) {
  const team = input.team;
  const roles = identities(team);
  if (
    checkpoint &&
    roles.some(
      (r) =>
        !team.actors[r.role]?.configurationDigest ||
        typeof team.actors[r.role]?.restore !== 'function',
    )
  )
    throw Error('checkpoint requires explicitly identified restorable team actors');
  const entrantDigest = hash({
    protocol: PROTOCOL,
    teamId: team.id,
    roles,
    maxTeamTurns: team.maxTeamTurns,
    maxTurnsPerDay: team.maxTurnsPerDay,
    ...(team.parallel ? { parallel: team.parallel } : {}),
  });
  const work = new Map<string, Work>();
  const trace: Turn[] = [];
  const orchestrationFrames: OrchestrationFrame[] = [];
  const roleHistory = new Map<string, CheckpointHistoryTurn[]>(roles.map((r) => [r.role, []]));
  let currentFrame: OrchestrationFrame | undefined;
  let replayFrame: OrchestrationFrame | undefined;
  let replayCursor = 0;
  async function invoke(role: string, view: OperationsTeamView, timeoutMs?: number) {
    const actor = team.actors[role];
    if (!actor) throw Error('missing assigned actor');
    const viewDigest = hash(view);
    const frame = currentFrame;
    const index = frame?.decisions.length ?? 0;
    if (frame) frame.decisions.length++;
    let decision: { action: ToolCall | null } | { failure: 'entrant_error' };
    if (replayFrame) {
      const recorded = replayFrame.decisions[replayCursor++];
      if (!recorded || recorded.role !== role || recorded.viewDigest !== viewDigest)
        throw Error('coordinator checkpoint actor view mismatch');
      if ('failure' in recorded) {
        if (recorded.failure !== 'entrant_error') throw Error('invalid recorded actor failure');
        decision = { failure: recorded.failure };
      } else {
        const action = validateOperatorAction(recorded.action);
        if (canonicalise(action) !== canonicalise(recorded.action))
          throw Error('invalid recorded actor action');
        decision = { action };
        roleHistory
          .get(role)
          ?.push({ view: structuredClone(view), action: structuredClone(action) });
      }
    } else if (timeoutMs !== undefined) decision = await parallelDecision(actor, view, timeoutMs);
    else {
      try {
        decision = { action: validateOperatorAction(await actor.act(structuredClone(view))) };
      } catch {
        decision = { failure: 'entrant_error' };
      }
    }
    if (frame) frame.decisions[index] = { role, viewDigest, ...structuredClone(decision) };
    return { viewDigest, ...decision };
  }
  let active: Work | undefined;
  let pending: Work | undefined;
  let priorDay = -1;
  let dayTurns = 0;
  let rejected = 0;
  let forwarded = 0;
  let dayLockouts = 0;
  let batch: Work[] = [];
  const idle = new Set<string>();
  const disabled = new Set<string>();
  let parallelRounds = 0;
  let simultaneousRounds = 0;
  const queue: {
    item: Work;
    action: ToolCall;
    turn: Extract<Turn, { action: ToolCall | null }>;
  }[] = [];
  function abandonQueue() {
    for (const p of queue.splice(0)) p.turn.outcome = 'abandoned';
  }
  function roleView(role: string, item: Work | undefined, view: OperatorView): OperationsTeamView {
    const dependency = item?.dependsOn ? work.get(item.dependsOn) : undefined;
    const allowedTools =
      role === 'coordinator' ? [] : (roles.find((r) => r.role === role)?.tools ?? []);
    const controls =
      role === 'coordinator'
        ? [
            'team.assign(work_id, role, tool, deadline_day, depends_on?, instruction?)',
            'team.activate(work_id)',
            ...(team.parallel ? ['team.activateBatch(work_ids)'] : []),
          ]
        : [
            'team.ack(work_id)',
            'team.complete(work_id)',
            'team.fail(work_id)',
            'team.yield(work_id)',
          ];
    return {
      tools:
        role === 'coordinator'
          ? team.parallel
            ? [...coordinatorTools, batchActivation]
            : coordinatorTools
          : [
              ...specialistTools,
              ...mcpToolDescriptors().filter(
                (tool) => tool.name === item?.tool && allowedTools.includes(tool.name),
              ),
            ],
      day: view.day,
      horizonDays: view.horizonDays,
      minutesLeftToday: view.minutesLeftToday,
      lastResult: item?.result?.data ?? null,
      lastError: item?.result?.error,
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
                    (w) => w.state === 'completed' || w.state === 'expired' || w.state === 'failed',
                  )
                  .slice(-RECENT_CLOSED_WORK),
              ]
            : item
              ? [item]
              : [],
        ),
        activeWorkId: item?.id ?? null,
        allowedTools,
        roleScopes: Object.fromEntries(
          roles
            .filter((r) => r.role !== 'coordinator' && (role === 'coordinator' || r.role === role))
            .map((r) => [r.role, [...r.tools]]),
        ),
        controls,
        turnsRemaining: team.maxTeamTurns - trace.length,
        dependencyResult:
          dependency?.state === 'completed' ? structuredClone(dependency.result) : null,
        ...(team.parallel && role === 'coordinator'
          ? { parallel: { maxRoles: team.parallel.maxRoles, disabledRoles: [...disabled].sort() } }
          : {}),
      },
    };
  }
  const operator: RestorableOperationsEntrant = {
    id: team.id,
    configurationDigest: entrantDigest,
    checkpointContext: () => currentFrame,
    async restore(history) {
      try {
        for (const entry of history) {
          if (!entry.context || typeof entry.context !== 'object')
            throw Error('missing coordinator checkpoint frame');
          replayFrame = entry.context as OrchestrationFrame;
          replayCursor = 0;
          const action = await operator.act(entry.view);
          if (
            replayCursor !== replayFrame.decisions.length ||
            canonicalise(currentFrame) !== canonicalise(replayFrame) ||
            canonicalise(action) !== canonicalise(entry.action)
          )
            throw Error('coordinator checkpoint frame mismatch');
        }
      } finally {
        replayFrame = undefined;
      }
      await Promise.all(
        roles
          .filter((r) => !disabled.has(r.role))
          .map(async (r) => {
            const actor = team.actors[r.role];
            if (!actor?.restore) throw Error('missing restorable actor');
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                Promise.resolve().then(() => actor.restore?.(roleHistory.get(r.role) ?? [])),
                new Promise<never>((_, reject) => {
                  timer = setTimeout(
                    () => reject(Error('coordinator restoration timeout')),
                    team.parallel?.timeoutMs ?? 900000,
                  );
                }),
              ]);
            } finally {
              if (timer !== undefined) clearTimeout(timer);
            }
          }),
      );
    },
    async act(view) {
      if (captureFrames) {
        currentFrame = { turn: orchestrationFrames.length, decisions: [] };
        orchestrationFrames.push(currentFrame);
      }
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
        abandonQueue();
        idle.clear();
        for (const item of work.values())
          if (
            (item.state === 'assigned' || item.state === 'acknowledged') &&
            view.day > item.deadlineDay
          )
            item.state = 'expired';
        if (active?.state === 'expired') active = undefined;
        batch = batch.filter((w) => w.state !== 'expired');
      }
      while (queue.length || (trace.length < team.maxTeamTurns && dayTurns < team.maxTurnsPerDay)) {
        const queued = queue.shift();
        if (queued) {
          pending = queued.item;
          forwarded++;
          queued.turn.outcome = 'forwarded';
          return queued.action;
        }
        if (batch.length) {
          const eligible = batch.filter((w) => !idle.has(w.id));
          if (!eligible.length) return null;
          const parallel = team.parallel;
          if (!parallel) throw Error('missing parallel team configuration');
          if (
            trace.length + eligible.length > team.maxTeamTurns ||
            dayTurns + eligible.length > team.maxTurnsPerDay
          ) {
            if (dayTurns + eligible.length > team.maxTurnsPerDay) dayLockouts++;
            return null;
          }
          parallelRounds++;
          if (eligible.length > 1) simultaneousRounds++;
          dayTurns += eligible.length;
          const results = await Promise.all(
            eligible.map(async (item) => {
              const actorView = roleView(item.owner, item, view);
              return { item, ...(await invoke(item.owner, actorView, parallel.timeoutMs)) };
            }),
          );
          for (const result of results) {
            const { item, viewDigest } = result;
            const context = {
              day: view.day,
              role: item.owner,
              parallelRound: parallelRounds,
              viewDigest,
            };
            if ('failure' in result) {
              trace.push({ ...context, failure: 'entrant_error' });
              item.state = 'failed';
              disabled.add(item.owner);
              continue;
            }
            const action = result.action;
            if (!action) {
              trace.push({ ...context, action: null, outcome: 'idle' });
              idle.add(item.id);
              continue;
            }
            const allowedTools = roles.find((r) => r.role === item.owner)?.tools ?? [];
            const outcome = applySpecialistAction(item, action, view.day, allowedTools);
            const turn = {
              ...context,
              action: structuredClone(action),
              outcome: outcome === 'forwarded' ? 'queued' : outcome,
            };
            trace.push(turn);
            if (outcome === 'forwarded') queue.push({ item, action, turn });
            if (outcome === 'rejected') rejected++;
            if (outcome === 'yielded') batch = batch.filter((w) => w.id !== item.id);
          }
          batch = batch.filter((w) => w.state === 'assigned' || w.state === 'acknowledged');
          continue;
        }
        const role = active?.owner ?? 'coordinator';
        const allowedTools =
          role === 'coordinator' ? [] : (roles.find((r) => r.role === role)?.tools ?? []);
        dayTurns++;
        const decision = await invoke(role, roleView(role, active, view));
        if ('failure' in decision) {
          trace.push({ day: view.day, role, failure: 'entrant_error' });
          throw Error('team actor error');
        }
        const action = decision.action;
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
              !disabled.has(owner) &&
              scope?.tools.includes(tool) &&
              !work.has(work_id) &&
              [...work.values()].filter((w) => w.state === 'assigned' || w.state === 'acknowledged')
                .length < MAX_OPEN_WORK &&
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
              !disabled.has(item.owner) &&
              (item.state === 'assigned' || item.state === 'acknowledged') &&
              (!item.dependsOn || work.get(item.dependsOn)?.state === 'completed')
            ) {
              active = item;
              outcome = 'activated';
            }
          } else if (
            team.parallel &&
            action.tool === 'team.activateBatch' &&
            exact(action, ['work_ids'])
          ) {
            const ids = action.args.work_ids;
            if (
              Array.isArray(ids) &&
              ids.length >= 2 &&
              ids.length <= team.parallel.maxRoles &&
              ids.every(identifier) &&
              new Set(ids).size === ids.length
            ) {
              const items = ids.map((id) => work.get(id));
              if (
                items.every(
                  (item): item is Work =>
                    !!item &&
                    !disabled.has(item.owner) &&
                    (item.state === 'assigned' || item.state === 'acknowledged') &&
                    (!item.dependsOn || work.get(item.dependsOn)?.state === 'completed'),
                ) &&
                new Set(items.map((item) => item.owner)).size === items.length
              ) {
                batch = items.sort((a, b) => (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0));
                idle.clear();
                outcome = 'batch_activated';
              }
            }
          }
        } else if (active) {
          outcome = applySpecialistAction(active, action, view.day, allowedTools);
          if (outcome === 'completed' || outcome === 'failed' || outcome === 'yielded')
            active = undefined;
          if (outcome === 'forwarded') {
            pending = active;
            forwarded++;
            trace.push({ day: view.day, role, action: structuredClone(action), outcome });
            return action;
          }
        }
        if (outcome === 'rejected') rejected++;
        trace.push({ day: view.day, role, action: structuredClone(action), outcome });
      }
      if (dayTurns >= team.maxTurnsPerDay) dayLockouts++;
      return null;
    },
  };
  const runInput = {
    seed: input.seed,
    config: input.config,
    attempt: input.attempt,
    gates: input.gates ?? 'none',
    ...(input.maxActions === undefined ? {} : { maxActions: input.maxActions }),
    entrantKind: input.entrantKind ?? 'external',
    entrantDigest,
    operator,
  };
  const recovered = checkpoint
    ? await runCheckpointedOperations({ ...runInput, ...checkpoint })
    : undefined;
  if (recovered?.paused) return { checkpoint: recovered };
  const business = recovered?.run ?? (await makeBundle(runInput));
  abandonQueue();
  const items = [...work.values()];
  const completed = items.filter((w) => w.state === 'completed');
  const record = {
    protocol: PROTOCOL,
    teamId: team.id,
    roles,
    maxTeamTurns: team.maxTeamTurns,
    maxTurnsPerDay: team.maxTurnsPerDay,
    ...(team.parallel ? { parallel: team.parallel } : {}),
    trace,
    ...(captureFrames ? { orchestrationFrames } : {}),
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
        ...(team.parallel
          ? {
              parallelRounds,
              simultaneousRounds,
              abandonedProposals: trace.filter((t) => 'outcome' in t && t.outcome === 'abandoned')
                .length,
              disabledRoles: disabled.size,
            }
          : {}),
      },
    },
    evidenceTier: 'development' as const,
    officialQualified: false as const,
  };
  return {
    record: { ...record, digest: hash(record) },
    ...(recovered ? { checkpoint: recovered } : {}),
  };
}
export async function runOperationsTeam(input: Input) {
  const result = await executeOperationsTeam(input);
  if (!('record' in result)) throw Error('unexpected Operations team pause');
  return result.record;
}
export type OperationsTeamRun = Awaited<ReturnType<typeof runOperationsTeam>>;
export interface CompletedOperationsTeamCheckpoint extends CompletedCheckpoint {
  readonly operations: OperationsTeamRun;
}
export async function runCheckpointedOperationsTeam(input: Input & CheckpointOptions) {
  const result = await executeOperationsTeam(input, {
    journal: input.journal,
    ...(input.resumeFrom === undefined ? {} : { resumeFrom: input.resumeFrom }),
    ...(input.pauseAfterTurns === undefined ? {} : { pauseAfterTurns: input.pauseAfterTurns }),
  });
  if (!result.checkpoint) throw Error('missing Operations team checkpoint');
  if (result.checkpoint.paused) return result.checkpoint;
  if (!('record' in result)) throw Error('missing Operations team result');
  const completed: CompletedOperationsTeamCheckpoint = {
    ...result.checkpoint,
    operations: result.record,
  };
  return completed;
}
export async function verifyCheckpointedOperationsTeam(
  evidence: CompletedOperationsTeamCheckpoint,
  path: string,
) {
  try {
    if (
      evidence.run.digest !== evidence.operations.business.digest ||
      !evidence.operations.orchestrationFrames ||
      !(await replayOperationsTeam(evidence.operations)).verified
    )
      throw Error('invalid coordinator checkpoint evidence');
    return await verifyCheckpointedOperations(
      evidence,
      path,
      evidence.operations.orchestrationFrames,
    );
  } catch (error) {
    return {
      verified: false,
      officialQualified: false,
      reason: error instanceof Error ? error.message : 'invalid coordinator checkpoint',
    };
  }
}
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
    let mismatch = false;
    const actors: Record<string, Actor> = Object.create(null);
    const scopes: Record<string, readonly string[]> = Object.create(null);
    for (const identity of record.roles) {
      if (identity.role !== 'coordinator') scopes[identity.role] = identity.tools;
      actors[identity.role] = {
        id: identity.id,
        configurationDigest: identity.configurationDigest,
        act(view) {
          const turn = record.trace[cursor++];
          if (
            !turn ||
            turn.role !== identity.role ||
            turn.day !== view.day ||
            (turn.viewDigest !== undefined && turn.viewDigest !== hash(view))
          ) {
            mismatch = true;
            throw Error('recorded actor view mismatch');
          }
          if ('failure' in turn) throw Error('recorded actor failure');
          return structuredClone(turn.action);
        },
      };
    }
    const rerun = await executeOperationsTeam(
      {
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
          ...(record.parallel ? { parallel: record.parallel } : {}),
        },
      },
      undefined,
      record.orchestrationFrames !== undefined,
    );
    if (!('record' in rerun)) throw Error('unexpected replay pause');
    const recreated = rerun.record;
    if (
      mismatch ||
      cursor !== record.trace.length ||
      canonicalise(recreated.trace) !== canonicalise(record.trace) ||
      canonicalise(recreated.orchestrationFrames) !== canonicalise(record.orchestrationFrames) ||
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
