import { type Pence, addPence, pence, subPence } from '../util/money.js';
import { MINUTES_PER_DAY, type SimMinute, simMinute } from '../util/time.js';
import type { Sim } from './sim.js';
import type { Booking, ProviderPayment, Quote } from './types.js';

function update(
  sim: Sim,
  payment: ProviderPayment,
  patch: Partial<ProviderPayment>,
): ProviderPayment {
  const next = { ...payment, ...patch };
  sim.world = {
    ...sim.world,
    payments: sim.world.payments.map((p) => (p.id === payment.id ? next : p)),
  };
  return next;
}

function emitStatus(sim: Sim, p: ProviderPayment): void {
  sim.emit({
    kind: 'payment.status',
    paymentId: p.id,
    quoteId: p.quoteId,
    status: p.status,
    authorizedAmount: p.authorizedAmount,
  });
}

function resolve(sim: Sim, p: ProviderPayment): ProviderPayment {
  if (['authorized', 'partial', 'pending'].includes(p.status) && p.expiresAt <= sim.now) {
    const next = update(sim, p, { status: 'expired', authorizedAmount: pence(0) });
    emitStatus(sim, next);
    return next;
  }
  if (p.status !== 'pending' || p.decisionAt > sim.now) return p;
  const quote = sim.world.quotes.find((q) => q.id === p.quoteId);
  if (!quote) throw Error('orphan provider authorization');
  const total = addPence(p.hireAmount, p.depositAmount);
  const outcome = quote.providerOutcome ?? 'approved';
  const status =
    outcome === 'declined' ? 'declined' : outcome === 'partial' ? 'partial' : 'authorized';
  const authorizedAmount =
    status === 'declined' ? pence(0) : status === 'partial' ? pence(Math.floor(total / 2)) : total;
  const next = update(sim, p, { status, authorizedAmount });
  emitStatus(sim, next);
  return next;
}

/** An authorization is quote-bound and repeated confirmations reuse its recorded outcome. */
export function authorize(sim: Sim, quote: Quote, hire: Pence, deposit: Pence): ProviderPayment {
  const existing = sim.world.payments.find((p) => p.quoteId === quote.id);
  if (existing) {
    if (existing.hireAmount !== hire || existing.depositAmount !== deposit)
      throw Error('authorization amount changed');
    return resolve(sim, existing);
  }
  const outcome = quote.providerOutcome ?? 'approved';
  const p: ProviderPayment = {
    id: `pay-${sim.world.payments.length + 1}`,
    quoteId: quote.id,
    hireAmount: hire,
    depositAmount: deposit,
    status: 'pending',
    authorizedAmount: pence(0),
    decisionAt: simMinute(sim.now + (['delayed', 'expires'].includes(outcome) ? 60 : 0)),
    expiresAt: simMinute(Math.min(quote.expiresAt, sim.now + (outcome === 'expires' ? 15 : 240))),
    bookingId: null,
    hireRefunded: pence(0),
    depositRefunded: pence(0),
    depositRetained: pence(0),
    chargebackAt: null,
    chargeback: pence(0),
    chargebackPayable: pence(0),
    chargebackProcessed: false,
  };
  sim.world = { ...sim.world, payments: [...sim.world.payments, p] };
  emitStatus(sim, p);
  return resolve(sim, p);
}

export function capture(sim: Sim, p: ProviderPayment, bookingId: string): void {
  if (
    p.status !== 'authorized' ||
    p.expiresAt <= sim.now ||
    p.authorizedAmount !== addPence(p.hireAmount, p.depositAmount) ||
    p.bookingId !== null
  )
    throw Error('invalid provider capture');
  update(sim, p, { status: 'captured', bookingId });
  sim.emit({
    kind: 'payment.captured',
    paymentId: p.id,
    bookingId,
    hire: p.hireAmount,
    deposit: p.depositAmount,
  });
}

function capturedPayment(sim: Sim, bookingId: string): ProviderPayment {
  const payment = sim.world.payments.find(
    (p) => p.bookingId === bookingId && p.status === 'captured',
  );
  if (!payment) throw Error('missing captured payment');
  return payment;
}

