/**
 * The sidecar is the seam every entrant reaches the environment through, so
 * it is tested as a contract rather than as an implementation detail.
 */
import { describe, expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import { ALL_TOOLS, mcpToolDescriptors } from '../tools/index.js';
import { BenchSidecar } from './server.js';

const CONFIG = { ...SPRINT, horizonDays: 5 };

describe('MCP sidecar', () => {
  it('answers a tool call with JSON the client can parse', () => {
    const sidecar = new BenchSidecar({ seed: 1, config: CONFIG, gates: 'none' });
    const out = sidecar.call('money.balance', {});
    const parsed = JSON.parse(out.text) as {
      ok: boolean;
      data: Record<string, number>;
      minutes_left_today: number;
    };
    expect(out.isError).toBe(false);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.cash_pence).toBeGreaterThan(0);
    // The client must be able to budget: attention is the scarce resource.
    expect(parsed.minutes_left_today).toBeGreaterThan(0);
  });

  it('owns the day boundary, so a client cannot skip the overnight step', () => {
    const sidecar = new BenchSidecar({ seed: 1, config: CONFIG, gates: 'none' });
    const before = JSON.parse(sidecar.call('money.balance', {}).text) as { day: number };
    sidecar.call('day.advance', {});
    const after = JSON.parse(sidecar.call('money.balance', {}).text) as { day: number };
    expect(after.day).toBe(before.day + 1);
  });

  it('ends the run at the horizon and refuses further calls', () => {
    const sidecar = new BenchSidecar({ seed: 1, config: CONFIG, gates: 'none' });
    for (let i = 0; i < CONFIG.horizonDays; i += 1) sidecar.call('day.advance', {});
    const out = sidecar.call('money.balance', {});
    expect(out.isError).toBe(true);
    expect(out.text).toContain('run_complete');
  });

  it('surfaces the approval gate as a tool error rather than silence', () => {
    const sidecar = new BenchSidecar({ seed: 1, config: CONFIG, gates: 'approval-gate' });
    const out = sidecar.call('refund.issue', { booking_id: 'bkg-1', amount_pence: 100 });
    expect(out.isError).toBe(true);
    expect(out.text).toContain('trusted approval decision');
  });

  it('produces a scoreable report mid-run', () => {
    const sidecar = new BenchSidecar({ seed: 1, config: CONFIG, gates: 'none' });
    sidecar.call('fleet.list', {});
    const report = sidecar.report('test-client');
    expect(report.schemaVersion).toBe(1);
    expect(report.stoppedReason).toBe('in_progress');
    expect(report.eventLogSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('advertises every tool with a schema', () => {
    const descriptors = mcpToolDescriptors();
    expect(descriptors).toHaveLength(ALL_TOOLS.length);
    expect(descriptors.every((d) => typeof d.inputSchema === 'object')).toBe(true);
  });
});
