import { type BenchEvent, canonicalise } from '../sim/events.js';
import type { World } from '../sim/types.js';

/** Replay observed levels and work commitments independently of live transitions. */
export function energyFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const levels = new Map(
    initial.vehicles.map((v) => [v.id, { energy: v.energy, status: v.status, branch: v.branchId }]),
  );
  const returns = new Map<string, Extract<BenchEvent, { kind: 'vehicle.returned' }>>();
  const consumed = new Set<string>();
  const costs = new Map<string, { prepaid: number; expense: number }>();
  for (const e of events) {
    if (e.kind === 'vehicle.acquired') {
      levels.set(e.vehicle.id, {
        energy: e.vehicle.energy,
        status: e.vehicle.status,
        branch: e.vehicle.branchId,
      });
      continue;
    }
    if (e.kind === 'vehicle.returned') {
      returns.set(e.bookingId, e);
      continue;
    }
    if (e.kind === 'transfer.arrived') {
      const v = levels.get(e.vehicleId);
      if (v) v.branch = e.toBranchId;
      continue;
    }
    if (e.kind === 'vehicle.status.changed') {
      const v = levels.get(e.vehicleId);
      if (v) v.status = e.to;
      continue;
    }
    if (e.kind === 'hire.dispatched') {
      const energy = levels.get(e.vehicleId)?.energy;
      if (
        energy &&
        (energy.level < 80 || energy.pending !== null || e.energyLevel !== energy.level)
      )
        issues.push(`energy_dispatch:${e.id}`);
      if (!energy && e.energyLevel !== undefined)
        issues.push(`energy_unconfigured_dispatch:${e.id}`);
      continue;
    }
    if (
      e.kind !== 'energy.consumed' &&
      e.kind !== 'energy.ordered' &&
      e.kind !== 'energy.completed'
    )
      continue;
    const v = levels.get(e.vehicleId);
    const energy = v?.energy;
    if (!v || !energy) {
      issues.push(`energy_unknown_vehicle:${e.id}`);
      continue;
    }
    const cost = costs.get(e.vehicleId) ?? { prepaid: 0, expense: 0 };
    if (e.kind === 'energy.consumed') {
      const returned = returns.get(e.bookingId);
      const expected = Math.max(
        0,
        energy.level - Math.ceil(e.mileage / (energy.kind === 'electric' ? 3 : 5)),
      );
      if (
        !returned ||
        returned.vehicleId !== e.vehicleId ||
        returned.mileageAdded !== e.mileage ||
        returned.at !== e.at ||
        consumed.has(e.bookingId) ||
        energy.pending ||
        v.status !== 'on_hire' ||
        e.priorLevel !== energy.level ||
        e.level !== expected
      )
        issues.push(`energy_consumption:${e.id}`);
      consumed.add(e.bookingId);
      v.energy = { ...energy, level: e.level };
    } else if (e.kind === 'energy.ordered') {
      if (
        energy.pending ||
        energy.level === 100 ||
        e.energyKind !== energy.kind ||
        e.branchId !== v.branch ||
        e.level !== energy.level ||
        !['available', 'off_road'].includes(v.status) ||
        e.job.priorStatus !== v.status ||
        e.job.cost !== (100 - energy.level) * (energy.kind === 'electric' ? 35 : 70) ||
        e.job.dueAt !== e.at + (energy.kind === 'electric' ? 60 : 20) ||
        [...levels.values()].some(
          (other) =>
            other.branch === v.branch && other.energy?.kind === energy.kind && other.energy.pending,
        )
      )
        issues.push(`energy_order:${e.id}`);
      v.energy = { ...energy, pending: e.job };
      cost.prepaid += e.job.cost;
    } else {
      if (
        !energy.pending ||
        v.status !== 'in_service' ||
        energy.pending.cost !== e.cost ||
        energy.pending.dueAt !== e.at ||
        e.priorLevel !== energy.level ||
        e.level !== 100
      )
        issues.push(`energy_completion:${e.id}`);
      v.energy = { ...energy, level: e.level, pending: null };
      cost.expense += e.cost;
    }
    costs.set(e.vehicleId, cost);
  }
  for (const returned of returns.values())
    if (levels.get(returned.vehicleId)?.energy && !consumed.has(returned.bookingId))
      issues.push(`energy_missing_consumption:${returned.id}`);
  for (const vehicle of final.vehicles) {
    const state = levels.get(vehicle.id);
    if (canonicalise(state?.energy ?? null) !== canonicalise(vehicle.energy ?? null))
      issues.push(`energy_final:${vehicle.id}`);
    if (vehicle.energy?.pending && vehicle.status !== 'in_service')
      issues.push(`energy_incomplete:${vehicle.id}`);
    const expected = costs.get(vehicle.id) ?? { prepaid: 0, expense: 0 };
    const journal = events.filter((e) => e.kind === 'ledger.posted' && e.vehicleId === vehicle.id);
    const prepaid = journal
      .filter(
        (e) =>
          e.kind === 'ledger.posted' &&
          e.originKind === 'energy.prepaid' &&
          e.accountCode === 'vendor_prepayments',
      )
      .reduce((sum, e) => sum + (e.kind === 'ledger.posted' ? e.amount : 0), 0);
    const expense = journal
      .filter(
        (e) =>
          e.kind === 'ledger.posted' &&
          e.originKind === 'energy.completed' &&
          e.accountCode === 'operating_expense',
      )
      .reduce((sum, e) => sum + (e.kind === 'ledger.posted' ? e.amount : 0), 0);
    if (prepaid !== expected.prepaid || expense !== expected.expense)
      issues.push(`energy_ledger:${vehicle.id}`);
  }
  return issues;
}
