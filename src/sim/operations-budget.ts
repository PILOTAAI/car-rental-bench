import { type GateMode, dispatchTool } from '../tools/index.js';
import { TRADING_MINUTES_PER_DAY, tradingOpen } from '../util/time.js';
import { issueAnalytics } from './analytics.js';
import { dueListings } from './automation.js';
import { issueChannelSync } from './channel-sync.js';
import { issueCampaigns } from './marketing.js';
import type { Sim } from './sim.js';

/** Both native and MCP entry points use the same business and decision budget. */
export class OperationsBudget {
  actions = 0;
  private week = -1;
  private manualActions = 0;
  constructor(
    private readonly maximum: number,
    private readonly weeklyLimit: number | undefined,
  ) {}
  get hardExhausted() {
    return this.actions >= this.maximum;
  }
  get weeklyExhausted() {
    return this.weeklyLimit !== undefined && this.manualActions >= this.weeklyLimit;
  }
  recordManual(sim: Sim) {
    this.actions++;
    this.manualActions++;
    if (this.weeklyLimit !== undefined && this.manualActions === this.weeklyLimit)
      sim.emit({
        kind: 'entrant.weeklyBudgetExhausted',
        week: this.week,
        maxManualActions: this.weeklyLimit,
      });
  }
  beginDay(sim: Sim, day: number, gates: GateMode) {
    const week = Math.floor(day / 7);
    if (week !== this.week) {
      this.week = week;
      this.manualActions = 0;
    }
    sim.advanceTo(tradingOpen(day));
    sim.minutesLeftToday = TRADING_MINUTES_PER_DAY;
    sim.emit({ kind: 'day.advanced', day });
    issueAnalytics(sim, day);
    issueChannelSync(sim, day);
    issueCampaigns(sim, day);
    for (const rule of dueListings(sim.world.listingAutomations ?? [], day)) {
      if (this.hardExhausted) {
        sim.emit({
          kind: 'automation.executed',
          automationId: rule.id,
          day,
          outcome: 'skipped_budget',
          attemptId: null,
        });
        continue;
      }
      const start = sim.log.length;
      const result = dispatchTool({
        sim,
        gates,
        name: 'listing.publish',
        args: { vehicle_class: rule.vehicleClass, rate_per_day_pence: rule.rate },
      });
      this.actions++;
      const attempt = sim.log.slice(start).find((e) => e.kind === 'tool.attempted');
      if (!attempt) throw Error('missing automation attempt');
      sim.emit({
        kind: 'automation.executed',
        automationId: rule.id,
        day,
        outcome: result.result.ok ? 'succeeded' : 'failed',
        attemptId: attempt.id,
      });
    }
  }
}
