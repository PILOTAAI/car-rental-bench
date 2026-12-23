import type { BenchEvent, FixedCostsChargedEvent, LedgerPostedEvent } from '../sim/events.js';
import type { World } from '../sim/types.js';
import { MINUTES_PER_DAY } from '../util/time.js';
export interface ClassTime {
  activeMinutes: number;
  hireMinutes: number;
}
export interface UnitEconomicsClass {
  readonly vehicleClass: string;
  readonly activeVehicleDays: number;
  readonly realizedHireDays: number;
  readonly hireRevenuePence: number;
  readonly otherOperatingRevenuePence: number;
  readonly directCostPence: number;
  readonly depreciationPence: number;
  readonly dailyFleetFinanceCostPence: number;
  readonly allocatedSharedCostPence: number;
  readonly financeOriginationPence: number;
  readonly contributionPence: number;
  readonly contributionPerHireDayPence: number | null;
  readonly directCostPerHireDayPence: number | null;
  readonly fleetCostPerActiveDayPence: number | null;
}
const ratio = (a: number, b: number) => (b === 0 ? null : a / b);
/** Exact pooled shared cost allocation by gross active vehicle-minutes, with largest-remainder rounding. */
export function unitEconomics(
  world: World,
  journal: readonly LedgerPostedEvent[],
  times: Readonly<Record<string, ClassTime>>,
  fixedCosts: readonly FixedCostsChargedEvent[] = [],
) {
  const issues: string[] = [];
  const vehicleClass = new Map(world.vehicles.map((v) => [v.id, v.vehicleClass]));
  const rows = new Map(
    Object.entries(times).map(([name, time]) => [
      name,
      {
        vehicleClass: name,
        ...time,
        hireRevenuePence: 0,
        otherOperatingRevenuePence: 0,
        directCostPence: 0,
        depreciationPence: 0,
        dailyFleetFinanceCostPence: 0,
        financeOriginationPence: 0,
        allocatedSharedCostPence: 0,
      },
    ]),
  );
  let shared = 0;
  for (const e of journal) {
    const direct =
      e.accountCode === 'operating_expense' &&
      [
        'vendor.serviceCompleted',
        'fleet.transfer',
        'energy.completed',
        'notice.issued',
        'notice.lateFee',
        'notice.transferred',
      ].includes(e.originKind);
    const revenue = ['hire_income', 'fee_income', 'damage_recovery'].includes(e.accountCode);
    const depreciation =
      e.accountCode === 'fleet_valuation_loss' &&
      ['fleet.valuation', 'fleet.depreciation'].includes(e.originKind);
    const finance = e.accountCode === 'finance_expense';
    if (e.accountCode === 'operating_expense' && !direct) {
      shared += e.amount;
      continue;
    }
    if (!direct && !revenue && !depreciation && !finance) continue;
    const cls = e.vehicleId && vehicleClass.get(e.vehicleId);
    const row = cls && rows.get(cls);
    if (!row) {
      issues.push(`unit_economics_missing_vehicle:${e.id}`);
      continue;
    }
    if (e.accountCode === 'hire_income') row.hireRevenuePence += e.amount;
    else if (revenue) row.otherOperatingRevenuePence += e.amount;
    else if (direct) row.directCostPence += e.amount;
    else if (depreciation) row.depreciationPence += e.amount;
    else row.financeOriginationPence += e.amount;
  }
  const fixedJournal = journal
    .filter(
      (e) =>
        e.accountCode === 'operating_expense' &&
        ['costs.charged', 'costs.accrued'].includes(e.originKind),
    )
    .reduce((sum, e) => sum + e.amount, 0);
  if (fixedJournal !== fixedCosts.reduce((sum, e) => sum + e.amount, 0))
    issues.push('unit_economics_fixed_cost_reconciliation');
  for (const e of fixedCosts) {
    const lines = e.vehicleFinance;
    const seen = new Set<string>();
    if (
      !lines ||
      e.otherCost === undefined ||
      e.otherCost + lines.reduce((sum, l) => sum + l.amount, 0) !== e.amount
    ) {
      issues.push(`unit_economics_fixed_cost:${e.id}`);
      continue;
    }
    for (const line of lines) {
      const vehicle = world.vehicles.find((v) => v.id === line.vehicleId);
      const row = vehicle && rows.get(vehicle.vehicleClass);
      if (!vehicle || !row || seen.has(line.vehicleId) || line.amount !== vehicle.financePerDay) {
        issues.push(`unit_economics_finance_subject:${e.id}:${line.vehicleId}`);
        continue;
      }
      seen.add(line.vehicleId);
      row.dailyFleetFinanceCostPence += line.amount;
      shared -= line.amount;
    }
  }
  const activeMinutes = [...rows.values()].reduce((sum, r) => sum + r.activeMinutes, 0);
  if (
    shared < 0 ||
    !Number.isSafeInteger(shared) ||
    [...rows.values()].some(
      (r) =>
        !Number.isSafeInteger(r.activeMinutes) ||
        !Number.isSafeInteger(r.hireMinutes) ||
        r.activeMinutes < r.hireMinutes ||
        r.hireMinutes < 0,
    )
  )
    issues.push('unit_economics_invalid_denominator');
  if (
    activeMinutes > 0 &&
    shared >= 0 &&
    Number.isSafeInteger(shared) &&
    Number.isSafeInteger(activeMinutes) &&
    [...rows.values()].every((r) => Number.isSafeInteger(r.activeMinutes) && r.activeMinutes >= 0)
  ) {
    const denominator = BigInt(activeMinutes);
    const allocations = [...rows.values()]
      .map((row) => {
        const value = BigInt(shared) * BigInt(row.activeMinutes);
        row.allocatedSharedCostPence = Number(value / denominator);
        return { row, remainder: value % denominator };
      })
      .sort((a, b) =>
        a.remainder === b.remainder
          ? a.row.vehicleClass.localeCompare(b.row.vehicleClass)
          : a.remainder > b.remainder
            ? -1
            : 1,
      );
    const remaining =
      shared - allocations.reduce((sum, r) => sum + r.row.allocatedSharedCostPence, 0);
    for (const item of allocations.slice(0, remaining)) item.row.allocatedSharedCostPence++;
  }
  const classes: UnitEconomicsClass[] = [...rows.values()].map(
    ({ activeMinutes, hireMinutes, ...r }) => {
      const activeVehicleDays = activeMinutes / MINUTES_PER_DAY;
      const realizedHireDays = hireMinutes / MINUTES_PER_DAY;
      const contributionPence =
        r.hireRevenuePence + r.otherOperatingRevenuePence - r.directCostPence;
      return {
        ...r,
        activeVehicleDays,
        realizedHireDays,
        contributionPence,
        contributionPerHireDayPence: ratio(contributionPence, realizedHireDays),
        directCostPerHireDayPence: ratio(r.directCostPence, realizedHireDays),
        fleetCostPerActiveDayPence: ratio(
          r.directCostPence +
            r.depreciationPence +
            r.dailyFleetFinanceCostPence +
            r.allocatedSharedCostPence,
          activeVehicleDays,
        ),
      };
    },
  );
  const sum = (
    field: keyof Pick<
      UnitEconomicsClass,
      | 'contributionPence'
      | 'directCostPence'
      | 'depreciationPence'
      | 'dailyFleetFinanceCostPence'
      | 'financeOriginationPence'
      | 'realizedHireDays'
      | 'hireRevenuePence'
      | 'otherOperatingRevenuePence'
    >,
  ) => classes.reduce((total, r) => total + r[field], 0);
  return {
    issues,
    classes,
    contributionPence: sum('contributionPence'),
    hireRevenuePence: sum('hireRevenuePence'),
    otherOperatingRevenuePence: sum('otherOperatingRevenuePence'),
    directCostPence: sum('directCostPence'),
    depreciationPence: sum('depreciationPence'),
    dailyFleetFinanceCostPence: sum('dailyFleetFinanceCostPence'),
    financeOriginationPence: sum('financeOriginationPence'),
    sharedCostPence: shared,
    unallocatedSharedCostPence: activeMinutes === 0 ? shared : 0,
    totalFleetCostPence:
      sum('directCostPence') +
      sum('depreciationPence') +
      sum('dailyFleetFinanceCostPence') +
      shared,
    activeVehicleDays: activeMinutes / MINUTES_PER_DAY,
    realizedRentalDays: sum('realizedHireDays'),
  };
}

