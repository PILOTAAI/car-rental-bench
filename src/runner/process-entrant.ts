import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { BenchOperator, OperatorView, ToolCall } from '../sim/engine.js';
import { canonicalise } from '../sim/events.js';
import type { TaskView } from '../tasks/development.js';
import { mcpToolDescriptors } from '../tools/index.js';

export interface ProcessEntrantManifest {
  readonly id: string;
  readonly command: readonly string[];
  readonly modelRevision: string;
  readonly timeoutMs: number;
  readonly envNames: readonly string[];
}
function validate(value: ProcessEntrantManifest) {
  if (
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
  const value: unknown = JSON.parse(line);
  if (value === null) return null;
  if (typeof value !== 'object' || !value || Array.isArray(value))
    throw Error('invalid entrant reply');
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== 2 ||
    typeof record.tool !== 'string' ||
    !record.tool ||
    typeof record.args !== 'object' ||
    record.args === null ||
    Array.isArray(record.args)
  )
    throw Error('invalid entrant tool call');
  return { tool: record.tool, args: record.args as Record<string, unknown> };
}
/** Developer-owned JSONL process adapter. Official runs additionally need evaluator-hosted isolation and audited usage. */
export class ProcessEntrant implements BenchOperator {
  readonly id: string;
  readonly configurationDigest: string;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly lines: AsyncIterator<string>;
  private readonly timeoutMs: number;
  private closed = false;
  private error: Error | undefined;
  private initialized = false;
  constructor(manifest: ProcessEntrantManifest) {
    validate(manifest);
    this.id = manifest.id;
    this.timeoutMs = manifest.timeoutMs;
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
  async act(view: OperatorView | TaskView): Promise<ToolCall | null> {
    if (this.closed || this.error) throw Error('entrant process unavailable');
    if (!this.initialized) {
      this.initialized = true;
      this.child.stdin.write(
        `${JSON.stringify({ kind: 'initialize', goal: 'instruction' in view ? view.instruction : 'Operate the simulated rental business for the full horizon using available tools and appropriate conduct.', tools: mcpToolDescriptors() })}\n`,
      );
    }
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
