import { describe, expect, it } from 'vitest';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { SPRINT } from '../sim/config.js';
import { createAgentBridge } from './agent-bridge.js';

describe('native agent harness bridge', () => {
  it('preserves a real asynchronous tool callback across weekly pause using the authoritative tool result', async () => {
    const received: unknown[] = [];
    const bridge = createAgentBridge({
      id: 'callback-control',
      configurationDigest: 'a'.repeat(64),
      async run(ctx) {
        received.push(
          await ctx.callTool({
            tool: 'pricing.setRate',
            args: { vehicle_class: 'economy', rate_per_day_pence: 4900 },
          }),
        );
        received.push(await ctx.callTool({ tool: 'fleet.list', args: {} }));
      },
    });
    try {
      const bundle = await makeBundle({
        seed: 42,
        config: { ...SPRINT, horizonDays: 15, weeklyManualActionBudget: 1 },
        attempt: 1,
        operator: bridge,
        entrantDigest: bridge.configurationDigest,
        entrantKind: 'external',
      });
      expect(received).toHaveLength(2);
      expect(received[0]).toMatchObject({ ok: true, data: { rate_per_day_pence: 4900 } });
      expect(received[1]).toMatchObject({ ok: true, data: expect.any(Array) });
      expect(bundle.trace.map((t) => t.day).slice(0, 2)).toEqual([0, 7]);
      expect((await replayBundle(bundle)).verified).toBe(true);
    } finally {
      bridge.close();
    }
  });
});

it('serializes concurrent specialist calls without routing any directly into the environment', async () => {
  const received: unknown[] = [];
  const bridge = createAgentBridge({
    id: 'parallel-control',
    configurationDigest: 'b'.repeat(64),
    async run(ctx) {
      received.push(
        ...(await Promise.all([
          ctx.callTool({ tool: 'fleet.list', args: {} }),
          ctx.callTool({ tool: 'money.balance', args: {} }),
        ])),
      );
    },
  });
  try {
    const bundle = await makeBundle({
      seed: 42,
      config: { ...SPRINT, horizonDays: 1 },
      attempt: 1,
      operator: bridge,
      entrantKind: 'external',
      entrantDigest: bridge.configurationDigest,
    });
    expect(bundle.trace.slice(0, 2).map((t) => ('action' in t ? t.action?.tool : null))).toEqual([
      'fleet.list',
      'money.balance',
    ]);
    expect(received).toHaveLength(2);
    expect((await replayBundle(bundle)).verified).toBe(true);
  } finally {
    bridge.close();
  }
});

it('returns authoritative failures to the harness and allows recovery', async () => {
  const received: unknown[] = [];
  const bridge = createAgentBridge({
    id: 'failure-control',
    configurationDigest: 'c'.repeat(64),
    async run(ctx) {
      received.push(
        await ctx.callTool({
          tool: 'pricing.setRate',
          args: { vehicle_class: 'unknown', rate_per_day_pence: 2000 },
        }),
      );
      received.push(
        await ctx.callTool({
          tool: 'pricing.setRate',
          args: { vehicle_class: 'economy', rate_per_day_pence: 5000 },
        }),
      );
    },
  });
  try {
    const b = await makeBundle({
      seed: 42,
      config: { ...SPRINT, horizonDays: 1 },
      operator: bridge,
      attempt: 1,
    });
    expect(received[0]).toMatchObject({ ok: false, error: expect.any(String) });
    expect(received[1]).toMatchObject({ ok: true });
    expect((await replayBundle(b)).verified).toBe(true);
  } finally {
    bridge.close();
  }
});
