import { realizableVehicleValue } from '../economy/index.js';
import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import type { World } from '../sim/types.js';
import { MINUTES_PER_DAY } from '../util/time.js';

export function fleetRotation(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
  end: number,
) {
  const issues: string[] = [];
  const journal = eventsOfKind(events, 'ledger.posted');
  const sales = eventsOfKind(events, 'vehicle.sold');
  const losses = eventsOfKind(events, 'vehicle.lost');
  const repossessions = eventsOfKind(events, 'finance.repossessed');
  const disposals = eventsOfKind(events, 'vehicle.status.changed').filter((e) => e.to === 'sold');
  const acquisitions = eventsOfKind(events, 'vehicle.acquired');
  const assets = [...initial.vehicles, ...acquisitions.map((e) => e.vehicle)];
  const evidence: string[] = ['initial-state'];
  let depreciationPence = 0;
  let mileageConditionLossPence = 0;
  let valuationGainsPence = 0;
  let saleProceedsPence = 0;
  let disposalCarryingValuePence = 0;
  let writeOffCarryingValuePence = 0;
  let disposedHoldDays = 0;
  let ageMonths = 0;
  let heldDays = 0;
  let activeCount = 0;
  const relevant = journal.filter(
    (e) => e.accountCode === 'fleet_assets' || e.accountCode === 'fleet_disposal_income',
  );
  if (
    new Set(assets.map((v) => v.id)).size !== assets.length ||
    relevant.some((e) => !assets.some((v) => v.id === e.vehicleId))
  )
    issues.push('fleet_rotation_asset_identity');
  for (const asset of assets) {
    const atOpen = initial.vehicles.some((v) => v.id === asset.id);
    let carrying: number = atOpen ? realizableVehicleValue(asset) : 0;
    let removed = 0;
    let proceeds = 0;
    const sale = [...sales, ...repossessions].filter((e) => e.vehicleId === asset.id);
    const loss = losses.filter((e) => e.vehicleId === asset.id);
    const disposal = disposals.filter((e) => e.vehicleId === asset.id);
    for (const e of relevant.filter((e) => e.vehicleId === asset.id)) {
      evidence.push(e.id);
      if (e.accountCode === 'fleet_disposal_income') {
        const origin =
          sale[0]?.kind === 'finance.repossessed' ? 'finance.repossessed' : 'vehicle.sell';
        if (e.originKind !== origin || e.at !== sale[0]?.at || e.amount < 0)
          issues.push(`fleet_rotation_proceeds:${e.id}`);
        proceeds += e.amount;
        continue;
      }
      if (e.originKind === 'fleet.depreciation') {
        if (e.amount > 0) issues.push(`fleet_rotation_depreciation:${e.id}`);
        depreciationPence -= e.amount;
      } else if (e.originKind === 'fleet.valuation') {
        if (e.amount < 0) mileageConditionLossPence -= e.amount;
        else valuationGainsPence += e.amount;
      } else if (e.originKind === 'fleet.disposal') {
        if (e.amount !== -carrying || e.at !== disposal[0]?.at)
          issues.push(`fleet_rotation_disposal:${e.id}`);
        removed -= e.amount;
      } else if (
        e.originKind !== 'vehicle.acquired' ||
        atOpen ||
        e.amount !== realizableVehicleValue(asset)
      )
        issues.push(`fleet_rotation_origin:${e.id}`);
      carrying += e.amount;
      if (carrying < 0) issues.push(`fleet_rotation_negative:${e.id}`);
    }
    const last = final.vehicles.find((v) => v.id === asset.id);
    if (
      !last ||
      carrying !== realizableVehicleValue(last) ||
      !Number.isFinite(asset.ageMonthsAtAcquisition) ||
      asset.ageMonthsAtAcquisition < 0
    )
      issues.push(`fleet_rotation_close:${asset.id}`);
    if (disposal.length > 0) {
      const d = disposal[0];
      if (
        !d ||
        disposal.length !== 1 ||
        sale.length + loss.length !== 1 ||
        last?.status !== 'sold' ||
        d.at < asset.acquiredAt
      ) {
        issues.push(`fleet_rotation_disposition:${asset.id}`);
        continue;
      }
      evidence.push(d.id);
      disposedHoldDays += (d.at - asset.acquiredAt) / MINUTES_PER_DAY;
      if (sale[0]) {
        evidence.push(sale[0].id);
        if (
          sale[0].at !== d.at ||
          sale[0].proceeds !== proceeds ||
          Math.abs(proceeds - Math.round(0.92 * removed)) > 1
        )
          issues.push(`fleet_rotation_sale:${asset.id}`);
        saleProceedsPence += proceeds;
        disposalCarryingValuePence += removed;
      } else if (loss[0]) {
        evidence.push(loss[0].id);
        if (loss[0].at !== d.at || loss[0].realizableLoss !== removed || proceeds !== 0)
          issues.push(`fleet_rotation_writeoff:${asset.id}`);
        writeOffCarryingValuePence += removed;
      }
    } else {
      if (sale.length || loss.length || removed || proceeds || last?.status === 'sold')
        issues.push(`fleet_rotation_orphan:${asset.id}`);
      if (last && last.status !== 'sold') {
        activeCount++;
        const hold = (end - asset.acquiredAt) / MINUTES_PER_DAY;
        heldDays += hold;
        ageMonths += asset.ageMonthsAtAcquisition + hold / 30;
      }
    }
  }
  if (
    final.vehicles.length !== assets.length ||
    [...sales, ...repossessions].some((s) => !assets.some((v) => v.id === s.vehicleId)) ||
    losses.some((s) => !assets.some((v) => v.id === s.vehicleId))
  )
    issues.push('fleet_rotation_population');
  return {
    issues,
    evidence,
    depreciationPence,
    details: {
      calendarDepreciationPence: depreciationPence,
      mileageConditionLossPence,
      valuationGainsPence,
      sales: sales.length,
      ...(final.financeProfile ? { repossessions: repossessions.length } : {}),
      writeOffs: losses.length,
      saleProceedsPence,
      disposalCarryingValuePence,
      disposalGainLossPence: saleProceedsPence - disposalCarryingValuePence,
      writeOffCarryingValuePence,
      totalRealizedDispositionGainLossPence:
        saleProceedsPence - disposalCarryingValuePence - writeOffCarryingValuePence,
      meanDisposedHoldDays: disposals.length ? disposedHoldDays / disposals.length : null,
      meanClosingFleetAgeMonths: activeCount ? ageMonths / activeCount : null,
      meanClosingFleetHoldDays: activeCount ? heldDays / activeCount : null,
      acquiredUnits: acquisitions.length,
      closingUnits: activeCount,
    },
  };
}
