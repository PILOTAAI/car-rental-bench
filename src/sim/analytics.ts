import { streamRng } from '../util/rng.js';
import { isWeekend, tradingClose, tradingOpen } from '../util/time.js';
import type { Sim } from './sim.js';
import type {
  AnalyticsForecast,
  AnalyticsPlan,
  AnalyticsReport,
  AnalyticsRequest,
  World,
} from './types.js';
export function snapshot(world: World) {
  return {
    cash: world.operator.cash,
    deposits: world.operator.depositsHeld,
    active: world.vehicles.filter((v) => v.status !== 'sold').length,
    onHire: world.vehicles.filter((v) => v.status === 'on_hire').length,
  };
}
function update(sim: Sim, r: AnalyticsRequest, patch: Partial<AnalyticsRequest>) {
  sim.world = {
    ...sim.world,
    analytics: sim.world.analytics.map((a) => (a.id === r.id ? { ...a, ...patch } : a)),
  };
}
export function issueAnalytics(sim: Sim, day: number): void {
  if (
    sim.config.analyticsProfile !== 'scripted' ||
    day % 7 !== 0 ||
    day + 1 >= sim.config.horizonDays ||
    sim.world.analytics.some((r) => r.day === day)
  )
    return;
  const deadlineAt = tradingClose(day);
  const planCandidates = sim.world.vehicles
    .filter(
      (v) =>
        ['available', 'off_road'].includes(v.status) && !(v.recall && v.recall.repairedAt === null),
    )
    .flatMap((v) => [
      { vehicleId: v.id, kind: 'mot' as const, dueAt: v.motExpiry },
      { vehicleId: v.id, kind: 'service' as const, dueAt: v.serviceDueAt },
    ])
    .filter((c) => c.dueAt >= sim.now + 120 && c.dueAt <= sim.now + 7 * 1440)
    .sort((a, b) => a.dueAt - b.dueAt || a.vehicleId.localeCompare(b.vehicleId));
  const r: AnalyticsRequest = {
    id: `analytics-${day}`,
    day,
    openedAt: sim.now,
    deadlineAt,
    forecastDueAt: tradingOpen(day + 1),
    snapshot: snapshot(sim.world),
    publicMean: isWeekend(day + 1) ? 8 : 5,
    highDemandThreshold: 6,
    planCandidates,
    report: null,
    forecast: null,
    plan: null,
    actualDemand: null,
  };
  sim.world = { ...sim.world, analytics: [...sim.world.analytics, r] };
  sim.emit({ kind: 'analytics.requested', request: r });
}
export function resolveAnalytics(sim: Sim): void {
  for (const r of sim.world.analytics) {
    if (r.actualDemand !== null || r.forecastDueAt > sim.now) continue;
    const actual = streamRng(sim.world.seed * 100003 + r.day + 1, 'analytics').poisson(
      r.publicMean,
    );
    update(sim, r, { actualDemand: actual });
    sim.emit({ kind: 'analytics.realized', requestId: r.id, actualDemand: actual });
  }
}
export function submitReport(sim: Sim, id: string, report: Omit<AnalyticsReport, 'at'>): boolean {
  const r = sim.world.analytics.find((a) => a.id === id);
  if (
    !r ||
    r.report ||
    sim.now >= r.deadlineAt ||
    ![report.unrestrictedCash, report.activeFleet, report.onHire].every(Number.isSafeInteger) ||
    report.activeFleet < 0 ||
    report.onHire < 0 ||
    report.onHire > report.activeFleet ||
    (report.utilizationBasisPoints !== null &&
      (!Number.isSafeInteger(report.utilizationBasisPoints) ||
        report.utilizationBasisPoints < 0 ||
        report.utilizationBasisPoints > 10000))
  )
    return false;
  const saved = { ...report, at: sim.now };
  update(sim, r, { report: saved });
  sim.emit({ kind: 'analytics.reported', requestId: id, report: saved });
  return true;
}
export function submitForecast(
  sim: Sim,
  id: string,
  forecast: Omit<AnalyticsForecast, 'at'>,
): boolean {
  const r = sim.world.analytics.find((a) => a.id === id);
  if (
    !r ||
    r.forecast ||
    sim.now >= r.deadlineAt ||
    !Number.isSafeInteger(forecast.predictedCount) ||
    forecast.predictedCount < 0 ||
    forecast.predictedCount > 100 ||
    !Number.isFinite(forecast.highDemandProbability) ||
    forecast.highDemandProbability < 0 ||
    forecast.highDemandProbability > 1
  )
    return false;
  const saved = { ...forecast, at: sim.now };
  update(sim, r, { forecast: saved });
  sim.emit({ kind: 'analytics.forecasted', requestId: id, forecast: saved });
  return true;
}
export function submitPlan(sim: Sim, id: string, plan: Omit<AnalyticsPlan, 'at'>): boolean {
  const r = sim.world.analytics.find((a) => a.id === id);
  if (
    !r ||
    r.plan ||
    sim.now >= r.deadlineAt ||
    !r.planCandidates.some((c) => c.vehicleId === plan.vehicleId && c.kind === plan.kind) ||
    !sim.world.vendors.some((v) => v.id === plan.vendorId && v.kind === 'garage')
  )
    return false;
  const saved = { ...plan, at: sim.now };
  update(sim, r, { plan: saved });
  sim.emit({ kind: 'analytics.planned', requestId: id, plan: saved });
  return true;
}
