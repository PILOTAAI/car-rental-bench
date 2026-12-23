import type { BenchEvent } from '../sim/events.js';
import { canonicalise, eventsOfKind } from '../sim/events.js';
import type { World } from '../sim/types.js';

/** Independently fold tax events to contract balances and actual return obligations. */
export function vatFindings(world: World, events: readonly BenchEvent[]): string[] {
  const issues: string[] = [];
  const taxEvents = events.filter(
    (e) =>
      e.kind === 'vat.movement' ||
      e.kind === 'vat.vendorInput' ||
      e.kind === 'vat.filed' ||
      e.kind === 'vat.settled',
  );
  if (world.taxProfile === 'none') {
    return taxEvents.length ||
      world.vatReturns.length ||
      world.operator.vatPosition ||
      world.bookings.some((b) => b.vatDeferred)
      ? ['vat_disabled_activity']
      : [];
  }
  const bookings = new Map<
    string,
    { gross: number; tax: number; captured: number; credited: number }
  >();
  const periods = new Map<
    string,
    {
      id: string;
      periodEnd: number;
      dueAt: number;
      outputTax: number;
      creditTax: number;
      inputTax?: number;
      filedAt: number | null;
      settledAt: number | null;
      settledAmount: number | null;
    }
  >();
  const inputEnabled = world.taxProfile === 'vendor-input-vat';
  const inputOrders = new Set<string>();
  const receipts = eventsOfKind(events, 'vendor.completed');
  const postings = eventsOfKind(events, 'ledger.posted');
  function periodFor(index: number) {
    const id = `vat-${index}`;
    const end = (index + 1) * 43200;
    const period = periods.get(id) ?? {
      id,
      periodEnd: end,
      dueAt: end + 10080,
      outputTax: 0,
      creditTax: 0,
      ...(inputEnabled ? { inputTax: 0 } : {}),
      filedAt: null,
      settledAt: null,
      settledAmount: null,
    };
    periods.set(id, period);
    return period;
  }
  for (const event of taxEvents) {
    if (event.kind === 'vat.movement') {
      const index = Math.floor(event.at / 43200);
      const id = `vat-${index}`;
      const b = bookings.get(event.bookingId) ?? { gross: 0, tax: 0, captured: 0, credited: 0 };
      if (
        !world.bookings.some((row) => row.id === event.bookingId) ||
        event.periodId !== id ||
        !Number.isSafeInteger(event.gross) ||
        event.gross <= 0 ||
        !Number.isSafeInteger(event.tax) ||
        event.tax < 0
      ) {
        issues.push(`vat_movement:${event.id}`);
        continue;
      }
      if (event.movement === 'capture') {
        if (event.tax !== Math.floor((event.gross + 3) / 6))
          issues.push(`vat_capture_tax:${event.id}`);
        b.gross += event.gross;
        b.tax += event.tax;
        b.captured += event.gross;
      } else {
        if (event.gross > b.gross || event.tax !== Math.round((b.tax * event.gross) / b.gross))
          issues.push(`vat_allocated_tax:${event.id}`);
        b.gross -= event.gross;
        b.tax -= event.tax;
        if (event.movement === 'credit') b.credited += event.gross;
      }
      bookings.set(event.bookingId, b);
      if (event.movement !== 'recognition') {
        const p = periodFor(index);
        if (p.filedAt !== null) issues.push(`vat_closed_period:${event.id}`);
        if (event.movement === 'capture') p.outputTax += event.tax;
        else p.creditTax += event.tax;
      }
    } else if (event.kind === 'vat.vendorInput') {
      const index = Math.floor(event.at / 43200);
      const order = world.serviceOrders.find((o) => o.id === event.orderId);
      const matching = receipts.filter((r) => r.orderId === event.orderId);
      const receipt = matching[0];
      if (
        !inputEnabled ||
        !order ||
        order.kind !== 'service' ||
        order.status !== 'completed' ||
        inputOrders.has(order.id) ||
        matching.length !== 1 ||
        !receipt ||
        receipt.at !== event.at ||
        receipt.vehicleId !== order.vehicleId ||
        receipt.serviceKind !== 'service' ||
        receipt.cost !== order.cost ||
        order.completedAt !== event.at ||
        event.gross !== order.cost ||
        event.tax !== Math.floor((event.gross + 3) / 6) ||
        event.periodId !== `vat-${index}`
      ) {
        issues.push(`vat_input_receipt:${event.id}`);
        continue;
      }
      inputOrders.add(order.id);
      const p = periodFor(index);
      if (p.filedAt !== null || p.inputTax === undefined)
        issues.push(`vat_input_period:${event.id}`);
      p.inputTax = (p.inputTax ?? 0) + event.tax;
      const journal = postings.filter(
        (line) =>
          line.originKind === 'vendor.serviceCompleted' &&
          line.vehicleId === order.vehicleId &&
          line.at === event.at,
      );
      const expense = journal.filter((line) => line.accountCode === 'operating_expense');
      const tax = journal.filter((line) => line.accountCode === 'vat_payable');
      const counter = journal.filter(
        (line) =>
          line.accountCode ===
          (order.paymentTerms === 'prepaid' ? 'vendor_prepayments' : 'vendor_payable'),
      );
      if (
        expense.length !== 1 ||
        expense[0]?.amount !== event.gross - event.tax ||
        tax.length !== 1 ||
        tax[0]?.amount !== -event.tax ||
        counter.length !== 1 ||
        counter[0]?.amount !== (order.paymentTerms === 'prepaid' ? -event.gross : event.gross) ||
        new Set(journal.map((line) => line.transactionId)).size !== 1
      )
        issues.push(`vat_input_journal:${event.id}`);
    } else {
      const p = periods.get(event.periodId);
      if (!p) {
        issues.push(`vat_unknown_period:${event.id}`);
        continue;
      }
      if (event.kind === 'vat.filed') {
        if (
          p.filedAt !== null ||
          event.at < p.periodEnd ||
          event.outputTax !== p.outputTax ||
          event.creditTax !== p.creditTax ||
          event.inputTax !== p.inputTax
        )
          issues.push(`vat_filing:${event.id}`);
        p.filedAt = event.at;
      } else {
        if (
          p.filedAt === null ||
          p.filedAt > event.at ||
          p.settledAt !== null ||
          event.amount !== p.outputTax - p.creditTax - (p.inputTax ?? 0)
        )
          issues.push(`vat_settlement:${event.id}`);
        p.settledAt = event.at;
        p.settledAmount = event.amount;
      }
    }
  }
  for (const b of world.bookings) {
    const fold = bookings.get(b.id);
    if (
      !fold ||
      fold.captured !== b.hirePaid ||
      fold.credited !== b.refundDue ||
      fold.gross !== b.deferredHire ||
      fold.tax !== (b.vatDeferred ?? 0) ||
      fold.tax < 0 ||
      fold.tax > fold.gross
    )
      issues.push(`vat_booking_balance:${b.id}`);
  }
  if (inputEnabled)
    for (const order of world.serviceOrders) {
      if (order.kind === 'service' && order.status === 'completed' && !inputOrders.has(order.id))
        issues.push(`vat_input_missing:${order.id}`);
    }
  if (canonicalise([...periods.values()]) !== canonicalise(world.vatReturns))
    issues.push('vat_period_reconciliation');
  const balance = [...periods.values()].reduce(
    (sum, p) => sum + p.outputTax - p.creditTax - (p.inputTax ?? 0) - (p.settledAmount ?? 0),
    0,
  );
  if (balance !== world.operator.vatPosition) issues.push('vat_position_reconciliation');
  return issues;
}