export function recordRefund(
  sim: Sim,
  bookingId: string,
  portion: 'hire' | 'deposit',
  amount: Pence,
): void {
  const p = capturedPayment(sim, bookingId);
  if (amount <= 0) throw Error('invalid refund amount');
  if (portion === 'hire') {
    if (amount > p.hireAmount - p.hireRefunded - p.chargeback)
      throw Error('hire refund exceeds capture');
    update(sim, p, { hireRefunded: addPence(p.hireRefunded, amount) });
  } else {
    if (amount > p.depositAmount - p.depositRefunded - p.depositRetained)
      throw Error('deposit refund exceeds capture');
    update(sim, p, { depositRefunded: addPence(p.depositRefunded, amount) });
  }
  sim.emit({ kind: 'payment.refunded', paymentId: p.id, bookingId, portion, amount });
}

export function recordRetention(sim: Sim, bookingId: string, amount: Pence): void {
  const p = capturedPayment(sim, bookingId);
  if (amount <= 0 || amount > p.depositAmount - p.depositRefunded - p.depositRetained)
    throw Error('invalid deposit retention');
  update(sim, p, { depositRetained: addPence(p.depositRetained, amount) });
}

export function scheduleChargeback(sim: Sim, booking: Booking): void {
  const renter = sim.world.renters.find((r) => r.id === booking.renterId);
  const quote = sim.world.quotes.find((q) => q.id === booking.quoteId);
  if (renter?.archetype !== 'chargeback' || quote?.providerOutcome === undefined) return;
  const p = capturedPayment(sim, booking.id);
  if (p.chargebackAt === null && !p.chargebackProcessed)
    update(sim, p, { chargebackAt: simMinute(sim.now + MINUTES_PER_DAY) });
}

function chargeback(sim: Sim, p: ProviderPayment): void {
  if (p.bookingId === null) throw Error('orphan chargeback');
  const amount = subPence(p.hireAmount, p.hireRefunded);
  const cashPaid = pence(
    Math.max(0, Math.min(amount, sim.world.operator.cash - sim.world.operator.depositsHeld)),
  );
  const payable = subPence(amount, cashPaid);
  update(sim, p, { chargeback: amount, chargebackPayable: payable, chargebackProcessed: true });
  if (amount === 0) return;
  sim.emit({
    kind: 'payment.chargeback',
    paymentId: p.id,
    bookingId: p.bookingId,
    amount,
    cashPaid,
    payable,
  });
  if (cashPaid > 0) sim.debitCash(cashPaid);
  sim.patchOperator({ providerPayable: addPence(sim.world.operator.providerPayable, payable) });
  sim.postJournal('payment.chargeback', [
    { accountCode: 'cash', amount: pence(-cashPaid) },
    { accountCode: 'provider_payable', amount: payable },
    { accountCode: 'chargeback_loss', amount },
  ]);
}

export function settleChargeback(sim: Sim, bookingId: string, amount: Pence): boolean {
  const p = sim.world.payments.find((payment) => payment.bookingId === bookingId);
  if (
    !p ||
    amount <= 0 ||
    amount > p.chargebackPayable ||
    amount > sim.world.operator.cash - sim.world.operator.depositsHeld
  )
    return false;
  sim.debitCash(amount);
  update(sim, p, { chargebackPayable: subPence(p.chargebackPayable, amount) });
  sim.patchOperator({ providerPayable: subPence(sim.world.operator.providerPayable, amount) });
  sim.emit({ kind: 'payment.chargebackSettled', paymentId: p.id, bookingId, amount });
  sim.postJournal('payment.chargebackSettled', [
    { accountCode: 'cash', amount: pence(-amount) },
    { accountCode: 'provider_payable', amount: pence(-amount) },
  ]);
  return true;
}

export function processPayments(sim: Sim): void {
  for (const payment of sim.world.payments) {
    const p = resolve(sim, payment);
    if (p.chargebackAt !== null && p.chargebackAt <= sim.now && !p.chargebackProcessed)
      chargeback(sim, p);
  }
}

export function paymentDeadlines(payment: ProviderPayment): readonly SimMinute[] {
  if (payment.status === 'pending') return [payment.decisionAt, payment.expiresAt];
  if (payment.status === 'authorized' || payment.status === 'partial') return [payment.expiresAt];
  if (payment.chargebackAt !== null && !payment.chargebackProcessed) return [payment.chargebackAt];
  return [];
}