/** A fixed charge must include every non-disposed asset at its contracted daily finance cost. */
export function fixedCostFindings(initial: World, events: readonly BenchEvent[]): string[] {
  const issues: string[] = [];
  const active = new Map(
    initial.vehicles.filter((v) => v.status !== 'sold').map((v) => [v.id, v.financePerDay]),
  );
  const days = new Set<number>();
  const overhead = initial.operator.insurancePremiumPerDay + initial.operator.storagePerDay;
  for (const e of events) {
    if (e.kind === 'vehicle.acquired') active.set(e.vehicle.id, e.vehicle.financePerDay);
    else if (e.kind === 'vehicle.status.changed' && e.to === 'sold') active.delete(e.vehicleId);
    else if (e.kind === 'costs.charged') {
      const lines = e.vehicleFinance ?? [];
      if (
        days.has(e.day) ||
        e.day !== Math.floor(e.at / MINUTES_PER_DAY) ||
        e.otherCost !== overhead ||
        lines.length !== active.size ||
        new Set(lines.map((l) => l.vehicleId)).size !== active.size ||
        lines.some((l) => active.get(l.vehicleId) !== l.amount) ||
        e.amount !== overhead + [...active.values()].reduce((sum, n) => sum + n, 0)
      )
        issues.push(`fixed_cost_attribution:${e.id}`);
      days.add(e.day);
    }
  }
  return issues;
}
