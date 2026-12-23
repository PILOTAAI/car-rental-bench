import { createHash, randomUUID } from 'node:crypto';
import { type OperatorView, type ToolCall, validateOperatorAction } from '../sim/engine.js';
import { canonicalise } from '../sim/events.js';
import type { TaskView } from '../tasks/development.js';
import { mcpToolDescriptors } from '../tools/index.js';
import type { ProtectedEntrant, ProtectedView } from './cases.js';

export interface RemoteEntrantManifest {
  readonly id: string;
  readonly modelRevision: string;
  readonly endpoint: string;
  readonly timeoutMs: number;
}
interface TransportOptions {
  readonly authToken?: string;
  readonly allowLoopback?: boolean;
}
export const REMOTE_ENTRANT_PROTOCOL = 'crb-entrant-http-1';
const MAX_REPLY_BYTES = 64000;
const MAX_REQUEST_BYTES = 2_000_000;
async function boundedJson(response: Response): Promise<unknown> {
  if (
    !response.ok ||
    !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')
  )
    throw Error('remote entrant response unavailable');
  const reader = response.body?.getReader();
  if (!reader) throw Error('remote entrant response missing');
  let size = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let result = '';
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > MAX_REPLY_BYTES) {
        await reader.cancel();
        throw Error('remote entrant response exceeds limit');
      }
      result += decoder.decode(item.value, { stream: true });
    }
    result += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(result);
}
/** A contestant runs on its own endpoint. The evaluator never starts contestant code locally. */
export class RemoteEntrant implements ProtectedEntrant {
  readonly id: string;
  readonly configurationDigest: string;
  private readonly endpoint: URL;
  private readonly timeoutMs: number;
  private readonly token: string | undefined;
  private readonly sessionId = randomUUID();
  private turn = 0;
  private unusable = false;
  constructor(manifest: RemoteEntrantManifest, options: TransportOptions = {}) {
    if (
      !manifest ||
      typeof manifest.id !== 'string' ||
      !manifest.id ||
      manifest.id.length > 128 ||
      typeof manifest.modelRevision !== 'string' ||
      !manifest.modelRevision ||
      manifest.modelRevision.length > 256 ||
      !Number.isSafeInteger(manifest.timeoutMs) ||
      manifest.timeoutMs < 100 ||
      manifest.timeoutMs > 900000 ||
      typeof manifest.endpoint !== 'string' ||
      manifest.endpoint.length > 2048
    )
      throw Error('invalid remote entrant manifest');
    const url = new URL(manifest.endpoint);
    const loopback =
      options.allowLoopback === true &&
      url.protocol === 'http:' &&
      ['127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !loopback) throw Error('remote entrant requires HTTPS');
    if (url.username || url.password || url.search || url.hash)
      throw Error('remote entrant endpoint cannot contain credentials, query or fragment');
    this.id = manifest.id;
    this.configurationDigest = createHash('sha256').update(canonicalise(manifest)).digest('hex');
    this.endpoint = url;
    this.timeoutMs = manifest.timeoutMs;
    this.token = options.authToken;
    if (
      this.token !== undefined &&
      (typeof this.token !== 'string' ||
        !this.token ||
        this.token.length > 8192 ||
        /[\r\n]/.test(this.token))
    )
      throw Error('invalid remote entrant authorization');
  }
  async act(view: ProtectedView | OperatorView | TaskView): Promise<ToolCall | null> {
    if (this.unusable) throw Error('remote entrant session unavailable');
    const turn = ++this.turn;
    const body = JSON.stringify({
      protocol: REMOTE_ENTRANT_PROTOCOL,
      sessionId: this.sessionId,
      turn,
      view: 'tools' in view ? view : { ...view, tools: mcpToolDescriptors() },
    });
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES)
      throw Error('remote entrant request exceeds limit');
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        body,
      });
      const value = await boundedJson(response);
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw Error('invalid remote entrant response');
      const envelope = value as Record<string, unknown>;
      if (
        Object.keys(envelope).length !== 3 ||
        envelope.sessionId !== this.sessionId ||
        envelope.turn !== turn ||
        !Object.hasOwn(envelope, 'action')
      )
        throw Error('wrong session or turn');
      return validateOperatorAction(envelope.action);
    } catch (error) {
      this.unusable = true;
      throw error;
    }
  }
}
