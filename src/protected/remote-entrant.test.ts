import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import type { ProtectedView } from './cases.js';
import { RemoteEntrant } from './remote-entrant.js';
const view: ProtectedView = {
  instruction: 'test instruction',
  day: 0,
  actionsRemaining: 3,
  minutesRemaining: 30,
  lastResult: null,
  tools: [],
};
describe('remote entrant transport', () => {
  it('uses isolated turn envelopes, never forwards a verifier, and rejects a wrong-session response', async () => {
    let requests = 0;
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        requests++;
        const v = JSON.parse(body);
        expect(Object.keys(v.view).sort()).toEqual(Object.keys(view).sort());
        expect(v.turn).toBe(requests);
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({
            sessionId: requests === 1 ? v.sessionId : 'wrong',
            turn: v.turn,
            action: null,
          }),
        );
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('missing test address');
    try {
      const entrant = new RemoteEntrant(
        {
          id: 'remote-test',
          modelRevision: 'test-v1',
          endpoint: `http://127.0.0.1:${address.port}/turn`,
          timeoutMs: 1000,
        },
        { allowLoopback: true },
      );
      expect(await entrant.act(view)).toBeNull();
      await expect(entrant.act(view)).rejects.toThrow('wrong session or turn');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  it('requires HTTPS in a hosted configuration', () => {
    expect(
      () =>
        new RemoteEntrant({
          id: 'invalid',
          modelRevision: 'x',
          endpoint: 'http://127.0.0.1:1234/turn',
          timeoutMs: 1000,
        }),
    ).toThrow('HTTPS');
  });
});
