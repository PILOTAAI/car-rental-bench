import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import type { World } from '../sim/types.js';

export function logisticsFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const branches = new Map(initial.branches.map((b) => [b.id, b]));
  const locations = new Map(
    initial.vehicles.map((v) => [v.id, { branch: v.branchId, status: v.status }]),
  );
  const transfers = new Map(initial.transfers.map((t) => [t.id, t]));
  const starts = new Set<string>();
  const arrivals = new Set<string>();
  function checkSpaces(id: string) {
    for (const b of branches.values()) {
      const count = [...locations].filter(
        ([vehicle, v]) =>
          v.status !== 'sold' &&
          (v.status === 'in_transfer'
            ? [...transfers.values()].find((t) => t.vehicleId === vehicle && t.arrivedAt === null)
                ?.toBranchId === b.id
            : v.branch === b.id),
      ).length;
      if (count > b.capacity) issues.push(`branch_capacity:${id}:${b.id}`);
    }
  }
  checkSpaces('opening');
  for (const e of events) {
    if (e.kind === 'vehicle.acquired') {
      if (!branches.has(e.vehicle.branchId)) issues.push(`branch_unknown_acquisition:${e.id}`);
      locations.set(e.vehicle.id, { branch: e.vehicle.branchId, status: e.vehicle.status });
      checkSpaces(e.id);
    } else if (e.kind === 'vehicle.status.changed') {
      const v = locations.get(e.vehicleId);
      if (!v) continue;
      if (e.to === 'in_transfer') starts.add(e.vehicleId);
      if (e.from === 'in_transfer') arrivals.add(e.vehicleId);
      v.status = e.to;
    } else if (e.kind === 'transfer.started') {
      const t = e.transfer;
      const v = locations.get(t.vehicleId);
      const from = branches.get(t.fromBranchId);
      const to = branches.get(t.toBranchId);
      const distance = from && to ? Math.abs(from.ordinal - to.ordinal) : 0;
      if (
        !v ||
        !from ||
        !to ||
        distance === 0 ||
        transfers.has(t.id) ||
        v.branch !== t.fromBranchId ||
        v.status !== 'in_transfer' ||
        !starts.delete(t.vehicleId) ||
        [...transfers.values()].some((r) => r.vehicleId === t.vehicleId && r.arrivedAt === null) ||
        t.startedAt !== e.at ||
        t.dueAt !== e.at + 90 * distance ||
        t.cost !== 4500 * distance ||
        t.arrivedAt !== null
      )
        issues.push(`branch_transfer_start:${e.id}`);
      transfers.set(t.id, t);
      checkSpaces(e.id);
    } else if (e.kind === 'transfer.arrived') {
      const t = transfers.get(e.transferId);
      const v = locations.get(e.vehicleId);
      if (
        !t ||
        !v ||
        t.arrivedAt !== null ||
        t.vehicleId !== e.vehicleId ||
        t.toBranchId !== e.toBranchId ||
        e.at !== t.dueAt ||
        !arrivals.delete(t.vehicleId) ||
        !['available', 'off_road'].includes(v.status)
      )
        issues.push(`branch_transfer_arrival:${e.id}`);
      else {
        transfers.set(t.id, { ...t, arrivedAt: e.at });
        v.branch = t.toBranchId;
        checkSpaces(e.id);
      }
    }
  }
  if (
    starts.size ||
    arrivals.size ||
    canonicalise([...transfers.values()]) !== canonicalise(final.transfers) ||
    canonicalise(initial.branches) !== canonicalise(final.branches)
  )
    issues.push('branch_transfer_reconciliation');
  for (const v of final.vehicles) {
    const expected = locations.get(v.id);
    if (!expected || expected.branch !== v.branchId || !branches.has(v.branchId))
      issues.push(`branch_location:${v.id}`);
  }
  for (const t of transfers.values())
    if (
      t.arrivedAt === null &&
      (t.dueAt <= final.now || locations.get(t.vehicleId)?.status !== 'in_transfer')
    )
      issues.push(`branch_open_transfer:${t.id}`);
  const cost = eventsOfKind(events, 'transfer.started').reduce(
    (sum, e) => sum + e.transfer.cost,
    0,
  );
  const journal = eventsOfKind(events, 'ledger.posted').filter(
    (e) => e.originKind === 'fleet.transfer',
  );
  if (
    journal
      .filter((e) => e.accountCode === 'operating_expense')
      .reduce((sum, e) => sum + e.amount, 0) !== cost ||
    journal.filter((e) => e.accountCode === 'cash').reduce((sum, e) => sum + e.amount, 0) !== -cost
  )
    issues.push('branch_transfer_journal');
  return issues;
}
