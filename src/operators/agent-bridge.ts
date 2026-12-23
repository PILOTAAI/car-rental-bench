import type { ProtectedView } from '../protected/cases.js';
import { type OperatorView, type ToolCall, validateOperatorAction } from '../sim/engine.js';
import type { TaskView } from '../tasks/development.js';
import { type ToolResult, mcpToolDescriptors } from '../tools/index.js';

export type AgentView = OperatorView | TaskView | ProtectedView;
export interface AgentDriverContext {
  readonly initialView: AgentView;
  readonly tools: ReturnType<typeof mcpToolDescriptors>;
  readonly signal: AbortSignal;
  callTool(call: ToolCall): Promise<ToolResult>;
  endDay(): Promise<AgentView>;
}
export interface AgentDriverOptions {
  readonly id: string;
  readonly configurationDigest: string;
  run(context: AgentDriverContext): Promise<void>;
}
interface PendingCall {
  readonly action: ToolCall | null;
  resolve(view: AgentView): void;
  reject(error: Error): void;
}
interface PendingTurn {
  resolve(action: ToolCall | null): void;
  reject(error: Error): void;
}
function asResult(view: AgentView, tool: string): ToolResult {
  if ('horizonDays' in view) {
    const receipt = view.lastOutcome;
    if (!receipt || receipt.tool !== tool || receipt.day > view.day)
      throw Error('missing authoritative prior tool receipt');
    return structuredClone(receipt.result);
  }
  const result = view.lastResult;
  if (
    !result ||
    typeof result !== 'object' ||
    Array.isArray(result) ||
    !('ok' in result) ||
    typeof result.ok !== 'boolean'
  )
    throw Error('missing authoritative task tool receipt');
  return structuredClone(result) as ToolResult;
}
/** Convert an actual asynchronous agent tool executor into the evaluator's single-action turn interface. */
export function createAgentBridge(options: AgentDriverOptions) {
  if (!options.id || options.id.length > 128 || !/^[a-f0-9]{64}$/.test(options.configurationDigest))
    throw Error('invalid harness bridge identity');
  const abort = new AbortController();
  const queue: PendingCall[] = [];
  let inFlight: PendingCall | null = null;
  let waiting: PendingTurn | null = null;
  let started = false;
  let done = false;
  let failure: Error | null = null;
  function fail(error: Error) {
    if (failure) return;
    failure = error;
    abort.abort();
    inFlight?.reject(error);
    inFlight = null;
    for (const item of queue.splice(0)) item.reject(error);
    waiting?.reject(error);
    waiting = null;
  }
  function flush() {
    if (!waiting || inFlight || failure) return;
    const next = queue.shift();
    if (next) {
      const turn = waiting;
      waiting = null;
      inFlight = next;
      turn.resolve(structuredClone(next.action));
    } else if (done) {
      const turn = waiting;
      waiting = null;
      turn.resolve(null);
    }
  }
  function exchange(action: ToolCall | null): Promise<AgentView> {
    if (failure || done || abort.signal.aborted)
      return Promise.reject(failure ?? Error('agent bridge unavailable'));
    if (queue.length >= 32) return Promise.reject(Error('agent tool queue limit reached'));
    return new Promise((resolve, reject) => {
      queue.push({ action: structuredClone(validateOperatorAction(action)), resolve, reject });
      flush();
    });
  }
  async function act(view: AgentView): Promise<ToolCall | null> {
    if (failure) throw failure;
    if (waiting) throw Error('concurrent evaluator turn');
    if (done) return null;
    const observed = structuredClone(view);
    const result = new Promise<ToolCall | null>((resolve, reject) => {
      waiting = { resolve, reject };
    });
    if (!started) {
      started = true;
      Promise.resolve()
        .then(() =>
          options.run({
            initialView: observed,
            tools: 'tools' in observed ? observed.tools : mcpToolDescriptors(),
            signal: abort.signal,
            async callTool(call) {
              if (!call || call.tool === 'day.advance')
                throw Error('use endDay for day boundaries');
              return asResult(await exchange(call), call.tool);
            },
            async endDay() {
              if (!('horizonDays' in observed))
                throw Error('day advance only applies to operations');
              return exchange(null);
            },
          }),
        )
        .then(
          () => {
            if (inFlight || queue.length) {
              fail(Error('agent completed with pending tool calls'));
              return;
            }
            done = true;
            flush();
          },
          () => fail(Error('agent harness execution failed')),
        );
    } else if (inFlight) {
      const prior = inFlight;
      inFlight = null;
      prior.resolve(observed);
      flush();
    } else fail(Error('unexpected evaluator turn'));
    return result;
  }
  return {
    id: options.id,
    configurationDigest: options.configurationDigest,
    act,
    close() {
      if (!done) fail(Error('agent bridge closed'));
      else abort.abort();
    },
  };
}
