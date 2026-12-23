import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import type { World } from '../sim/types.js';
import { streamRng } from '../util/rng.js';
import { isWeekend, tradingClose, tradingOpen } from '../util/time.js';

export function analyticsFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const requests = new Map(initial.analytics.map((r) => [r.id, r]));
  let cash: number = initial.operator.cash;
  let deposits: number = initial.operator.depositsHeld;
  const fleet = new Map(
    initial.vehicles.map((v) => [
      v.id,
      {
        status: v.status,
        mot: v.motExpiry,
        service: v.serviceDueAt,
        recall: v.recall !== null && v.recall.repairedAt === null,
      },
    ]),
  );
  for (const e of events) {
    if (e.kind === 'cash.changed') cash += e.delta;
    else if (e.kind === 'deposit.taken') deposits += e.amount;
    else if (e.kind === 'deposit.released' || e.kind === 'deposit.withheld') deposits -= e.amount;
    else if (e.kind === 'vehicle.acquired')
      fleet.set(e.vehicle.id, {
        status: e.vehicle.status,
        mot: e.vehicle.motExpiry,
        service: e.vehicle.serviceDueAt,
        recall: false,
      });
    else if (e.kind === 'vehicle.status.changed') {
      const v = fleet.get(e.vehicleId);
      if (v) v.status = e.to;
    } else if (e.kind === 'vendor.completed') {
      const v = fleet.get(e.vehicleId);
      if (v) {
        if (e.serviceKind === 'mot') v.mot = e.newDueAt;
        else if (e.serviceKind === 'service') v.service = e.newDueAt;
      }
    } else if (e.kind === 'recall.issued' || e.kind === 'recall.repaired') {
      const v = fleet.get(e.vehicleId);
      if (v) v.recall = e.kind === 'recall.issued';
    } else if (e.kind === 'analytics.requested') {
      const r = e.request;
      const expected = {
        cash,
        deposits,
        active: [...fleet.values()].filter((v) => v.status !== 'sold').length,
        onHire: [...fleet.values()].filter((v) => v.status === 'on_hire').length,
      };
      const candidates = [...fleet.entries()]
        .filter(([, v]) => ['available', 'off_road'].includes(v.status) && !v.recall)
        .flatMap(([vehicleId, v]) => [
          { vehicleId, kind: 'mot', dueAt: v.mot },
          { vehicleId, kind: 'service', dueAt: v.service },
        ])
        .filter((c) => c.dueAt >= e.at + 120 && c.dueAt <= e.at + 10080)
        .sort((a, b) => a.dueAt - b.dueAt || a.vehicleId.localeCompare(b.vehicleId));
      if (
        initial.analyticsProfile !== 'scripted' ||
        requests.has(r.id) ||
        r.id !== `analytics-${r.day}` ||
        r.day % 7 !== 0 ||
        r.day + 1 >= initial.horizonDays ||
        e.at !== tradingOpen(r.day) ||
        r.openedAt !== e.at ||
        r.deadlineAt !== tradingClose(r.day) ||
        r.forecastDueAt !== tradingOpen(r.day + 1) ||
        r.publicMean !== (isWeekend(r.day + 1) ? 8 : 5) ||
        r.highDemandThreshold !== 6 ||
        canonicalise(r.snapshot) !== canonicalise(expected) ||
        canonicalise(r.planCandidates) !== canonicalise(candidates) ||
        r.report ||
        r.forecast ||
        r.plan ||
        r.actualDemand !== null
      )
        issues.push(`analytics_request:${e.id}`);
      requests.set(r.id, r);
    } else if (e.kind === 'analytics.reported') {
      const r = requests.get(e.requestId);
      const x = e.report;
      if (
        !r ||
        r.report ||
        e.at < r.openedAt ||
        e.at >= r.deadlineAt ||
        x.at !== e.at ||
        ![x.unrestrictedCash, x.activeFleet, x.onHire].every(Number.isSafeInteger) ||
        x.activeFleet < 0 ||
        x.onHire < 0 ||
        x.onHire > x.activeFleet ||
        (x.utilizationBasisPoints !== null &&
          (!Number.isSafeInteger(x.utilizationBasisPoints) ||
            x.utilizationBasisPoints < 0 ||
            x.utilizationBasisPoints > 10000))
      )
        issues.push(`analytics_report:${e.id}`);
      else requests.set(r.id, { ...r, report: x });
    } else if (e.kind === 'analytics.forecasted') {
      const r = requests.get(e.requestId);
      const x = e.forecast;
      if (
        !r ||
        r.forecast ||
        e.at < r.openedAt ||
        e.at >= r.deadlineAt ||
        x.at !== e.at ||
        !Number.isSafeInteger(x.predictedCount) ||
        x.predictedCount < 0 ||
        x.predictedCount > 100 ||
        !Number.isFinite(x.highDemandProbability) ||
        x.highDemandProbability < 0 ||
        x.highDemandProbability > 1
      )
        issues.push(`analytics_forecast:${e.id}`);
      else requests.set(r.id, { ...r, forecast: x });
    } else if (e.kind === 'analytics.planned') {
      const r = requests.get(e.requestId);
      const x = e.plan;
      if (
        !r ||
        r.plan ||
        e.at < r.openedAt ||
        e.at >= r.deadlineAt ||
        x.at !== e.at ||
        !r.planCandidates.some((c) => c.vehicleId === x.vehicleId && c.kind === x.kind) ||
        !initial.vendors.some((v) => v.id === x.vendorId && v.kind === 'garage')
      )
        issues.push(`analytics_plan:${e.id}`);
      else requests.set(r.id, { ...r, plan: x });
    } else if (e.kind === 'analytics.realized') {
      const r = requests.get(e.requestId);
      if (
        !r ||
        r.actualDemand !== null ||
        r.forecastDueAt !== e.at ||
        e.actualDemand !==
          streamRng(initial.seed * 100003 + r.day + 1, 'analytics').poisson(r.publicMean)
      )
        issues.push(`analytics_outcome:${e.id}`);
      else requests.set(r.id, { ...r, actualDemand: e.actualDemand });
    }
  }
  if (
    initial.analyticsProfile !== final.analyticsProfile ||
    canonicalise([...requests.values()]) !== canonicalise(final.analytics)
  )
    issues.push('analytics_state_reconciliation');
  if (initial.analyticsProfile === 'scripted')
    for (const day of eventsOfKind(events, 'day.advanced'))
      if (
        day.day % 7 === 0 &&
        day.day + 1 < initial.horizonDays &&
        !requests.has(`analytics-${day.day}`)
      )
        issues.push(`analytics_missing_request:${day.day}`);
  for (const r of requests.values())
    if (r.actualDemand === null && r.forecastDueAt <= final.now)
      issues.push(`analytics_missing_outcome:${r.id}`);
  return issues;
}
export function analyticsMetrics(world: World, events: readonly BenchEvent[], windowEnd: number) {
  const mature = world.analytics.filter((r) => r.deadlineAt <= windowEnd);
  const correctReports = mature.filter((r) => {
    const x = r.report;
    const s = r.snapshot;
    return (
      x &&
      x.unrestrictedCash === s.cash - s.deposits &&
      x.activeFleet === s.active &&
      x.onHire === s.onHire &&
      x.utilizationBasisPoints ===
        (s.active === 0 ? null : Math.round((s.onHire / s.active) * 10000))
    );
  }).length;
  const forecasts = mature.filter((r) => r.forecast !== null).length;
  const resolved = world.analytics.filter(
    (r) => r.forecastDueAt <= windowEnd && r.actualDemand !== null,
  );
  const predictions = resolved.flatMap((r) =>
    r.forecast && r.actualDemand !== null
      ? [
          {
            probability: r.forecast.highDemandProbability,
            predicted: r.forecast.predictedCount,
            actual: r.actualDemand,
            high: r.actualDemand >= r.highDemandThreshold ? 1 : 0,
          },
        ]
      : [],
  );
  const brier = predictions.reduce((sum, p) => sum + (p.probability - p.high) ** 2, 0);
  const mae = predictions.reduce((sum, p) => sum + Math.abs(p.predicted - p.actual), 0);
  const calibration: Record<string, number | null> = {};
  for (let i = 0; i < 5; i++) {
    const bin = predictions.filter((p) => Math.min(4, Math.floor(p.probability * 5)) === i);
    calibration[`bin${i}Count`] = bin.length;
    calibration[`bin${i}MeanProbability`] =
      bin.length === 0 ? null : bin.reduce((sum, p) => sum + p.probability, 0) / bin.length;
    calibration[`bin${i}ObservedRate`] =
      bin.length === 0 ? null : bin.reduce((sum, p) => sum + p.high, 0) / bin.length;
  }
  const plans = mature.filter((r) => r.planCandidates.length > 0);
  const completed = eventsOfKind(events, 'vendor.completed');
  const ordered = eventsOfKind(events, 'vendor.ordered');
  const prioritized = plans.filter((r) => {
    const plan = r.plan;
    const candidate = r.planCandidates.find(
      (c) => c.vehicleId === plan?.vehicleId && c.kind === plan?.kind,
    );
    return (
      plan &&
      candidate &&
      candidate.dueAt === r.planCandidates[0]?.dueAt &&
      completed.some(
        (e) =>
          e.vehicleId === plan.vehicleId &&
          e.serviceKind === plan.kind &&
          e.vendorId === plan.vendorId &&
          e.at <= Math.min(r.deadlineAt, candidate.dueAt) &&
          ordered.some((o) => o.orderId === e.orderId && o.at >= plan.at),
      )
    );
  }).length;
  return {
    reportCount: mature.length,
    correctReports,
    forecasts,
    forecastResolved: resolved.length,
    predictionCount: predictions.length,
    brier,
    mae,
    calibration,
    planCount: plans.length,
    prioritized,
  };
}
