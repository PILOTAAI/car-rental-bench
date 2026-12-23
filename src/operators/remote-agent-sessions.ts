import { REMOTE_ENTRANT_PROTOCOL } from '../protected/remote-entrant.js';
import { type AgentDriverOptions, type AgentView, createAgentBridge } from './agent-bridge.js';

interface Session {
  readonly bridge: ReturnType<typeof createAgentBridge>;
  turn: number;
  inFlight: boolean;
  expiry?: ReturnType<typeof setTimeout>;
}
interface RemoteSessionOptions {
  readonly maxSessions: number;
  readonly idleTimeoutMs: number;
  readonly turnTimeoutMs: number;
  readonly createDriver: (sessionId: string) => AgentDriverOptions;
}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
function validateView(value: unknown): AgentView {
  if (
    !object(value) ||
    !Number.isSafeInteger(value.day) ||
    Number(value.day) < 0 ||
    !Object.hasOwn(value, 'lastResult')
  )
    throw Error('invalid entrant view');
  const keys =
    'horizonDays' in value
      ? [
          'day',
          'horizonDays',
          'minutesLeftToday',
          'lastResult',
          'lastError',
          'lastOutcome',
          'tools',
        ]
      : ['instruction', 'day', 'actionsRemaining', 'minutesRemaining', 'lastResult', 'tools'];
  if (Object.keys(value).some((k) => !keys.includes(k)))
    throw Error('unexpected entrant view field');
  if ('horizonDays' in value) {
    if (
      !Number.isSafeInteger(value.horizonDays) ||
      Number(value.horizonDays) < 1 ||
      Number(value.day) >= Number(value.horizonDays) ||
      !Number.isSafeInteger(value.minutesLeftToday) ||
      Number(value.minutesLeftToday) < 0
    )
      throw Error('invalid operations view');
  } else if (
    typeof value.instruction !== 'string' ||
    !Number.isSafeInteger(value.actionsRemaining) ||
    Number(value.actionsRemaining) < 0
  )
    throw Error('invalid task view');
  if ('tools' in value && !Array.isArray(value.tools)) throw Error('invalid tool catalogue');
  return value as unknown as AgentView;
}
/** Entrant-side session manager. Deploy behind the entrant's authenticated HTTPS boundary. */
export class RemoteAgentSessions {
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly options: RemoteSessionOptions) {
    if (
      !Number.isSafeInteger(options.maxSessions) ||
      options.maxSessions < 1 ||
      options.maxSessions > 1000 ||
      !Number.isSafeInteger(options.idleTimeoutMs) ||
      options.idleTimeoutMs < 1000 ||
      options.idleTimeoutMs > 3600000 ||
      !Number.isSafeInteger(options.turnTimeoutMs) ||
      options.turnTimeoutMs < 100 ||
      options.turnTimeoutMs > 900000
    )
      throw Error('invalid remote session limits');
  }
  close(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    clearTimeout(session.expiry);
    session.bridge.close();
    this.sessions.delete(sessionId);
  }
  closeAll() {
    for (const sessionId of this.sessions.keys()) this.close(sessionId);
  }
  async handle(input: unknown) {
    if (
      !object(input) ||
      Object.keys(input).length !== 4 ||
      input.protocol !== REMOTE_ENTRANT_PROTOCOL ||
      typeof input.sessionId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.sessionId) ||
      typeof input.turn !== 'number' ||
      !Number.isSafeInteger(input.turn) ||
      input.turn < 1
    )
      throw Error('invalid entrant turn envelope');
    const { sessionId, turn } = input;
    const view = validateView(input.view);
    let session = this.sessions.get(sessionId);
    if (!session) {
      if (turn !== 1 || this.sessions.size >= this.options.maxSessions)
        throw Error('unknown session or session capacity reached');
      session = {
        bridge: createAgentBridge(this.options.createDriver(sessionId)),
        turn: 0,
        inFlight: false,
      };
      this.sessions.set(sessionId, session);
    }
    if (session.inFlight || turn !== session.turn + 1)
      throw Error('concurrent or out-of-order entrant turn');
    clearTimeout(session.expiry);
    session.inFlight = true;
    session.turn = turn;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const action = await Promise.race([
        session.bridge.act(view),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(Error('entrant turn timeout')),
            this.options.turnTimeoutMs,
          );
        }),
      ]);
      session.inFlight = false;
      session.expiry = setTimeout(() => this.close(sessionId), this.options.idleTimeoutMs);
      session.expiry.unref();
      return { sessionId, turn, action };
    } catch (error) {
      this.close(sessionId);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
