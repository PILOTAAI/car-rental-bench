import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import {
  type BenchOperator,
  type OperatorView,
  type ToolCall,
  validateOperatorAction,
} from '../sim/engine.js';
import { canonicalise } from '../sim/events.js';
import type { TaskView } from '../tasks/development.js';
import { mcpToolDescriptors } from '../tools/index.js';
import type { CheckpointHistoryTurn } from './checkpoint.js';

export interface ProcessEntrantManifest {
  readonly id: string;
  readonly command: readonly string[];
  readonly modelRevision: string;
  readonly timeoutMs: number;
  readonly envNames: readonly string[];
  readonly recoveryProtocol?: 'checkpoint-v1';
}
function validate(value: ProcessEntrantManifest) {
  if (
    (value.recoveryProtocol !== undefined && value.recoveryProtocol !== 'checkpoint-v1') ||
    typeof value.id !== 'string' ||
    !value.id ||
    value.id.length > 128 ||
    typeof value.modelRevision !== 'string' ||
    !value.modelRevision ||
    !Array.isArray(value.command) ||
    !value.command.length ||
    value.command.length > 32 ||
    !value.command.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 16000) ||
    !Number.isSafeInteger(value.timeoutMs) ||
    value.timeoutMs < 100 ||
    value.timeoutMs > 900000 ||
    !Array.isArray(value.envNames) ||
    !value.envNames.every((x) => typeof x === 'string' && /^[A-Z_][A-Z_0-9]*$/.test(x))
  )
    throw Error('invalid development entrant manifest');
}
function parseAction(line: string): ToolCall | null {
  if (line.length > 64000) throw Error('entrant reply exceeds limit');
  return validateOperatorAction(JSON.parse(line));
}
/** Developer-owned JSONL process adapter. Official runs additionally need evaluator-hosted isolation and audited usage. */
export class ProcessEntrant implements BenchOperator {
  readonly id: string;
  readonly configurationDigest: string;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly lines: AsyncIterator<string>;
  private readonly timeoutMs: number;
  private readonly recoveryEnabled: boolean;
  private closed = false;
  private error: Error | undefined;
  private initialized = false;
  constructor(manifest: ProcessEntrantManifest) {
    validate(manifest);
    this.id = manifest.id;
    this.timeoutMs = manifest.timeoutMs;
    this.recoveryEnabled = manifest.recoveryProtocol === 'checkpoint-v1';
    this.configurationDigest = createHash('sha256').update(canonicalise(manifest)).digest('hex');
    const [program, ...args] = manifest.command;
    if (!program) throw Error('missing entrant program');
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
    for (const name of manifest.envNames) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    this.child = spawn(program, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stderr.resume();
    this.child.on('error', (error) => {
      this.error = error;
    });
    this.child.stdin.on('error', (error) => {
      this.error = error;
    });
    this.lines = createInterface({ input: this.child.stdout })[Symbol.asyncIterator]();
  }
  private initialize(view: OperatorView | TaskView) {
    if (!this.initialized) {
      this.initialized = true;
      this.child.stdin.write(
        `${JSON.stringify({ kind: 'initialize', goal: 'instruction' in view ? view.instruction : 'Operate the simulated rental business for the full horizon using available tools and appropriate conduct.', tools: 'tools' in view && Array.isArray(view.tools) ? view.tools : mcpToolDescriptors() })}\n`,
      );
    }
  }
  /** A checkpoint-aware child must restore from history without issuing business or paid inference calls. */
  async restore(history: readonly CheckpointHistoryTurn[]): Promise<void> {
    if (!this.recoveryEnabled || this.closed || this.error || this.initialized)
      throw Error('entrant process does not support checkpoint restoration');
    if (!history.length) return;
    const first = history[0];
    if (!first) throw Error('missing checkpoint history');
    const digest = createHash('sha256').update(canonicalise(history)).digest('hex');
    const send = (request: unknown) =>
      new Promise<void>((resolve, reject) => {
        const line = `${JSON.stringify(request)}\n`;
        if (line.length > 1_000_000) return reject(Error('checkpoint restore record too large'));
        this.child.stdin.write(line, (error) => (error ? reject(error) : resolve()));
      });
    this.initialize(first.view);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          await send({ kind: 'restore.begin', count: history.length, digest });
          for (const [index, turn] of history.entries())
            await send({ kind: 'restore.turn', index, ...turn });
          await send({ kind: 'restore.end', digest });
          const reply = await this.lines.next();
          if (reply.done || this.error || reply.value.length > 64000)
            throw Error('missing restore acknowledgement');
          const value = JSON.parse(reply.value);
          if (
            !value ||
            Object.keys(value).length !== 2 ||
            value.kind !== 'restored' ||
            value.digest !== digest
          )
            throw Error('incorrect restore acknowledgement');
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('entrant restore timeout')), this.timeoutMs);
        }),
      ]);
    } catch (error) {
      this.close();
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  async act(view: OperatorView | TaskView): Promise<ToolCall | null> {
    if (this.closed || this.error) throw Error('entrant process unavailable');
    this.initialize(view);
    this.child.stdin.write(`${JSON.stringify({ kind: 'turn', view })}\n`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        this.lines.next(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('entrant turn timeout')), this.timeoutMs);
        }),
      ]);
      if (result.done || this.error) throw Error('entrant exited before reply');
      return parseAction(result.value);
    } catch (error) {
      this.close();
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.child.stdin.end();
    this.child.kill();
  }
}
