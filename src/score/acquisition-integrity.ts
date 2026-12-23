import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import type { World } from '../sim/types.js';
import { pence } from '../util/money.js';
import { MINUTES_PER_DAY } from '../util/time.js';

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
  const repoTransitions = new Set<string>();
  let committed = initial.acquisitions.reduce((sum, r) => sum + r.price + r.financeFee, 0);
  for (const event of events) {
    if (event.kind === 'vehicle.acquired') {
      const r = event.acquisition;
      const v = event.vehicle;
      const o = initial.capitalOffers.find((offer) => offer.id === r.offerId);
      const installmentSchedule =
        initial.financeProfile === 'installments' && r.terms === 'finance' && o
          ? [
              {
                dueAt: event.at + Math.floor(o.financeTermMinutes / 2),
                cumulativePrincipal: Math.floor(o.financePrincipal / 2),
              },
              { dueAt: event.at + o.financeTermMinutes, cumulativePrincipal: o.financePrincipal },
            ]
          : undefined;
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
        r.repossessedAt !== undefined ||
        !['cash', 'finance'].includes(r.terms) ||
        r.principal !== (r.terms === 'finance' ? o.financePrincipal : 0) ||
        r.financeFee !== (r.terms === 'finance' ? o.financeFee : 0) ||
        r.principalDueAt !== (r.terms === 'finance' ? event.at + o.financeTermMinutes : null) ||
        canonicalise(r.installments) !== canonicalise(installmentSchedule) ||
        canonicalise(r.lateFees) !== canonicalise(installmentSchedule ? [] : undefined)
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
    } else if (event.kind === 'finance.lateFeeAccrued') {
      const r = records.get(event.acquisitionId);
      const fee = event.fee;
      const terms = r?.installments ?? [];
      const idx = terms.findIndex((i) => i.dueAt === fee.installmentDueAt);
      const term = terms[idx];
      const previous = terms[idx - 1]?.cumulativePrincipal ?? 0;
      if (
        !r?.lateFees ||
        !term ||
        r.lateFees.some((f) => f.installmentDueAt === term.dueAt) ||
        event.at !== term.dueAt + 1 ||
        fee.assessedAt !== event.at ||
        fee.payableAt !== event.at + 3 * MINUTES_PER_DAY ||
        fee.paid !== 0 ||
        fee.amount <= 0 ||
        fee.amount !==
          Math.ceil((term.cumulativePrincipal - Math.max(previous, r.principalPaid)) / 100)
      )
        findings.push(`capital_late_fee:${event.id}`);
      else records.set(r.id, { ...r, lateFees: [...r.lateFees, fee] });
    } else if (event.kind === 'finance.lateFeePaid') {
      const r = records.get(event.acquisitionId);
      if (
        !r?.lateFees ||
        !Number.isSafeInteger(event.amount) ||
        event.amount <= 0 ||
        event.amount > r.lateFees.reduce((sum, f) => sum + f.amount - f.paid, 0)
      ) {
        findings.push(`capital_late_fee_payment:${event.id}`);
        continue;
      }
      let remaining: number = event.amount;
      const allocations: { installmentDueAt: number; amount: number }[] = [];
      const fees = r.lateFees.map((f) => {
        const paid = Math.min(f.amount - f.paid, remaining);
        remaining -= paid;
        if (paid > 0) allocations.push({ installmentDueAt: f.installmentDueAt, amount: paid });
        return { ...f, paid: pence(f.paid + paid) };
      });
      if (canonicalise(allocations) !== canonicalise(event.allocations))
        findings.push(`capital_late_fee_allocation:${event.id}`);
      records.set(r.id, { ...r, lateFees: fees });
    } else if (event.kind === 'finance.repossessed') {
      const r = records.get(event.acquisitionId);
      if (
        !r?.installments ||
        !r.lateFees ||
        r.principalDueAt === null ||
        event.at <= r.principalDueAt + 3 * MINUTES_PER_DAY ||
        r.repossessedAt !== undefined ||
        r.principalPaid >= r.principal ||
        r.vehicleId !== event.vehicleId ||
        !Number.isSafeInteger(event.proceeds) ||
        event.proceeds < 0
      ) {
        findings.push(`capital_repossession:${event.id}`);
        continue;
      }
      const principal = Math.min(event.proceeds, r.principal - r.principalPaid);
      let remaining = event.proceeds - principal;
      const allocations: { installmentDueAt: number; amount: number }[] = [];
      const fees = r.lateFees.map((f) => {
        const amount = Math.min(remaining, f.amount - f.paid);
        remaining -= amount;
        if (amount > 0) allocations.push({ installmentDueAt: f.installmentDueAt, amount });
        return { ...f, paid: pence(f.paid + amount) };
      });
      if (
        event.principalSettled !== principal ||
        event.surplus !== remaining ||
        canonicalise(event.feeAllocations) !== canonicalise(allocations)
      )
        findings.push(`capital_repossession_allocation:${event.id}`);
      records.set(r.id, {
        ...r,
        principalPaid: pence(r.principalPaid + principal),
        lateFees: fees,
        repossessedAt: event.at,
      });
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
      if (r?.repossessedAt === event.at && event.to === 'sold') repoTransitions.add(r.id);
      if (
        r &&
        event.to === 'sold' &&
        !losses.has(event.vehicleId) &&
        r.repossessedAt !== event.at &&
        (r.deliveredAt === null ||
          r.principalPaid < r.principal ||
          (r.lateFees ?? []).some((f) => f.paid < f.amount))
      )
        findings.push(`capital_title:${event.id}`);
    }
  }
  if (
    canonicalise([...records.values()]) !== canonicalise(final.acquisitions) ||
    final.financeProfile !== initial.financeProfile ||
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
  const repayments = eventsOfKind(events, 'finance.principalPaid');
  for (const r of records.values()) {
    for (const [idx, term] of (r.installments ?? []).entries()) {
      if (term.dueAt >= final.now) continue;
      const prior = r.installments?.[idx - 1]?.cumulativePrincipal ?? 0;
      const paid =
        (initial.acquisitions.find((a) => a.id === r.id)?.principalPaid ?? 0) +
        repayments
          .filter((e) => e.acquisitionId === r.id && e.at <= term.dueAt)
          .reduce((sum, e) => sum + e.amount, 0);
      const amount = Math.max(
        0,
        Math.ceil((term.cumulativePrincipal - Math.max(prior, paid)) / 100),
      );
      const fee = r.lateFees?.find((f) => f.installmentDueAt === term.dueAt);
      if ((fee?.amount ?? 0) !== amount)
        findings.push(`capital_late_fee_missing:${r.id}:${term.dueAt}`);
    }
    const v = final.vehicles.find((x) => x.id === r.vehicleId);
    if (
      !v ||
      (r.deliveredAt === null) !== (v.status === 'pending_delivery') ||
      (r.deliveredAt === null && r.deliveryAt <= final.now) ||
      (r.repossessedAt !== undefined && (!repoTransitions.has(r.id) || v.status !== 'sold'))
    )
      findings.push(`capital_delivery_state:${r.id}`);
  }
  const journal = eventsOfKind(events, 'ledger.posted');
  const acquisitions = eventsOfKind(events, 'vehicle.acquired');
  const accruedFees = eventsOfKind(events, 'finance.lateFeeAccrued').reduce(
    (sum, e) => sum + e.fee.amount,
    0,
  );
  const paidFees = eventsOfKind(events, 'finance.lateFeePaid').reduce(
    (sum, e) => sum + e.amount,
    0,
  );
  const repossessions = eventsOfKind(events, 'finance.repossessed');
  for (const repo of repossessions) {
    const lines = journal.filter(
      (e) =>
        e.originKind === 'finance.repossessed' &&
        e.vehicleId === repo.vehicleId &&
        e.at === repo.at,
    );
    const expected = {
      fleet_disposal_income: repo.proceeds,
      loan_principal: -repo.principalSettled,
      finance_late_payable: -repo.feeAllocations.reduce((sum, f) => sum + f.amount, 0),
      cash: repo.surplus,
    };
    const entries = Object.entries(expected).filter(([, amount]) => amount !== 0);
    if (
      lines.length !== entries.length ||
      new Set(lines.map((e) => e.accountCode)).size !== entries.length ||
      new Set(lines.map((e) => e.transactionId)).size !== 1 ||
      entries.some(
        ([account, amount]) => lines.find((e) => e.accountCode === account)?.amount !== amount,
      )
    )
      findings.push(`capital_repossession_journal:${repo.id}`);
  }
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
      -repayments.reduce((total, e) => total + e.amount, 0) ||
    sum('finance.lateFeeAccrued', 'finance_expense') !== accruedFees ||
    sum('finance.lateFeeAccrued', 'finance_late_payable') !== accruedFees ||
    sum('finance.lateFeePaid', 'cash') !== -paidFees ||
    sum('finance.lateFeePaid', 'finance_late_payable') !== -paidFees
  )
    findings.push('capital_journal_reconciliation');
  return findings;
}
