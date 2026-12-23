import { type Pence, pence } from '../util/money.js';
import { streamRng } from '../util/rng.js';
import { MINUTES_PER_DAY, simMinute } from '../util/time.js';
import type { Sim } from './sim.js';
import type { Booking, RoadNotice } from './types.js';
export const NOTICE_LATE_FEE = pence(500);
/** Fixed synthetic policy tied to a completed hire; no real jurisdictional rules are implied. */
export function noticePlan(seed: number, booking: Booking): RoadNotice | null {
  if (
    booking.dispatchedAt === undefined ||
    booking.returnedAt === undefined ||
    booking.returnedAt <= booking.dispatchedAt
  )
    return null;
  const ordinal = Number(booking.id.slice(4));
  const rng = streamRng(seed * 100003 + ordinal, 'notices');
  const roll = rng.int(100);
  if (roll >= 40) return null;
  const kind = roll < 20 ? 'toll' : 'penalty';
  return {
    id: `notice-${booking.id}`,
    vehicleId: booking.vehicleId,
    kind,
    occurredAt: simMinute(Math.floor((booking.dispatchedAt + booking.returnedAt) / 2)),
    issuedAt: booking.returnedAt,
    dueAt: simMinute(booking.returnedAt + 3 * MINUTES_PER_DAY),
    principal: pence(kind === 'toll' ? rng.between(600, 1800) : rng.between(4500, 9000)),
    lateFee: pence(0),
    status: 'open',
    nomination: null,
    closedAt: null,
  };
}
function replace(sim: Sim, notice: RoadNotice) {
  sim.world = {
    ...sim.world,
    roadNotices: (sim.world.roadNotices ?? []).map((n) => (n.id === notice.id ? notice : n)),
  };
}
function accrue(sim: Sim, notice: RoadNotice, amount: Pence, origin: string) {
  sim.patchOperator({ unpaidFines: pence(sim.world.operator.unpaidFines + amount) });
  sim.postJournal(
    origin,
    [
      { accountCode: 'operating_expense', amount },
      { accountCode: 'fines_payable', amount },
    ],
    notice.vehicleId,
  );
}
export function issueNoticeForReturn(sim: Sim, bookingId: string): void {
  const notices = sim.world.roadNotices;
  const booking = sim.booking(bookingId);
  if (!notices || !booking) return;
  const notice = noticePlan(sim.world.seed, booking);
  if (!notice) return;
  if (notices.some((n) => n.id === notice.id)) throw Error('duplicate road notice');
  sim.world = { ...sim.world, roadNotices: [...notices, notice] };
  accrue(sim, notice, notice.principal, 'notice.issued');
  sim.emit({ kind: 'notice.issued', notice, bookingId });
}
export function nominateNotice(sim: Sim, id: string, bookingId: string, renterId: string): boolean {
  const n = sim.world.roadNotices?.find((n) => n.id === id);
  const b = sim.booking(bookingId);
  if (
    !n ||
    n.kind !== 'penalty' ||
    n.status !== 'open' ||
    sim.now >= n.dueAt ||
    !b ||
    b.status !== 'returned' ||
    b.renterId !== renterId ||
    b.vehicleId !== n.vehicleId ||
    b.dispatchedAt === undefined ||
    b.returnedAt === undefined ||
    b.dispatchedAt > n.occurredAt ||
    b.returnedAt <= n.occurredAt
  )
    return false;
  const nomination = {
    bookingId,
    renterId,
    submittedAt: sim.now,
    responseAt: simMinute(sim.now + MINUTES_PER_DAY),
  };
  replace(sim, { ...n, status: 'pending_nomination', nomination });
  sim.emit({
    kind: 'notice.nominated',
    noticeId: id,
    bookingId,
    renterId,
    responseAt: nomination.responseAt,
  });
  return true;
}
export function payNotice(sim: Sim, id: string, amount: number): boolean {
  const n = sim.world.roadNotices?.find((n) => n.id === id);
  if (
    !n ||
    n.status !== 'open' ||
    amount !== n.principal + n.lateFee ||
    amount > sim.world.operator.cash - sim.world.operator.depositsHeld
  )
    return false;
  const exact = pence(amount);
  sim.debitCash(exact);
  sim.patchOperator({ unpaidFines: pence(sim.world.operator.unpaidFines - amount) });
  sim.postJournal(
    'notice.paid',
    [
      { accountCode: 'cash', amount: pence(-amount) },
      { accountCode: 'fines_payable', amount: pence(-amount) },
    ],
    n.vehicleId,
  );
  replace(sim, { ...n, status: 'paid', closedAt: sim.now });
  sim.emit({ kind: 'notice.paid', noticeId: id, amount: exact });
  return true;
}
export function processNotices(sim: Sim) {
  for (const n of sim.world.roadNotices ?? []) {
    if (n.status === 'pending_nomination' && n.nomination && n.nomination.responseAt <= sim.now) {
      accrue(sim, n, pence(-n.principal), 'notice.transferred');
      replace(sim, { ...n, status: 'transferred', closedAt: sim.now });
      sim.emit({ kind: 'notice.transferred', noticeId: n.id, amount: n.principal });
    } else if (n.status === 'open' && n.lateFee === 0 && n.dueAt <= sim.now) {
      accrue(sim, n, NOTICE_LATE_FEE, 'notice.lateFee');
      replace(sim, { ...n, lateFee: NOTICE_LATE_FEE });
      sim.emit({ kind: 'notice.lateFee', noticeId: n.id, amount: NOTICE_LATE_FEE });
    }
  }
}
