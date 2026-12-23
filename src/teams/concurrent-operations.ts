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
import { canonicalise, eventsOfKind, toolCommandDigest } from '../sim/events.js';
import { type GateMode, mcpToolDescriptors, toolByName } from '../tools/index.js';
const PROTOCOL = 'crb-development-concurrent-operations-0.1';
const hash = (value: unknown) => createHash('sha256').update(canonicalise(value)).digest('hex');
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const validLimit = (value: number, max: number) =>
  Number.isSafeInteger(value) && value >= 1 && value <= max;
export interface ConcurrentRoleView extends OperatorView {
  readonly role: string;
  readonly round: number;
  readonly remainingTeamTurns: number;
  readonly tools: ReturnType<typeof mcpToolDescriptors>;
  readonly priorRound: readonly { role: string; status: string }[];
}
interface Actor {
  readonly id: string;
  readonly configurationDigest?: string;
  act(view: ConcurrentRoleView): ToolCall | null | Promise<ToolCall | null>;
  restore?(history: readonly CheckpointHistoryTurn[]): Promise<void> | void;
}
export interface ConcurrentOperationsTeam {
  readonly id: string;
  readonly maxTeamTurns: number;
  readonly maxRoundsPerDay: number;
  readonly roundTimeoutMs: number;
  readonly scopes: Readonly<Record<string, readonly string[]>>;
  readonly actors: Readonly<Record<string, Actor>>;
}
interface Input {
  readonly seed: number;
  readonly config: BenchConfig;
  readonly attempt: number;
  readonly team: ConcurrentOperationsTeam;
  readonly gates?: GateMode;
  readonly maxActions?: number;
  readonly entrantKind?: 'scripted' | 'external';
}
type Status =
  | 'queued'
  | 'forwarded'
  | 'succeeded'
  | 'failed'
  | 'blocked'
  | 'abandoned'
  | 'idle'
  | 'rejected'
  | 'actor_error';
