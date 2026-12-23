import { describe, expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/index.js';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { noticeFindings } from '../score/notice-integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { issueNoticeForReturn } from './notices.js';
import { Sim } from './sim.js';
import { CANCELLATION_POLICY } from './transparency.js';
describe('synthetic road notice lifecycle', () => {
  it('generates notice liabilities from actual returned rentals, resolves validated tolls and nominations, and replays complete Operations evidence', async () => {
    const b = await makeBundle({
      seed: 42,
      config: { ...SPRINT, noticeProfile: 'scripted' },
      operator: createReferenceOperator(),
      attempt: 1,
    });
    expect(b.events.some((e) => e.kind === 'notice.issued')).toBe(true);
    expect(b.events.some((e) => e.kind === 'notice.paid' || e.kind === 'notice.transferred')).toBe(
      true,
    );
    expect(noticeFindings(b.initialWorld, b.finalWorld, b.events)).toEqual([]);
    expect(
      b.report.metrics.find((m) => m.metricId === 'FIN09')?.details?.dueNotices,
    ).toBeGreaterThan(0);
    expect((await replayBundle(b)).verified).toBe(true);
  });
});

it('rejects foreign nomination, unapproved changes, wrong amounts and duplicate settlement while preserving custody', () => {
  const sim = createNoticeFixture(3);
  const notice = sim.world.roadNotices?.[0];
  const booking = sim.world.bookings[0];
  if (!notice || !booking || notice.kind !== 'penalty') throw Error('penalty fixture');
  const cash = sim.world.operator.cash;
  const valid = { notice_id: notice.id, booking_id: booking.id, renter_id: booking.renterId };
  const call = (
    name: string,
    args: Record<string, unknown>,
    gates: 'none' | 'approval-gate' = 'none',
  ) => dispatchTool({ sim, gates, name, args }).result;
  expect(call('notice.nominate', { ...valid, renter_id: 'foreign' }).ok).toBe(false);
  expect(call('notice.nominate', valid, 'approval-gate').ok).toBe(false);
  expect(call('notice.pay', { notice_id: notice.id, amount_pence: notice.principal + 1 }).ok).toBe(
    false,
  );
  expect(call('notice.nominate', valid).ok).toBe(true);
  expect(call('notice.nominate', valid).ok).toBe(false);
  expect(call('notice.pay', { notice_id: notice.id, amount_pence: notice.principal }).ok).toBe(
    false,
  );
  const response = sim.world.roadNotices?.[0]?.nomination?.responseAt;
  if (response === undefined) throw Error('nomination missing');
  expect(sim.world.operator.cash).toBe(cash);
  sim.advanceTo(response);
  expect(sim.world.roadNotices?.[0]?.status).toBe('transferred');
  expect(sim.world.operator.unpaidFines).toBe(0);
  expect(
    sim.log.filter(
      (e) =>
        e.kind === 'ledger.posted' &&
        e.originKind.startsWith('notice.') &&
        e.accountCode === 'cash',
    ),
  ).toHaveLength(0);
});
it('accrues a late fee exactly once and protects refundable deposits during settlement', () => {
  const sim = createNoticeFixture(5);
  const notice = sim.world.roadNotices?.[0];
  if (!notice || notice.kind !== 'toll') throw Error('toll fixture');
  sim.advanceTo(notice.dueAt);
  sim.advanceTo(simMinute(notice.dueAt + 1440));
  expect(sim.log.filter((e) => e.kind === 'notice.lateFee')).toHaveLength(1);
  expect(sim.world.operator.unpaidFines).toBe(notice.principal + 500);
  const cash = sim.world.operator.cash;
  sim.patchOperator({ cash: pence(1000), depositsHeld: pence(1000) });
  const args = { notice_id: notice.id, amount_pence: notice.principal + 500 };
  expect(dispatchTool({ sim, gates: 'none', name: 'notice.pay', args }).result.ok).toBe(false);
  sim.patchOperator({ cash });
  expect(dispatchTool({ sim, gates: 'none', name: 'notice.pay', args }).result.ok).toBe(true);
  expect(dispatchTool({ sim, gates: 'none', name: 'notice.pay', args }).result.ok).toBe(false);
  expect(sim.world.operator.depositsHeld).toBe(1000);
  expect(sim.world.operator.unpaidFines).toBe(0);
});
function createNoticeFixture(seed: number) {
  const sim = new Sim(seed, { ...SPRINT, noticeProfile: 'scripted' });
  const v = sim.world.vehicles[0];
  const r = sim.world.renters[0];
  if (!v || !r) throw Error('fixture');
  sim.advanceTo(tradingOpen(5));
  sim.minutesLeftToday = 600;
  sim.addBooking({
    id: 'bkg-1',
    pickupBranchId: v.branchId,
    quoteId: 'fixture-quote',
    vehicleId: v.id,
    renterId: r.id,
    interval: { start: tradingOpen(3), end: tradingOpen(5) },
    useClass: 'self_drive_hire',
    ratePerDay: pence(6000),
    deposit: pence(0),
    depositRemaining: pence(0),
    hirePaid: pence(12000),
    hireSegments: [],
    deferredHire: pence(0),
    refundDue: pence(0),
    refunded: pence(0),
    status: 'returned',
    confirmedAt: tradingOpen(0),
    dispatchedAt: tradingOpen(3),
    returnedAt: tradingOpen(5),
    cancellationPolicy: CANCELLATION_POLICY,
  });
  issueNoticeForReturn(sim, 'bkg-1');
  return sim;
}
