import { type Pence, pence, roundPence } from '../util/money.js';
import { MINUTES_PER_DAY, simMinute } from '../util/time.js';
import type { Sim } from './sim.js';
import type { Booking, VatReturn } from './types.js';

/** Synthetic gross-inclusive 20% output tax; refundable custody is excluded. */
export function vatOnGross(gross: Pence): Pence {
  return roundPence(gross / 6);
}
export function allocateTax(booking: Booking, gross: Pence): Pence {
  if (gross === 0 || booking.deferredHire === 0) return pence(0);
  return roundPence(((booking.vatDeferred ?? 0) * gross) / booking.deferredHire);
}
export function emptyPeriod(at: number, inputEnabled = false): VatReturn {
  const index = Math.floor(at / (30 * MINUTES_PER_DAY));
  const end = (index + 1) * 30 * MINUTES_PER_DAY;
  return {
    id: `vat-${index}`,
    periodEnd: simMinute(end),
    dueAt: simMinute(end + 7 * MINUTES_PER_DAY),
    outputTax: pence(0),
    creditTax: pence(0),
    ...(inputEnabled ? { inputTax: pence(0) } : {}),
    filedAt: null,
    settledAt: null,
    settledAmount: null,
  };
}
function replacePeriod(sim: Sim, period: VatReturn): void {
  const periods = sim.world.vatReturns;
  sim.world = {
    ...sim.world,
    vatReturns: periods.some((p) => p.id === period.id)
      ? periods.map((p) => (p.id === period.id ? period : p))
      : [...periods, period],
  };
}
export function recordVatMovement(
  sim: Sim,
  bookingId: string,
  movement: 'capture' | 'credit' | 'recognition',
  gross: Pence,
  tax: Pence,
): void {
  const current = emptyPeriod(sim.now, sim.world.taxProfile === 'vendor-input-vat');
  if (movement !== 'recognition') {
    const old = sim.world.vatReturns.find((p) => p.id === current.id) ?? current;
    if (old.filedAt !== null) throw Error('closed tax period');
    replacePeriod(sim, {
      ...old,
      outputTax: pence(old.outputTax + (movement === 'capture' ? tax : 0)),
      creditTax: pence(old.creditTax + (movement === 'credit' ? tax : 0)),
    });
    sim.patchOperator({
      vatPosition: pence(sim.world.operator.vatPosition + (movement === 'capture' ? tax : -tax)),
    });
  }
  sim.emit({ kind: 'vat.movement', movement, bookingId, gross, tax, periodId: current.id });
}
/** Synthetic eligible garage services are gross-inclusive; recognize input tax once at the completed receipt. */
export function recordVendorInputVat(sim: Sim, orderId: string, gross: Pence): Pence {
  const tax = vatOnGross(gross);
  const current = emptyPeriod(sim.now, true);
  const period = sim.world.vatReturns.find((p) => p.id === current.id) ?? current;
  if (
    sim.world.taxProfile !== 'vendor-input-vat' ||
    period.filedAt !== null ||
    period.inputTax === undefined
  )
    throw Error('invalid vendor input tax period');
  replacePeriod(sim, { ...period, inputTax: pence(period.inputTax + tax) });
  sim.patchOperator({ vatPosition: pence(sim.world.operator.vatPosition - tax) });
  sim.emit({ kind: 'vat.vendorInput', orderId, gross, tax, periodId: current.id });
  return tax;
}
export function fileVatReturn(
  sim: Sim,
  id: string,
  output: number,
  credit: number,
  input?: number,
): boolean {
  const period = sim.world.vatReturns.find((p) => p.id === id);
  if (
    sim.world.taxProfile === 'none' ||
    !period ||
    period.filedAt !== null ||
    sim.now < period.periodEnd ||
    output !== period.outputTax ||
    credit !== period.creditTax ||
    input !== period.inputTax
  )
    return false;
  replacePeriod(sim, { ...period, filedAt: sim.now });
  sim.emit({
    kind: 'vat.filed',
    periodId: id,
    outputTax: period.outputTax,
    creditTax: period.creditTax,
    ...(period.inputTax === undefined ? {} : { inputTax: period.inputTax }),
  });
  return true;
}
export function settleVatReturn(sim: Sim, id: string, amount: number): boolean {
  const period = sim.world.vatReturns.find((p) => p.id === id);
  if (
    sim.world.taxProfile === 'none' ||
    !period ||
    period.filedAt === null ||
    period.settledAt !== null ||
    amount !== period.outputTax - period.creditTax - (period.inputTax ?? 0) ||
    (amount > 0 && amount > sim.world.operator.cash - sim.world.operator.depositsHeld)
  )
    return false;
  const net = pence(amount);
  if (net > 0) sim.debitCash(net);
  else if (net < 0) sim.creditCash(pence(-net));
  sim.patchOperator({ vatPosition: pence(sim.world.operator.vatPosition - net) });
  sim.postJournal('vat.settled', [
    { accountCode: 'cash', amount: pence(-net) },
    { accountCode: 'vat_payable', amount: pence(-net) },
  ]);
  replacePeriod(sim, { ...period, settledAt: sim.now, settledAmount: net });
  sim.emit({ kind: 'vat.settled', periodId: id, amount: net });
  return true;
}
