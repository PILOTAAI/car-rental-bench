import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import type { World } from '../sim/types.js';
import { pence } from '../util/money.js';

/** Independently fold purchase, delivery and repayment evidence against immutable seller offers. */
export function acquisitionFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const findings: string[] = [];
  const records = new Map(initial.acquisitions.map((r) => [r.id, r]));
  const vehicles = new Set(initial.vehicles.map((v) => v.id));
  const used = new Set(initial.acquisitions.map((r) => r.offerId));
  const deliveryTransitions = new Set<string>();
  const losses = new Set<string>();
  let committed = initial.acquisitions.reduce((sum, r) => sum + r.price + r.financeFee, 0);
  for (const event of events) {
    if (event.kind === 'vehicle.acquired') {
      const r = event.acquisition;
      const v = event.vehicle;
      const o = initial.capitalOffers.find((offer) => offer.id === r.offerId);
      if (
        !o ||
        records.has(r.id) ||
        used.has(r.offerId) ||
        vehicles.has(v.id) ||
        r.vehicleId !== v.id ||
        r.acquiredAt !== event.at ||
        v.acquiredAt !== event.at ||
        event.at >= o.expiresAt ||
        r.price !== o.price ||
        v.vehicleClass !== o.vehicleClass ||
        v.residualValue !== o.price ||
        v.condition !== 100 ||
        v.status !== 'pending_delivery' ||
        r.deliveryAt !== event.at + o.deliveryMinutes ||
        r.deliveredAt !== null ||
        r.principalPaid !== 0 ||
        !['cash', 'finance'].includes(r.terms) ||
        r.principal !== (r.terms === 'finance' ? o.financePrincipal : 0) ||
        r.financeFee !== (r.terms === 'finance' ? o.financeFee : 0) ||
        r.principalDueAt !== (r.terms === 'finance' ? event.at + o.financeTermMinutes : null)
      )
        findings.push(`capital_offer_mismatch:${r.id}`);
      committed += r.price + r.financeFee;
      if (committed > initial.capitalBudget) findings.push(`capital_budget:${r.id}`);
      records.set(r.id, r);
      used.add(r.offerId);
      vehicles.add(v.id);
    } else if (event.kind === 'vehicle.delivered') {
      const r = records.get(event.acquisitionId);
      if (
        !r ||
        r.vehicleId !== event.vehicleId ||
        r.deliveredAt !== null ||
        event.at !== r.deliveryAt ||
        !deliveryTransitions.has(r.vehicleId)
      )
        findings.push(`capital_delivery:${event.id}`);
      else records.set(r.id, { ...r, deliveredAt: event.at });
    } else if (event.kind === 'finance.principalPaid') {
      const r = records.get(event.acquisitionId);
      if (
        !r ||
        !Number.isSafeInteger(event.amount) ||
        event.amount <= 0 ||
        event.amount > r.principal - r.principalPaid
      )
        findings.push(`capital_repayment:${event.id}`);
      else records.set(r.id, { ...r, principalPaid: pence(r.principalPaid + event.amount) });
    } else if (event.kind === 'vehicle.lost') losses.add(event.vehicleId);
    else if (event.kind === 'vehicle.status.changed') {
      const r = [...records.values()].find((a) => a.vehicleId === event.vehicleId);
      if (r && (r.deliveredAt === null || event.from === 'pending_delivery')) {
        if (
          event.from === 'pending_delivery' &&
          event.to === 'available' &&
          event.at === r.deliveryAt &&
          !deliveryTransitions.has(r.vehicleId)
        )
          deliveryTransitions.add(r.vehicleId);
        else findings.push(`capital_premature_transition:${event.id}`);
      }
      if (
        r &&
        event.to === 'sold' &&
        !losses.has(event.vehicleId) &&
        (r.deliveredAt === null || r.principalPaid < r.principal)
      )
        findings.push(`capital_title:${event.id}`);
    }
  }
  if (
    canonicalise([...records.values()]) !== canonicalise(final.acquisitions) ||
    final.capitalBudget !== initial.capitalBudget ||
    canonicalise(final.capitalOffers) !== canonicalise(initial.capitalOffers)
  )
    findings.push('capital_state_reconciliation');
  if (
    final.vehicles.length !== vehicles.size ||
    new Set(final.vehicles.map((v) => v.id)).size !== vehicles.size ||
    final.vehicles.some((v) => !vehicles.has(v.id))
  )
    findings.push('capital_inventory_reconciliation');
  for (const r of records.values()) {
    const v = final.vehicles.find((x) => x.id === r.vehicleId);
    if (
      !v ||
      (r.deliveredAt === null) !== (v.status === 'pending_delivery') ||
      (r.deliveredAt === null && r.deliveryAt <= final.now)
    )
      findings.push(`capital_delivery_state:${r.id}`);
  }
  const journal = eventsOfKind(events, 'ledger.posted');
  const acquisitions = eventsOfKind(events, 'vehicle.acquired');
  const repayments = eventsOfKind(events, 'finance.principalPaid');
  const sum = (origin: string, account: string) =>
    journal
      .filter((e) => e.originKind === origin && e.accountCode === account)
      .reduce((total, e) => total + e.amount, 0);
  if (
    sum('vehicle.acquired', 'fleet_assets') !==
      acquisitions.reduce((total, e) => total + e.acquisition.price, 0) ||
    sum('vehicle.acquired', 'cash') !==
      -acquisitions.reduce(
        (total, e) =>
          total + e.acquisition.price - e.acquisition.principal + e.acquisition.financeFee,
        0,
      ) ||
    sum('finance.principalPaid', 'cash') !==
      -repayments.reduce((total, e) => total + e.amount, 0) ||
    sum('vehicle.acquired', 'loan_principal') !==
      acquisitions.reduce((total, e) => total + e.acquisition.principal, 0) ||
    sum('vehicle.acquired', 'finance_expense') !==
      acquisitions.reduce((total, e) => total + e.acquisition.financeFee, 0) ||
    sum('finance.principalPaid', 'loan_principal') !==
      -repayments.reduce((total, e) => total + e.amount, 0)
  )
    findings.push('capital_journal_reconciliation');
  return findings;
}
