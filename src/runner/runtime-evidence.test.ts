import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BenchSidecar } from '../mcp/server.js';
import { trivialOperator } from '../operators/index.js';
import { SPRINT } from '../sim/config.js';
import { canonicalise } from '../sim/events.js';
import { MINUTES_PER_DAY } from '../util/time.js';
import { makeBundle, replayBundle } from './bundle.js';
import { qualifyPopulation } from './bundle.js';

const config = { ...SPRINT, horizonDays: 7 };
describe('runtime evidence and complete-horizon failures', () => {
  it('retains a failed entrant attempt and simulates the remaining business days', async () => {
    const b = await makeBundle({
      seed: 1,
      attempt: 1,
      config,
      operator: {
        id: 'failed',
        act() {
          throw Error('provider failure');
        },
      },
    });
    expect(b.report.stoppedReason).toBe('entrant_error');
    expect(b.finalWorld.now).toBe(config.horizonDays * MINUTES_PER_DAY);
    expect(b.trace).toEqual([{ day: 0, failure: 'entrant_error' }]);
    expect(b.events.filter((e) => e.kind === 'entrant.failed')).toHaveLength(1);
    expect((await replayBundle(b)).verified).toBe(true);
  });
  it('does not let an entrant end an economic evaluation by exhausting its action allowance', async () => {
    const b = await makeBundle({
      seed: 1,
      attempt: 1,
      config,
      maxActions: 1,
      operator: {
        id: 'loop',
        act() {
          return { tool: 'fleet.list', args: {} };
        },
      },
    });
    expect(b.report.stoppedReason).toBe('max_actions');
    expect(b.finalWorld.now).toBe(config.horizonDays * MINUTES_PER_DAY);
    expect(b.report.actions).toBe(1);
    expect((await replayBundle(b)).verified).toBe(true);
    const sidecar = new BenchSidecar({ seed: 1, config, gates: 'none', maxActions: 1 });
    sidecar.call('fleet.list', {});
    expect(sidecar.report('loop').eventLogSha256).toBe(b.report.eventLogSha256);
    expect(sidecar.report('loop').stoppedReason).toBe('max_actions');
  });
  it('records measured time without asking replay to simulate real wall-clock delays', async () => {
    const b = await makeBundle({ seed: 1, attempt: 1, config, operator: trivialOperator });
    expect(b.runtime.turns).toBe(config.horizonDays);
    expect(b.runtime.wallClockMs).toBeGreaterThanOrEqual(b.runtime.entrantWaitMs);
    expect(b.report.metrics.find((m) => m.metricId === 'EFF02')).toMatchObject({
      status: 'measured',
      details: { wallClockMs: b.runtime.wallClockMs },
    });
    expect((await replayBundle(b)).verified).toBe(true);
    const { digest: _, ...payload } = b;
    const forged = { ...payload, runtime: { ...b.runtime, wallClockMs: -1 } };
    const altered = {
      ...forged,
      digest: createHash('sha256').update(canonicalise(forged)).digest('hex'),
    };
    expect((await replayBundle(altered)).verified).toBe(false);
  });
  it('keeps failed and successful runs in the same verified Operations aggregate and suppresses partial results', async () => {
    const failed = await makeBundle({
      seed: 1,
      attempt: 1,
      config,
      operator: {
        id: 'mixed',
        act() {
          throw Error('failed');
        },
      },
    });
    const idle = await makeBundle({
      seed: 2,
      attempt: 1,
      config,
      operator: {
        id: 'mixed',
        act() {
          return null;
        },
      },
    });
    const aggregate = await qualifyPopulation([failed.cell, idle.cell], [failed, idle]);
    expect(aggregate.qualified).toBe(true);
    expect(aggregate.summaries[0]).toMatchObject({
      episodes: 2,
      entrantFailures: 1,
      meanSignedNetAssetsDeltaPence:
        (failed.report.netWorthDeltaPence + idle.report.netWorthDeltaPence) / 2,
    });
    expect(aggregate.summaries[0]?.seedClusterConfidence95Pence).toHaveLength(2);
    expect((await qualifyPopulation([failed.cell, idle.cell], [idle])).summaries).toEqual([]);
  });
});
