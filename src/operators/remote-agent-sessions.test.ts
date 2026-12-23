import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { REMOTE_ENTRANT_PROTOCOL, RemoteEntrant } from '../protected/remote-entrant.js';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { SPRINT } from '../sim/config.js';
import { RemoteAgentSessions } from './remote-agent-sessions.js';

describe('remote native agent sessions', () => {
  it('drives a native callback harness over the existing evaluator transport, with fresh isolated sessions', async () => {
    let started = 0;
    const observed: unknown[] = [];
    const sessions = new RemoteAgentSessions({
      maxSessions: 2,
      idleTimeoutMs: 10000,
      turnTimeoutMs: 1000,
      createDriver() {
        started++;
        return {
          id: 'native-harness-control',
          configurationDigest: 'd'.repeat(64),
          async run(ctx) {
            observed.push(await ctx.callTool({ tool: 'fleet.list', args: {} }));
          },
        };
      },
    });
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (c) => {
        body += c;
      });
      request.on('end', () => {
        sessions.handle(JSON.parse(body)).then(
          (result) => {
            response.setHeader('content-type', 'application/json');
            response.end(JSON.stringify(result));
          },
          () => {
            response.statusCode = 400;
            response.end();
          },
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('no address');
    try {
      for (let attempt = 1; attempt <= 2; attempt++) {
        const driver = new RemoteEntrant(
          {
            id: 'remote-native-control',
            modelRevision: 'test',
            endpoint: `http://127.0.0.1:${addr.port}/turn`,
            timeoutMs: 1000,
          },
          { allowLoopback: true },
        );
        const b = await makeBundle({
          seed: 42,
          config: { ...SPRINT, horizonDays: 1 },
          attempt,
          operator: driver,
          entrantDigest: driver.configurationDigest,
          entrantKind: 'external',
        });
        expect((await replayBundle(b)).verified).toBe(true);
      }
      expect(started).toBe(2);
      expect(observed).toHaveLength(2);
      expect(
        observed.every((o) => o !== null && typeof o === 'object' && 'ok' in o && o.ok === true),
      ).toBe(true);
    } finally {
      sessions.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  it('rejects unknown/repeated turn coordinates and private fields before starting a driver', async () => {
    let start = 0;
    const sessions = new RemoteAgentSessions({
      maxSessions: 1,
      idleTimeoutMs: 1000,
      turnTimeoutMs: 1000,
      createDriver() {
        start++;
        return { id: 'control', configurationDigest: 'e'.repeat(64), async run() {} };
      },
    });
    const view = { day: 0, instruction: 'test', actionsRemaining: 1, lastResult: null, tools: [] };
    const envelope = {
      protocol: REMOTE_ENTRANT_PROTOCOL,
      sessionId: '00000000-0000-0000-0000-000000000001',
      turn: 1,
      view,
    };
    try {
      await expect(sessions.handle({ ...envelope, turn: 2 })).rejects.toThrow('unknown session');
      await expect(
        sessions.handle({ ...envelope, view: { ...view, verifier: {} } }),
      ).rejects.toThrow('unexpected entrant view field');
      expect(start).toBe(0);
      expect((await sessions.handle(envelope)).action).toBeNull();
      await expect(sessions.handle(envelope)).rejects.toThrow('out-of-order');
      expect(start).toBe(1);
    } finally {
      sessions.closeAll();
    }
  });

  it('bounds a stalled driver, closes the session and permits a fresh one', async () => {
    const sessions = new RemoteAgentSessions({
      maxSessions: 1,
      idleTimeoutMs: 1000,
      turnTimeoutMs: 100,
      createDriver() {
        return {
          id: 'timeout-control',
          configurationDigest: 'f'.repeat(64),
          async run(ctx) {
            await new Promise<void>((resolve) =>
              ctx.signal.addEventListener('abort', () => resolve(), { once: true }),
            );
          },
        };
      },
    });
    const envelope = {
      protocol: REMOTE_ENTRANT_PROTOCOL,
      sessionId: '00000000-0000-0000-0000-000000000001',
      turn: 1,
      view: { instruction: 'test', day: 0, actionsRemaining: 1, lastResult: null, tools: [] },
    };
    try {
      await expect(sessions.handle(envelope)).rejects.toThrow('timeout');
      await expect(sessions.handle({ ...envelope, turn: 2 })).rejects.toThrow('unknown session');
    } finally {
      sessions.closeAll();
    }
  });
});
