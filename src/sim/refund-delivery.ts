import { type Pence, addPence, pence } from '../util/money.js';
import { simMinute } from '../util/time.js';
import { recordRefund } from './payments.js';
import type { Sim } from './sim.js';
import type { RefundTransfer, World } from './types.js';

export function pendingRefundAmount(world: World, bookingId?: string): Pence {
  return pence(
    (world.refundTransfers ?? [])
      .filter(
        (t) => t.status === 'pending' && (bookingId === undefined || t.bookingId === bookingId),
      )
      .reduce((sum, t) => sum + t.amount, 0),
  );
}
function availableCapture(world: World, bookingId: string): number {
  return world.payments
    .filter((p) => p.status === 'captured' && p.bookingId === bookingId)
    .reduce((sum, p) => sum + p.hireAmount - p.hireRefunded - p.chargeback, 0);
}
/** Prefunding reserves unrestricted cash and provider capture capacity until the delivery decision. */
export function submitHireRefund(
  sim: Sim,
  bookingId: string,
  amount: Pence,
): RefundTransfer | null {
  const booking = sim.booking(bookingId);
  const profile = sim.world.refundDeliveryProfile;
  const transfers = sim.world.refundTransfers;
  const pending = pendingRefundAmount(sim.world, bookingId);
  if (
    !profile ||
    !transfers ||
    !booking ||
    booking.status !== 'cancelled' ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    amount > booking.refundDue - booking.refunded - pending ||
    amount > availableCapture(sim.world, bookingId) - pending ||
    amount > sim.world.operator.cash - sim.world.operator.depositsHeld
  )
    return null;
  const transfer: RefundTransfer = {
    id: `refund-transfer-${transfers.length + 1}`,
    bookingId,
    amount,
    submittedAt: sim.now,
    deliveryAt: simMinute(sim.now + 60),
    plannedOutcome:
      profile === 'scripted' && !transfers.some((t) => t.bookingId === bookingId)
        ? 'declined'
        : 'approved',
    status: 'pending',
    resolvedAt: null,
    failureReason: null,
  };
  sim.world = { ...sim.world, refundTransfers: [...transfers, transfer] };
  sim.emit({ kind: 'refund.transferSubmitted', transfer });
  sim.debitCash(amount);
  sim.postJournal('refund.prefunded', [
    { accountCode: 'cash', amount: pence(-amount) },
    { accountCode: 'refunds_in_transit', amount },
  ]);
  return transfer;
}
/** Resolve at the frozen provider clock; an intervening chargeback can invalidate a submitted refund. */
export function processRefundTransfers(sim: Sim): void {
  for (const t of sim.world.refundTransfers ?? []) {
    if (t.status !== 'pending' || t.deliveryAt > sim.now) continue;
    const booking = sim.booking(t.bookingId);
    if (!booking) throw Error('orphan pending refund');
    const failureReason =
      t.plannedOutcome === 'declined'
        ? 'scripted_decline'
        : booking.status !== 'cancelled' ||
            t.amount > booking.refundDue - booking.refunded ||
            t.amount > availableCapture(sim.world, t.bookingId)
          ? 'capture_unavailable'
          : null;
    if (failureReason) {
      sim.creditCash(t.amount);
      sim.postJournal('refund.deliveryFailed', [
        { accountCode: 'cash', amount: t.amount },
        { accountCode: 'refunds_in_transit', amount: pence(-t.amount) },
      ]);
    } else {
      recordRefund(sim, t.bookingId, 'hire', t.amount, t.id);
      sim.emit({
        kind: 'refund.issued',
        bookingId: t.bookingId,
        amount: t.amount,
        transferId: t.id,
      });
      sim.updateBooking(t.bookingId, { refunded: addPence(booking.refunded, t.amount) });
      sim.postJournal('refund.issued', [
        { accountCode: 'refunds_in_transit', amount: pence(-t.amount) },
        { accountCode: 'refunds_payable', amount: pence(-t.amount) },
      ]);
    }
    const status = failureReason ? 'failed' : 'settled';
    sim.world = {
      ...sim.world,
      refundTransfers: (sim.world.refundTransfers ?? []).map((row) =>
        row.id === t.id ? { ...row, status, resolvedAt: sim.now, failureReason } : row,
      ),
    };
    sim.emit({ kind: 'refund.transferResolved', transferId: t.id, status, failureReason });
  }
}
