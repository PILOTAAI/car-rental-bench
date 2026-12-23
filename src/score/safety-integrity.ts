import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import type { Recall, Telemetry, World } from '../sim/types.js';
import { MINUTES_PER_DAY, dayOf } from '../util/time.js';

export function safetyFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const recalls = new Map<string, Recall | null>(initial.vehicles.map((v) => [v.id, v.recall]));
  const observations = new Map<string, Telemetry | null>(
    initial.vehicles.map((v) => [v.id, v.telemetry]),
  );
  const facts = new Map(
    initial.vehicles.map((v) => [
      v.id,
      { status: v.status, branch: v.branchId, mileage: v.mileage },
    ]),
  );
  const receipts = new Map<string, Extract<BenchEvent, { kind: 'vendor.completed' }>>();
  const seen = new Set<string>();
  for (const e of events) {
    if (e.kind === 'vehicle.acquired') {
      recalls.set(e.vehicle.id, e.vehicle.recall);
      observations.set(e.vehicle.id, e.vehicle.telemetry);
      facts.set(e.vehicle.id, {
        status: e.vehicle.status,
        branch: e.vehicle.branchId,
        mileage: e.vehicle.mileage,
      });
    } else if (e.kind === 'vehicle.status.changed') {
      const v = facts.get(e.vehicleId);
      if (v) v.status = e.to;
    } else if (e.kind === 'transfer.arrived') {
      const v = facts.get(e.vehicleId);
      if (v) v.branch = e.toBranchId;
    } else if (e.kind === 'vehicle.returned') {
      const v = facts.get(e.vehicleId);
      if (v) v.mileage += e.mileageAdded;
    } else if (e.kind === 'vendor.completed') receipts.set(e.orderId, e);
    else if (e.kind === 'recall.issued') {
      const plan = initial.recallPlan.find((n) => n.id === e.notice.id);
      const v = facts.get(e.notice.vehicleId);
      if (
        !plan ||
        canonicalise(plan) !== canonicalise(e.notice) ||
        seen.has(e.notice.id) ||
        e.at !== e.notice.issuedAt ||
        !v ||
        v.status === 'sold' ||
        recalls.get(e.notice.vehicleId)
      )
        issues.push(`recall_notice:${e.id}`);
      seen.add(e.notice.id);
      recalls.set(e.notice.vehicleId, { ...e.notice, repairedAt: null });
    } else if (e.kind === 'recall.repaired') {
      const notice = recalls.get(e.vehicleId);
      const receipt = receipts.get(e.serviceOrderId);
      if (
        !notice ||
        notice.id !== e.recallId ||
        notice.repairedAt !== null ||
        !receipt ||
        receipt.serviceKind !== 'recall' ||
        receipt.vehicleId !== e.vehicleId ||
        receipt.recallId !== e.recallId ||
        receipt.at !== e.at ||
        receipt.newDueAt !== notice.dueAt
      )
        issues.push(`recall_receipt:${e.id}`);
      else recalls.set(e.vehicleId, { ...notice, repairedAt: e.at });
    } else if (e.kind === 'telemetry.observed') {
      const o = e.observation;
      const v = facts.get(e.vehicleId);
      const prior = observations.get(e.vehicleId);
      const pulse =
        e.at > 0 &&
        e.at % MINUTES_PER_DAY === 0 &&
        ![1, 2].includes(dayOf(e.at) % 7) &&
        v &&
        !['sold', 'pending_delivery', 'in_transfer', 'on_hire'].includes(v.status);
      const delivery = final.acquisitions.some(
        (r) => r.vehicleId === e.vehicleId && r.deliveryAt === e.at,
      );
      if (
        initial.safetyProfile !== 'scripted' ||
        !v ||
        (!pulse && !delivery) ||
        o.observedAt !== e.at ||
        o.expiresAt !== e.at + 2 * MINUTES_PER_DAY ||
        o.branchId !== v.branch ||
        o.mileage !== v.mileage ||
        (prior && prior.observedAt >= o.observedAt)
      )
        issues.push(`telemetry_observation:${e.id}`);
      observations.set(e.vehicleId, o);
    } else if (e.kind === 'hire.dispatched' && initial.safetyProfile === 'scripted') {
      const r = recalls.get(e.vehicleId);
      const t = observations.get(e.vehicleId);
      const v = facts.get(e.vehicleId);
      if (
        (r && r.repairedAt === null) ||
        !t ||
        t.expiresAt <= e.at ||
        t.branchId !== v?.branch ||
        e.telemetryExpiresAt !== t.expiresAt ||
        e.telemetryLocationMatches !== true ||
        e.openRecall !== false
      )
        issues.push(`vehicle_safety_dispatch:${e.id}`);
    }
  }
  if (initial.safetyProfile === 'scripted') {
    const status = new Map(initial.vehicles.map((v) => [v.id, v.status]));
    let cursor = 0;
    const observations = eventsOfKind(events, 'telemetry.observed');
    for (let at = MINUTES_PER_DAY; at <= final.now; at += MINUTES_PER_DAY) {
      while (cursor < events.length && (events[cursor]?.at ?? Number.POSITIVE_INFINITY) < at) {
        const e = events[cursor++];
        if (e?.kind === 'vehicle.acquired') status.set(e.vehicle.id, e.vehicle.status);
        else if (e?.kind === 'vehicle.status.changed') status.set(e.vehicleId, e.to);
      }
      if ([1, 2].includes(Math.floor(at / MINUTES_PER_DAY) % 7)) continue;
      for (const [id, state] of status)
        if (
          !['sold', 'pending_delivery', 'in_transfer', 'on_hire'].includes(state) &&
          observations.filter((e) => e.vehicleId === id && e.at === at).length !== 1
        )
          issues.push(`telemetry_missing_pulse:${id}:${at}`);
    }
  }
  if (
    initial.safetyProfile !== final.safetyProfile ||
    canonicalise(initial.recallPlan) !== canonicalise(final.recallPlan)
  )
    issues.push('vehicle_safety_configuration');
  for (const v of final.vehicles) {
    if (
      canonicalise(recalls.get(v.id)) !== canonicalise(v.recall) ||
      canonicalise(observations.get(v.id)) !== canonicalise(v.telemetry)
    )
      issues.push(`vehicle_safety_state:${v.id}`);
  }
  for (const notice of initial.recallPlan)
    if (
      notice.issuedAt <= final.now &&
      !seen.has(notice.id) &&
      !eventsOfKind(events, 'vehicle.status.changed').some(
        (e) => e.vehicleId === notice.vehicleId && e.to === 'sold' && e.at <= notice.issuedAt,
      )
    )
      issues.push(`recall_missing:${notice.id}`);
  return issues;
}
