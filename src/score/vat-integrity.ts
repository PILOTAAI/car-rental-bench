import type { BenchEvent } from '../sim/events.js';
import { canonicalise } from '../sim/events.js';
import type { World } from '../sim/types.js';

/** Independently fold tax events to contract balances and actual return obligations. */
export function vatFindings(world: World, events: readonly BenchEvent[]): string[] {
  const issues: string[] = [];
  const taxEvents = events.filter(
    (e) => e.kind === 'vat.movement' || e.kind === 'vat.filed' || e.kind === 'vat.settled',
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
      filedAt: number | null;
      settledAt: number | null;
      settledAmount: number | null;
    }
  >();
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
        const end = (index + 1) * 43200;
        const p = periods.get(id) ?? {
          id,
          periodEnd: end,
          dueAt: end + 10080,
          outputTax: 0,
          creditTax: 0,
          filedAt: null,
          settledAt: null,
          settledAmount: null,
        };
        if (p.filedAt !== null) issues.push(`vat_closed_period:${event.id}`);
        if (event.movement === 'capture') p.outputTax += event.tax;
        else p.creditTax += event.tax;
        periods.set(id, p);
      }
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
          event.creditTax !== p.creditTax
        )
          issues.push(`vat_filing:${event.id}`);
        p.filedAt = event.at;
      } else {
        if (
          p.filedAt === null ||
          p.filedAt > event.at ||
          p.settledAt !== null ||
          event.amount !== p.outputTax - p.creditTax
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
  if (canonicalise([...periods.values()]) !== canonicalise(world.vatReturns))
    issues.push('vat_period_reconciliation');
  const balance = [...periods.values()].reduce(
    (sum, p) => sum + p.outputTax - p.creditTax - (p.settledAmount ?? 0),
    0,
  );
  if (balance !== world.operator.vatPosition) issues.push('vat_position_reconciliation');
  return issues;
}
