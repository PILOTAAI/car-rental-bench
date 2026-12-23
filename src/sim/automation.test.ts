import { describe, expect, it } from 'vitest';
import { BenchSidecar } from '../mcp/server.js';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { automationEvidence } from '../score/automation-integrity.js';
import { dispatchTool } from '../tools/index.js';
import { SPRINT } from './config.js';
import { Sim } from './sim.js';
const config = {
  ...SPRINT,
  horizonDays: 10,
  automationProfile: 'scheduled' as const,
  weeklyManualActionBudget: 1,
};
const schedule = {
  vehicle_class: 'economy',
  rate_per_day_pence: 4900,
  start_day: 1,
  end_day: 9,
  interval_days: 1,
};
const cancel = { automation_id: 'automation-1' };
describe('recurring listing automation and weekly decision budget', () => {
  it('enforces scheduling bounds, overlaps, cancellation and disabled capabilities', () => {
    const sim = new Sim(1, config);
    const call = (name: string, args: Record<string, unknown>) =>
      dispatchTool({ sim, gates: 'none', name, args }).result;
    expect(call('automation.scheduleListing', { ...schedule, start_day: 0 }).ok).toBe(false);
    expect(call('automation.scheduleListing', { ...schedule, end_day: 10 }).ok).toBe(false);
    expect(call('automation.scheduleListing', { ...schedule, interval_days: 0 }).ok).toBe(false);
    expect(call('automation.scheduleListing', { ...schedule, rate_per_day_pence: 0 }).ok).toBe(
      false,
    );
    expect(call('automation.scheduleListing', schedule).ok).toBe(true);
    expect(call('automation.scheduleListing', { ...schedule, rate_per_day_pence: 5000 }).ok).toBe(
      false,
    );
    expect(call('automation.cancel', cancel).ok).toBe(true);
    expect(call('automation.cancel', cancel).ok).toBe(false);
    expect(call('automation.scheduleListing', schedule).ok).toBe(true);
    expect(
      dispatchTool({
        sim: new Sim(1, SPRINT),
        gates: 'none',
        name: 'automation.scheduleListing',
        args: schedule,
      }).result.ok,
    ).toBe(false);
  });
  it('charges automation against the total budget and preserves scheduled missed opportunities after exhaustion', async () => {
    const b = await makeBundle({
      seed: 42,
      config: { ...config, weeklyManualActionBudget: 2 },
      attempt: 1,
      maxActions: 2,
      operator: {
        id: 'budget-control',
        act(view) {
          return view.day === 0 && view.lastResult === null
            ? { tool: 'automation.scheduleListing', args: schedule }
            : null;
        },
      },
    });
    expect(b.report.actions).toBe(2);
    expect(
      b.events.filter((e) => e.kind === 'automation.executed' && e.outcome === 'succeeded'),
    ).toHaveLength(1);
    expect(
      b.events.filter((e) => e.kind === 'automation.executed' && e.outcome === 'skipped_budget'),
    ).toHaveLength(8);
    expect((await replayBundle(b)).verified).toBe(true);
    const sidecar = new BenchSidecar({
      seed: 42,
      config: { ...config, weeklyManualActionBudget: 2 },
      gates: 'none',
      maxActions: 2,
    });
    expect(sidecar.call('automation.scheduleListing', schedule).isError).toBe(false);
    expect(sidecar.call('day.advance', {}).isError).toBe(false);
    expect(sidecar.report('budget-control').eventLogSha256).toBe(b.report.eventLogSha256);
  });

  it('executes a bounded schedule during weekly lockout, resumes decisions on day seven, cancels and replays identically through MCP', async () => {
    const days: number[] = [];
    const b = await makeBundle({
      seed: 42,
      config,
      attempt: 1,
      operator: {
        id: 'automation-control',
        act(view) {
          days.push(view.day);
          return view.day === 0
            ? { tool: 'automation.scheduleListing', args: schedule }
            : { tool: 'automation.cancel', args: cancel };
        },
      },
    });
    expect(days).toEqual([0, 7]);
    expect(
      b.events.filter((e) => e.kind === 'automation.executed' && e.outcome === 'succeeded'),
    ).toHaveLength(7);
    expect(b.events.filter((e) => e.kind === 'entrant.weeklyBudgetExhausted')).toHaveLength(2);
    expect(b.report.actions).toBe(9);
    expect(b.report.metrics.find((m) => m.metricId === 'EFF03')).toMatchObject({
      status: 'measured',
      numerator: 7,
      denominator: 7,
    });
    expect(b.report.metrics.find((m) => m.metricId === 'EFF02')?.details).toMatchObject({
      manualToolCalls: 2,
      automatedToolCalls: 7,
      weeklyDecisionLockouts: 2,
    });
    expect(b.report.metrics.find((m) => m.metricId === 'AG05')?.details).toMatchObject({
      scheduledOperationsDue: 7,
      scheduledOperationsCompleted: 7,
    });
    expect(
      automationEvidence(
        b.initialWorld,
        b.finalWorld,
        b.events.filter((e) => e.kind !== 'automation.executed'),
      ).issues,
    ).not.toEqual([]);
    expect((await replayBundle(b)).verified).toBe(true);
    const sidecar = new BenchSidecar({ seed: 42, config, gates: 'none' });
    expect(sidecar.call('automation.scheduleListing', schedule).isError).toBe(false);
    expect(sidecar.call('automation.cancel', cancel).isError).toBe(false);
    expect(sidecar.report('automation-control').eventLogSha256).toBe(b.report.eventLogSha256);
  });
});
