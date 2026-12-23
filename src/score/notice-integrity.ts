import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import { noticePlan } from '../sim/notices.js';
import type { RoadNotice, World } from '../sim/types.js';
import { pence } from '../util/money.js';
import { MINUTES_PER_DAY } from '../util/time.js';
export function noticeFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const issued = eventsOfKind(events, 'notice.issued');
  const expected = new Map<string, RoadNotice>();
  if (initial.roadNotices !== undefined)
    for (const e of eventsOfKind(events, 'vehicle.returned')) {
      const b = final.bookings.find((b) => b.id === e.bookingId);
      if (!b || b.returnedAt !== e.at) {
        issues.push(`notice_return:${e.id}`);
        continue;
      }
      const n = noticePlan(initial.seed, b);
      if (n) expected.set(n.id, n);
    }
  const notices = new Map<string, RoadNotice>();
  const journalExpected = new Map<string, number>();
  const add = (vehicle: string, at: number, origin: string, account: string, amount: number) => {
    const key = canonicalise([vehicle, at, origin, account]);
    journalExpected.set(key, (journalExpected.get(key) ?? 0) + amount);
  };
  const accrue = (n: RoadNotice, at: number, origin: string, amount: number) => {
    add(n.vehicleId, at, origin, 'fines_payable', amount);
    add(n.vehicleId, at, origin, 'operating_expense', amount);
  };
  for (const e of events) {
    if (e.kind === 'notice.issued') {
      const n = expected.get(e.notice.id);
      if (
        !n ||
        notices.has(e.notice.id) ||
        e.notice.id !== `notice-${e.bookingId}` ||
        e.at !== n.issuedAt ||
        canonicalise(n) !== canonicalise(e.notice)
      )
        issues.push(`notice_issue:${e.id}`);
      expected.delete(e.notice.id);
      notices.set(e.notice.id, e.notice);
      accrue(e.notice, e.at, e.kind, e.notice.principal);
    } else if (
      e.kind === 'notice.nominated' ||
      e.kind === 'notice.transferred' ||
      e.kind === 'notice.paid' ||
      e.kind === 'notice.lateFee'
    ) {
      const n = notices.get(e.noticeId);
      if (!n) {
        issues.push(`notice_unknown:${e.id}`);
        continue;
      }
      if (e.kind === 'notice.nominated') {
        const b = final.bookings.find((b) => b.id === e.bookingId);
        if (
          n.kind !== 'penalty' ||
          n.status !== 'open' ||
          e.at >= n.dueAt ||
          !b ||
          b.renterId !== e.renterId ||
          b.vehicleId !== n.vehicleId ||
          b.dispatchedAt === undefined ||
          b.returnedAt === undefined ||
          b.dispatchedAt > n.occurredAt ||
          b.returnedAt <= n.occurredAt ||
          b.returnedAt > e.at ||
          e.responseAt !== e.at + MINUTES_PER_DAY
        )
          issues.push(`notice_nomination:${e.id}`);
        notices.set(n.id, {
          ...n,
          status: 'pending_nomination',
          nomination: {
            bookingId: e.bookingId,
            renterId: e.renterId,
            submittedAt: e.at,
            responseAt: e.responseAt,
          },
        });
      } else if (e.kind === 'notice.transferred') {
        if (
          n.status !== 'pending_nomination' ||
          n.nomination?.responseAt !== e.at ||
          e.amount !== n.principal
        )
          issues.push(`notice_transfer:${e.id}`);
        accrue(n, e.at, e.kind, -e.amount);
        notices.set(n.id, { ...n, status: 'transferred', closedAt: e.at });
      } else if (e.kind === 'notice.paid') {
        if (n.status !== 'open' || e.amount !== n.principal + n.lateFee)
          issues.push(`notice_payment:${e.id}`);
        add(n.vehicleId, e.at, e.kind, 'fines_payable', -e.amount);
        add(n.vehicleId, e.at, e.kind, 'cash', -e.amount);
        notices.set(n.id, { ...n, status: 'paid', closedAt: e.at });
      } else {
        if (n.status !== 'open' || n.lateFee !== 0 || e.at !== n.dueAt || e.amount !== 500)
          issues.push(`notice_late:${e.id}`);
        accrue(n, e.at, e.kind, e.amount);
        notices.set(n.id, { ...n, lateFee: e.amount });
      }
    }
  }
  for (const line of eventsOfKind(events, 'ledger.posted'))
    if (line.originKind.startsWith('notice.')) {
      const key = canonicalise([
        line.vehicleId ?? null,
        line.at,
        line.originKind,
        line.accountCode,
      ]);
      journalExpected.set(key, (journalExpected.get(key) ?? 0) - line.amount);
    }
  if ([...journalExpected.values()].some((n) => n !== 0)) issues.push('notice_journal_evidence');
  if (expected.size) issues.push('notice_population_missing');
  if (canonicalise([...notices.values()]) !== canonicalise(final.roadNotices ?? []))
    issues.push('notice_final_state');
  const liabilities = [...notices.values()]
    .filter((n) => n.status === 'open' || n.status === 'pending_nomination')
    .reduce((sum, n) => sum + n.principal + n.lateFee, 0);
  if (liabilities !== final.operator.unpaidFines) issues.push('notice_liability_reconciliation');
  for (const n of notices.values()) {
    if (n.status === 'open' && n.dueAt <= final.now && n.lateFee === 0)
      issues.push(`notice_missing_late_fee:${n.id}`);
    if (n.status === 'pending_nomination' && n.nomination && n.nomination.responseAt <= final.now)
      issues.push(`notice_missing_authority_response:${n.id}`);
  }
  if (initial.roadNotices === undefined && issued.length) issues.push('notice_profile_disabled');
  const movement = eventsOfKind(events, 'ledger.posted')
    .filter((e) => e.accountCode === 'fines_payable')
    .reduce((sum, e) => sum + e.amount, 0);
  if (pence(movement) !== final.operator.unpaidFines) issues.push('notice_ledger_reconciliation');
  return issues;
}