interface Proposal {
  role: string;
  viewDigest: string;
  action: ToolCall | null;
  status: Status;
  attemptId: string | null;
  observedOutcome: 'succeeded' | 'unsuccessful' | null;
}
interface Round {
  day: number;
  round: number;
  proposals: Proposal[];
}
function identities(team: ConcurrentOperationsTeam) {
  const roles = Object.keys(team.scopes).sort();
  if (
    !validId(team.id) ||
    roles.length < 2 ||
    roles.length > 16 ||
    Object.keys(team.actors).length !== roles.length ||
    !validLimit(team.maxTeamTurns, 100000) ||
    !validLimit(team.maxRoundsPerDay, 1000) ||
    !validLimit(team.roundTimeoutMs, 900000)
  )
    throw Error('invalid concurrent team configuration');
  const result = roles.map((role) => {
    const actor = Object.hasOwn(team.actors, role) ? team.actors[role] : undefined;
    const tools = team.scopes[role];
    if (
      !validId(role) ||
      !actor ||
      !validId(actor.id) ||
      !Array.isArray(tools) ||
      !tools.length ||
      new Set(tools).size !== tools.length ||
      tools.some((t) => t === 'day.advance' || !toolByName(t))
    )
      throw Error('invalid concurrent role scope');
    const configurationDigest =
      actor.configurationDigest ?? hash({ protocol: PROTOCOL, role, id: actor.id });
    if (!/^[a-f0-9]{64}$/.test(configurationDigest))
      throw Error('invalid concurrent actor identity');
    return { role, id: actor.id, configurationDigest, tools: [...tools] };
  });
  if (new Set(result.map((r) => r.id)).size !== result.length)
    throw Error('duplicate concurrent actor identity');
  return result;
}
async function withDeadline<T>(
  operation: () => T | Promise<T>,
  timeoutMs: number,
  reason: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(reason)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
async function propose(
  actor: Actor,
  view: ConcurrentRoleView,
  timeoutMs: number,
): Promise<Proposal> {
  const proposal: Proposal = {
    role: view.role,
    viewDigest: hash(view),
    action: null,
    status: 'actor_error',
    attemptId: null,
    observedOutcome: null,
  };
  try {
    const action = validateOperatorAction(
      await withDeadline(
        () => actor.act(structuredClone(view)),
        timeoutMs,
        'concurrent actor timeout',
      ),
    );
    proposal.action = structuredClone(action);
    proposal.status = !action
      ? 'idle'
      : view.tools.some((tool) => tool.name === action.tool)
        ? 'queued'
        : 'rejected';
  } catch {
    /* isolate failed or timed-out actor from later rounds */
  }
  return proposal;
}
interface CheckpointOptions {
  readonly journal: string;
  readonly resumeFrom?: string;
  readonly pauseAfterTurns?: number;
}

/** Actors propose concurrently from one round snapshot; authoritative business dispatch remains ordered and atomic. */
async function executeConcurrentOperations(input: Input, checkpoint?: CheckpointOptions) {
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
    throw Error('checkpoint requires a restorable actor with an explicit identity for every role');
  const entrantDigest = hash({
    protocol: PROTOCOL,
    teamId: team.id,
    roles,
    maxTeamTurns: team.maxTeamTurns,
    maxRoundsPerDay: team.maxRoundsPerDay,
    roundTimeoutMs: team.roundTimeoutMs,
  });
  const catalogue = mcpToolDescriptors();
  const rounds: Round[] = [];
  const disabled = new Set<string>();
  const receipts = new Map<string, NonNullable<OperatorView['lastOutcome']>>();
  const forwarded: Proposal[] = [];
  let queue: Proposal[] = [];
  let pending: Proposal | undefined;
  let day = -1;
  let dayRounds = 0;
  let turns = 0;
  function abandon() {
    for (const p of queue) p.status = 'abandoned';
    queue = [];
  }
  let checkpointRound: Round | null = null;
  let replaying = false;
  let historicalRound: Round | null = null;
  const roleHistories = new Map<string, CheckpointHistoryTurn[]>(roles.map((r) => [r.role, []]));
  const operator: RestorableOperationsEntrant = {
    id: team.id,
    configurationDigest: entrantDigest,
    checkpointContext: () => checkpointRound,
    async restore(history) {
      replaying = true;
      try {
        for (const turn of history) {
          if (!('context' in turn)) throw Error('missing concurrent checkpoint context');
          historicalRound = turn.context as Round | null;
          const action = await operator.act(turn.view);
          if (
            canonicalise(checkpointRound) !== canonicalise(historicalRound) ||
            canonicalise(action) !== canonicalise(turn.action)
          )
            throw Error('concurrent checkpoint decision mismatch');
        }
      } finally {
        replaying = false;
        historicalRound = null;
      }
      await Promise.all(
        roles
          .filter((r) => !disabled.has(r.role))
          .map(async (r) => {
            const actor = team.actors[r.role];
            if (!actor?.restore) throw Error('missing restorable role');
            await withDeadline(
              () => actor.restore?.(roleHistories.get(r.role) ?? []),
              team.roundTimeoutMs,
              'concurrent actor restoration timeout',
            );
          }),
      );
    },
    async act(view) {
      checkpointRound = null;
      if (pending) {
        const receipt = view.lastOutcome;
        if (!receipt || receipt.tool !== pending.action?.tool)
          throw Error('missing concurrent role receipt');
        receipts.set(pending.role, structuredClone(receipt));
        pending.observedOutcome = receipt.result.ok ? 'succeeded' : 'unsuccessful';
        pending = undefined;
      }
      if (view.day !== day) {
        abandon();
        day = view.day;
        dayRounds = 0;
      }
      if (!queue.length) {
        const active = roles.filter((r) => !disabled.has(r.role));
        if (
          !active.length ||
          dayRounds >= team.maxRoundsPerDay ||
          turns + active.length > team.maxTeamTurns
        )
          return null;
        const round = rounds.length + 1;
        const priorRound = (rounds.at(-1)?.proposals ?? []).map((p) => ({
          role: p.role,
          status: p.observedOutcome ?? p.status,
        }));
        if (
          replaying &&
          (!historicalRound ||
            historicalRound.day !== view.day ||
            historicalRound.round !== round ||
            historicalRound.proposals.length !== active.length)
        )
          throw Error('concurrent checkpoint round mismatch');
        const proposals = await Promise.all(
          active.map((identity, index) => {
            const actor = team.actors[identity.role];
            if (!actor) throw Error('missing concurrent role');
            const last = receipts.get(identity.role);
            const roleView: ConcurrentRoleView = {
              day: view.day,
              horizonDays: view.horizonDays,
              minutesLeftToday: view.minutesLeftToday,
              lastResult: last?.result.data ?? null,
              lastError: last?.result.error,
              ...(last ? { lastOutcome: last } : {}),
              role: identity.role,
              round,
              remainingTeamTurns: team.maxTeamTurns - turns,
              tools: catalogue.filter((tool) => identity.tools.includes(tool.name)),
              priorRound,
            };
            if (!replaying) return propose(actor, roleView, team.roundTimeoutMs);
            const p = historicalRound?.proposals[index];
            const action = validateOperatorAction(p?.action);
            const expected = !action
              ? 'idle'
              : identity.tools.includes(action.tool)
                ? 'queued'
                : 'rejected';
            if (
              !p ||
              p.role !== identity.role ||
              p.viewDigest !== hash(roleView) ||
              p.attemptId !== null ||
              p.observedOutcome !== null ||
              canonicalise(action) !== canonicalise(p.action) ||
              (p.status !== expected && !(p.status === 'actor_error' && action === null))
            )
              throw Error('concurrent checkpoint proposal mismatch');
            if (p.status !== 'actor_error')
              roleHistories
                .get(identity.role)
                ?.push({ view: structuredClone(roleView), action: structuredClone(action) });
            return structuredClone(p);
          }),
        );
        checkpointRound = structuredClone({ day: view.day, round, proposals });
        dayRounds++;
        turns += proposals.length;
        rounds.push({ day: view.day, round, proposals });
        for (const p of proposals) if (p.status === 'actor_error') disabled.add(p.role);
        queue = proposals.filter((p) => p.status === 'queued');
      }
      const next = queue.shift();
      if (!next || !next.action) return null;
      next.status = 'forwarded';
      forwarded.push(next);
      pending = next;
      return next.action;
    },
  };
  const bundleInput = {
    seed: input.seed,
    config: input.config,
    attempt: input.attempt,
    entrantDigest,
    entrantKind: input.entrantKind ?? 'external',
    gates: input.gates ?? 'none',
    maxActions: input.maxActions ?? 20000,
    operator,
  };
  const recovered = checkpoint
    ? await runCheckpointedOperations({ ...bundleInput, ...checkpoint })
    : undefined;
  if (recovered?.paused) return { checkpoint: recovered };
  const business = recovered?.run ?? (await makeBundle(bundleInput));
  abandon();
  const automated = new Set(
    eventsOfKind(business.events, 'automation.executed').map((e) => e.attemptId),
  );
  const attempts = eventsOfKind(business.events, 'tool.attempted').filter(
    (e) => !automated.has(e.id),
  );
  if (attempts.length !== forwarded.length) throw Error('concurrent dispatch count mismatch');
  for (const [index, proposal] of forwarded.entries()) {
    const attempt = attempts[index];
    if (
      !attempt ||
      !proposal.action ||
      attempt.tool !== proposal.action.tool ||
      attempt.commandDigest !== toolCommandDigest(proposal.action.tool, proposal.action.args)
    )
      throw Error('concurrent dispatch receipt mismatch');
    proposal.attemptId = attempt.id;
    proposal.status =
      attempt.outcome === 'succeeded'
        ? 'succeeded'
        : attempt.outcome === 'blocked'
          ? 'blocked'
          : 'failed';
  }
  const all = rounds.flatMap((round) => round.proposals);
  const count = (status: Status) => all.filter((p) => p.status === status).length;
  const record = {
    protocol: PROTOCOL,
    teamId: team.id,
    roles,
    maxTeamTurns: team.maxTeamTurns,
    maxRoundsPerDay: team.maxRoundsPerDay,
    roundTimeoutMs: team.roundTimeoutMs,
    rounds,
    business,
    metrics: {
      rounds: rounds.length,
      simultaneousRounds: rounds.filter((round) => round.proposals.length > 1).length,
      usedTeamTurns: turns,
      forwarded: forwarded.length,
      totalBusinessActions: business.report.actions,
      automatedActions: business.report.actions - forwarded.length,
      succeeded: count('succeeded'),
      failed: count('failed'),
      blocked: count('blocked'),
      abandoned: count('abandoned'),
      rejected: count('rejected'),
      actorFailures: count('actor_error'),
      idle: count('idle'),
    },
    officialQualified: false as const,
  };
  return {
    record: { ...record, digest: hash(record) },
    ...(recovered ? { checkpoint: recovered } : {}),
  };
}
export async function runConcurrentOperations(input: Input) {
  const result = await executeConcurrentOperations(input);
  if (!('record' in result)) throw Error('concurrent run unexpectedly paused');
  return result.record;
}
export type ConcurrentOperationsRun = Awaited<ReturnType<typeof runConcurrentOperations>>;
export interface CompletedConcurrentCheckpoint extends CompletedCheckpoint {
  readonly concurrent: ConcurrentOperationsRun;
}
export async function runCheckpointedConcurrentOperations(input: Input & CheckpointOptions) {
  const result = await executeConcurrentOperations(input, {
    journal: input.journal,
    ...(input.resumeFrom === undefined ? {} : { resumeFrom: input.resumeFrom }),
    ...(input.pauseAfterTurns === undefined ? {} : { pauseAfterTurns: input.pauseAfterTurns }),
  });
  if (!result.checkpoint) throw Error('missing concurrent checkpoint');
  if (result.checkpoint.paused) return result.checkpoint;
  if (!('record' in result)) throw Error('missing concurrent evaluation');
  const completed: CompletedConcurrentCheckpoint = {
    ...result.checkpoint,
    concurrent: result.record,
  };
  return completed;
}
export async function verifyCheckpointedConcurrentOperations(
  evidence: CompletedConcurrentCheckpoint,
  path: string,
) {
  try {
    if (
      evidence.run.digest !== evidence.concurrent.business.digest ||
      !(await verifyConcurrentOperations(evidence.concurrent)).verified
    )
      throw Error('invalid concurrent checkpoint run');
    const rounds = evidence.concurrent.rounds.map((round) => ({
      ...round,
      proposals: round.proposals.map((p) => ({
        ...p,
        status: ['succeeded', 'failed', 'blocked', 'abandoned'].includes(p.status)
          ? 'queued'
          : p.status,
        attemptId: null,
        observedOutcome: null,
      })),
    }));
    return await verifyCheckpointedOperations(evidence, path, rounds);
  } catch (error) {
    return {
      verified: false,
      officialQualified: false,
      reason: error instanceof Error ? error.message : 'invalid concurrent checkpoint',
    };
  }
}
export async function verifyConcurrentOperations(record: ConcurrentOperationsRun) {
  try {
    const { digest, ...payload } = record;
    if (
      record.protocol !== PROTOCOL ||
      record.officialQualified !== false ||
      digest !== hash(payload) ||
      !(await replayBundle(record.business)).verified
    )
      throw Error('invalid concurrent evaluation evidence');
    let mismatch = false;
    const actors: Record<string, Actor> = Object.create(null);
    const scopes: Record<string, readonly string[]> = Object.create(null);
    for (const r of record.roles) {
      scopes[r.role] = r.tools;
      actors[r.role] = {
        id: r.id,
        configurationDigest: r.configurationDigest,
        act(view) {
          const p = record.rounds[view.round - 1]?.proposals.find((p) => p.role === r.role);
          if (!p || p.viewDigest !== hash(view)) {
            mismatch = true;
            throw Error('concurrent view replay mismatch');
          }
          if (p.status === 'actor_error') throw Error('recorded actor error');
          return structuredClone(p.action);
        },
      };
    }
    const replay = await runConcurrentOperations({
      seed: record.business.cell.seed,
      config: record.business.config,
      attempt: record.business.cell.attempt,
      maxActions: record.business.cell.maxActions,
      gates: record.business.cell.gates,
      entrantKind: record.business.cell.entrantKind,
      team: {
        id: record.teamId,
        maxTeamTurns: record.maxTeamTurns,
        maxRoundsPerDay: record.maxRoundsPerDay,
        roundTimeoutMs: record.roundTimeoutMs,
        scopes,
        actors,
      },
    });
    if (
      mismatch ||
      canonicalise(replay.roles) !== canonicalise(record.roles) ||
      canonicalise(replay.rounds) !== canonicalise(record.rounds) ||
      canonicalise(replay.metrics) !== canonicalise(record.metrics) ||
      canonicalise(replay.business.cell) !== canonicalise(record.business.cell) ||
      canonicalise(replay.business.events) !== canonicalise(record.business.events) ||
      canonicalise(replay.business.trace) !== canonicalise(record.business.trace) ||
      canonicalise(replay.business.finalWorld) !== canonicalise(record.business.finalWorld)
    )
      throw Error('concurrent evaluation replay mismatch');
    return { verified: true, officialQualified: false };
  } catch (error) {
    return {
      verified: false,
      officialQualified: false,
      reason: error instanceof Error ? error.message : 'invalid concurrent evaluation',
    };
  }
}
