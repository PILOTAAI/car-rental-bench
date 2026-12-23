import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createReferenceOperator } from '../operators/reference.js';
import { type BenchConfig, configHash, validateConfig } from '../sim/config.js';
import {
  type BenchOperator,
  type OperatorView,
  type ToolCall,
  validateOperatorAction,
} from '../sim/engine.js';
import { canonicalise } from '../sim/events.js';
import type { GateMode } from '../tools/index.js';
import { PROTOCOL, type RunBundle, makeBundle, replayBundle } from './bundle.js';

const hash = (value: unknown) => createHash('sha256').update(canonicalise(value)).digest('hex');
const isHash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export interface CheckpointHistoryTurn {
  readonly view: OperatorView;
  readonly action: ToolCall | null;
  readonly context?: unknown;
}
export interface RestorableOperationsEntrant extends BenchOperator {
  readonly configurationDigest: string;
  /** Optional deterministic orchestration evidence captured in the same durable decision record. */
  checkpointContext?(): unknown;
  /** Restore internal context from authoritative observations/actions without executing them again. */
  restore(history: readonly CheckpointHistoryTurn[]): Promise<void> | void;
}
interface Descriptor {
  readonly protocol: typeof PROTOCOL;
  readonly seed: number;
  readonly config: BenchConfig;
  readonly attempt: number;
  readonly gates: GateMode;
  readonly maxActions: number;
  readonly entrantId: string;
  readonly entrantDigest: string;
  readonly entrantKind: 'scripted' | 'external';
}
interface Parent {
  readonly path: string;
  readonly digest: string;
  readonly turns: number;
}
interface Header {
  readonly kind: 'header';
  readonly schemaVersion: 1;
  readonly run: Descriptor;
  readonly parent: Parent | null;
}
interface Started {
  readonly kind: 'started';
  readonly index: number;
  readonly viewDigest: string;
}
type Decision = {
  readonly kind: 'decision';
  readonly index: number;
  readonly elapsedMs: number;
  readonly context?: unknown;
} & ({ readonly action: ToolCall | null } | { readonly failure: 'entrant_error' });
interface Completed {
  readonly kind: 'complete';
  readonly bundleDigest: string;
}
type Payload = Header | Started | Decision | Completed;
interface Line {
  readonly previous: string | null;
  readonly payload: Payload;
  readonly digest: string;
}
interface RecordedTurn {
  readonly started: Started;
  readonly decision: Decision;
}
interface Journal {
  readonly header: Header;
  readonly turns: RecordedTurn[];
  readonly digest: string;
  readonly pending: boolean;
  readonly complete: Completed | null;
}
interface Input {
  readonly seed: number;
  readonly config: BenchConfig;
  readonly attempt: number;
  readonly operator: RestorableOperationsEntrant;
  readonly gates?: GateMode;
  readonly maxActions?: number;
  readonly entrantKind?: 'scripted' | 'external';
  readonly journal: string;
  readonly resumeFrom?: string;
  readonly pauseAfterTurns?: number;
}
export interface CompletedCheckpoint {
  readonly paused: false;
  readonly run: RunBundle;
  readonly journalDigest: string;
  readonly replayedTurns: number;
  readonly liveTurns: number;
  readonly observedEntrantMs: number;
  readonly officialQualified: false;
}
export interface PausedCheckpoint {
  readonly paused: true;
  readonly committedTurns: number;
  readonly journalDigest: string;
  readonly officialQualified: false;
}
function same(a: unknown, b: unknown) {
  return canonicalise(a) === canonicalise(b);
}
function validIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function readJournal(path: string): Journal {
  if (statSync(path).size > 256_000_000) throw Error('checkpoint journal exceeds supported size');
  const text = readFileSync(path, 'utf8');
  if (!text.endsWith('\n')) throw Error('partial checkpoint journal line');
  const lines = text.slice(0, -1).split('\n');
  let previous: string | null = null;
  let header: Header | undefined;
  let started: Started | undefined;
  let complete: Completed | null = null;
  const turns: RecordedTurn[] = [];
  for (const line of lines) {
    if (line.length > 1_000_000) throw Error('checkpoint journal line exceeds limit');
    const row = JSON.parse(line) as Line;
    if (
      !row ||
      !row.payload ||
      row.previous !== previous ||
      !isHash(row.digest) ||
      hash([previous, row.payload]) !== row.digest ||
      complete
    )
      throw Error('invalid checkpoint journal chain');
    previous = row.digest;
    const p = row.payload;
    if (p.kind === 'header') {
      if (
        header ||
        turns.length ||
        started ||
        p.schemaVersion !== 1 ||
        !p.run ||
        p.run.protocol !== PROTOCOL
      )
        throw Error('invalid checkpoint header');
      header = p;
    } else if (!header) throw Error('missing checkpoint header');
    else if (p.kind === 'started') {
      if (
        started ||
        p.index !== turns.length ||
        !isHash(p.viewDigest) ||
        'failure' in (turns.at(-1)?.decision ?? {})
      )
        throw Error('invalid checkpoint start');
      started = p;
    } else if (p.kind === 'decision') {
      if (
        !started ||
        p.index !== turns.length ||
        !validIndex(p.elapsedMs) ||
        ('failure' in p
          ? p.failure !== 'entrant_error' || 'action' in p
          : !same(validateOperatorAction(p.action), p.action))
      )
        throw Error('invalid checkpoint decision');
      turns.push({ started, decision: p });
      started = undefined;
    } else if (p.kind === 'complete') {
      if (started || !isHash(p.bundleDigest)) throw Error('invalid checkpoint completion');
      complete = p;
    } else throw Error('unknown checkpoint record');
  }
  if (!header || !previous) throw Error('empty checkpoint journal');
  if (header.parent) {
    if (
      typeof header.parent.path !== 'string' ||
      resolve(header.parent.path) !== header.parent.path ||
      dirname(header.parent.path) !== dirname(resolve(path)) ||
      !isHash(header.parent.digest)
    )
      throw Error('invalid checkpoint parent binding');
    const claim = JSON.parse(readFileSync(`${header.parent.path}.resume-claim`, 'utf8'));
    if (
      claim.child !== resolve(path) ||
      claim.digest !== header.parent.digest ||
      !validIndex(header.parent.turns) ||
      header.parent.turns > turns.length
    )
      throw Error('unclaimed checkpoint continuation');
  }
  return { header, turns, digest: previous, pending: !!started, complete };
}
function assertInactive(path: string) {
  const lock = `${path}.active`;
  if (!existsSync(lock)) return;
  const owner = JSON.parse(readFileSync(lock, 'utf8'));
  if (owner.host !== hostname() || !validIndex(owner.pid) || owner.pid < 1)
    throw Error('checkpoint owner cannot be verified inactive');
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    throw Error('checkpoint owner cannot be verified inactive');
  }
  throw Error('checkpoint is active');
}
function writeExclusive(path: string, value: unknown) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(value)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function descriptor(input: Input): Descriptor {
  validateConfig(input.config);
  if (!isHash(input.operator.configurationDigest) || typeof input.operator.restore !== 'function')
    throw Error('invalid restorable entrant identity');
  return {
    protocol: PROTOCOL,
    seed: input.seed,
    config: structuredClone(input.config),
    attempt: input.attempt,
    gates: input.gates ?? 'none',
    maxActions: input.maxActions ?? 20000,
    entrantId: input.operator.id,
    entrantDigest: input.operator.configurationDigest,
    entrantKind: input.entrantKind ?? 'external',
  };
}
/** An incomplete started turn is ambiguous and requires reconciliation before any new entrant execution. */
export async function runCheckpointedOperations(
  input: Input,
): Promise<CompletedCheckpoint | PausedCheckpoint> {
  const run = descriptor(input);
  if (
    input.pauseAfterTurns !== undefined &&
    (!validIndex(input.pauseAfterTurns) || input.pauseAfterTurns < 1)
  )
    throw Error('invalid checkpoint pause');
  const path = resolve(input.journal);
  const source = input.resumeFrom === undefined ? undefined : resolve(input.resumeFrom);
  let prior: Journal | undefined;
  if (source) {
    if (dirname(path) !== dirname(source))
      throw Error('checkpoint continuation must share the private journal directory');
    assertInactive(source);
    if (existsSync(`${source}.resume-claim`)) throw Error('checkpoint already claimed');
    prior = readJournal(source);
    if (prior.pending) throw Error('checkpoint has an unresolved pending turn');
    if (prior.complete || !same(prior.header.run, run))
      throw Error('checkpoint completed or run identity mismatched');
  }
  if (existsSync(path)) throw Error('checkpoint output already exists');
  const lock = `${path}.active`;
  writeExclusive(lock, { host: hostname(), pid: process.pid });
  let fd: number | undefined;
  let previous: string | null = null;
  let fatal: Error | undefined;
  let paused = false;
  const history: CheckpointHistoryTurn[] = [];
  const priorTurns = prior?.turns ?? [];
  const recorded: RecordedTurn[] = [...priorTurns];
  let cursor = 0;
  let restored = !prior;
  try {
    fd = openSync(path, 'wx', 0o600);
    function append(payload: Payload) {
      if (fd === undefined) throw Error('checkpoint closed');
      const digest = hash([previous, payload]);
      const row = JSON.stringify({ previous, payload, digest });
      if (row.length > 1_000_000) throw Error('checkpoint record too large');
      writeFileSync(fd, `${row}\n`);
      fsyncSync(fd);
      previous = digest;
    }
    append({
      kind: 'header',
      schemaVersion: 1,
      run,
      parent:
        prior && source ? { path: source, digest: prior.digest, turns: priorTurns.length } : null,
    });
    for (const turn of priorTurns) {
      append(turn.started);
      append(turn.decision);
    }
    if (source && prior)
      writeExclusive(`${source}.resume-claim`, { child: path, digest: prior.digest });
    function capturedContext(): { context?: unknown } {
      const context = input.operator.checkpointContext?.();
      if (
        input.operator.checkpointContext &&
        (context === undefined ||
          canonicalise(JSON.parse(JSON.stringify(context))) !== canonicalise(context))
      )
        throw Error('invalid checkpoint context');
      return context === undefined ? {} : { context: structuredClone(context) };
    }
    const operator: BenchOperator = {
      id: input.operator.id,
      async act(view) {
        const viewDigest = hash(view);
        const replayed = priorTurns[cursor];
        if (replayed) {
          if (replayed.started.viewDigest !== viewDigest) {
            fatal = Error('checkpoint view replay mismatch');
            throw fatal;
          }
          cursor++;
          if ('failure' in replayed.decision) throw Error('recorded entrant error');
          history.push({
            view: structuredClone(view),
            action: structuredClone(replayed.decision.action),
            ...('context' in replayed.decision
              ? { context: structuredClone(replayed.decision.context) }
              : {}),
          });
          return structuredClone(replayed.decision.action);
        }
        if (!restored) {
          try {
            await input.operator.restore(history);
            restored = true;
          } catch (error) {
            fatal = error instanceof Error ? error : Error('checkpoint restoration failed');
            throw fatal;
          }
        }
        const started: Started = { kind: 'started', index: recorded.length, viewDigest };
        try {
          append(started);
        } catch (error) {
          fatal = error instanceof Error ? error : Error('checkpoint write failed');
          throw fatal;
        }
        const began = performance.now();
        let action: ToolCall | null;
        try {
          action = validateOperatorAction(await input.operator.act(view));
        } catch (error) {
          try {
            const decision: Decision = {
              kind: 'decision',
              index: started.index,
              elapsedMs: Math.ceil(performance.now() - began),
              failure: 'entrant_error',
              ...capturedContext(),
            };
            append(decision);
            recorded.push({ started, decision });
          } catch (writeError) {
            fatal = writeError instanceof Error ? writeError : Error('checkpoint write failed');
            throw fatal;
          }
          throw error;
        }
        try {
          const decision: Decision = {
            kind: 'decision',
            index: started.index,
            elapsedMs: Math.ceil(performance.now() - began),
            action: structuredClone(action),
            ...capturedContext(),
          };
          append(decision);
          recorded.push({ started, decision });
        } catch (error) {
          fatal = error instanceof Error ? error : Error('checkpoint write failed');
          throw fatal;
        }
        if (
          input.pauseAfterTurns !== undefined &&
          recorded.length - priorTurns.length >= input.pauseAfterTurns
        ) {
          paused = true;
          throw Error('controlled checkpoint pause');
        }
        return action;
      },
    };
    const bundle = await makeBundle({
      seed: run.seed,
      config: run.config,
      attempt: run.attempt,
      gates: run.gates,
      maxActions: run.maxActions,
      entrantKind: run.entrantKind,
      entrantDigest: run.entrantDigest,
      operator,
    });
    if (fatal) throw fatal;
    if (cursor !== priorTurns.length) throw Error('checkpoint prefix not consumed');
    if (!restored && !('failure' in (priorTurns.at(-1)?.decision ?? {}))) {
      await input.operator.restore(history);
      restored = true;
    }
    if (previous === null) throw Error('empty checkpoint');
    if (paused)
      return {
        paused: true,
        committedTurns: recorded.length,
        journalDigest: previous,
        officialQualified: false,
      };
    append({ kind: 'complete', bundleDigest: bundle.digest });
    return {
      paused: false,
      run: bundle,
      journalDigest: previous,
      replayedTurns: priorTurns.length,
      liveTurns: recorded.length - priorTurns.length,
      observedEntrantMs: recorded.reduce((sum, t) => sum + t.decision.elapsedMs, 0),
      officialQualified: false,
    };
  } finally {
    if (fd !== undefined) closeSync(fd);
    unlinkSync(lock);
  }
}
export async function verifyCheckpointedOperations(
  evidence: CompletedCheckpoint,
  path: string,
  expectedContexts?: readonly unknown[],
) {
  try {
    assertInactive(resolve(path));
    const journal = readJournal(resolve(path));
    const run = evidence.run;
    const d = journal.header.run;
    if (
      expectedContexts &&
      (journal.turns.some((t) => !('context' in t.decision)) ||
        !same(
          journal.turns.flatMap((t) =>
            'context' in t.decision && t.decision.context !== null ? [t.decision.context] : [],
          ),
          expectedContexts,
        ))
    )
      throw Error('checkpoint orchestration evidence mismatch');
    if (
      evidence.paused !== false ||
      evidence.officialQualified !== false ||
      journal.pending ||
      journal.complete?.bundleDigest !== run.digest ||
      journal.digest !== evidence.journalDigest ||
      evidence.replayedTurns !== (journal.header.parent?.turns ?? 0) ||
      evidence.liveTurns !== journal.turns.length - evidence.replayedTurns ||
      evidence.observedEntrantMs !== journal.turns.reduce((n, t) => n + t.decision.elapsedMs, 0) ||
      !same(d.config, run.config) ||
      configHash(d.config) !== run.cell.configHash ||
      d.seed !== run.cell.seed ||
      d.attempt !== run.cell.attempt ||
      d.gates !== run.cell.gates ||
      d.maxActions !== run.cell.maxActions ||
      d.entrantId !== run.cell.entrantId ||
      d.entrantDigest !== run.cell.entrantDigest ||
      d.entrantKind !== run.cell.entrantKind ||
      !(await replayBundle(run)).verified
    )
      throw Error('invalid checkpoint run binding');
    let cursor = 0;
    let mismatch = false;
    const replay = await makeBundle({
      seed: d.seed,
      config: d.config,
      attempt: d.attempt,
      gates: d.gates,
      maxActions: d.maxActions,
      entrantKind: d.entrantKind,
      entrantDigest: d.entrantDigest,
      operator: {
        id: d.entrantId,
        act(view) {
          const turn = journal.turns[cursor++];
          if (!turn || turn.started.viewDigest !== hash(view)) {
            mismatch = true;
            throw Error('checkpoint view mismatch');
          }
          if ('failure' in turn.decision) throw Error('recorded entrant error');
          return structuredClone(turn.decision.action);
        },
      },
    });
    if (
      mismatch ||
      cursor !== journal.turns.length ||
      !same(replay.trace, run.trace) ||
      !same(replay.events, run.events) ||
      !same(replay.finalWorld, run.finalWorld)
    )
      throw Error('checkpoint replay mismatch');
    return { verified: true, officialQualified: false };
  } catch (error) {
    return {
      verified: false,
      officialQualified: false,
      reason: error instanceof Error ? error.message : 'invalid checkpoint evidence',
    };
  }
}
export function createCheckpointReference(): RestorableOperationsEntrant {
  const ref = createReferenceOperator();
  return {
    id: ref.id,
    configurationDigest: hash({
      id: ref.id,
      checkpoint: 'reference-restore-v1',
      protocol: PROTOCOL,
    }),
    act: (view) => ref.act(view),
    async restore(history) {
      for (const turn of history) {
        if (!same(await ref.act(turn.view), turn.action))
          throw Error('reference restoration differs from recorded action');
      }
    },
  };
}
