import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import { cumulativeEntitlement } from '../sim/payroll.js';
import type { World } from '../sim/types.js';
import { MINUTES_PER_DAY, simMinute } from '../util/time.js';

export function payrollFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const accrued = eventsOfKind(events, 'payroll.accrued');
  const paid = eventsOfKind(events, 'payroll.run');
  const hires = eventsOfKind(events, 'staff.hired');
  const ids = new Set<string>();
  const candidateIds = new Set<string>();
  let outstanding = 0;
  for (const member of final.staff) {
    if (!initial.staff.some((s) => s.id === member.id)) {
      const actual = hires.filter((e) => e.staffId === member.id);
      if (
        !member.sourceCandidateId ||
        candidateIds.has(member.sourceCandidateId) ||
        actual.length !== 1 ||
        actual[0]?.candidateId !== member.sourceCandidateId ||
        actual[0]?.at !== member.hiredAt ||
        actual[0]?.hourlyRate !== member.hourlyRate
      )
        issues.push(`staff_hire:${member.id}`);
      if (member.sourceCandidateId) candidateIds.add(member.sourceCandidateId);
    }
    let priorGross = 0;
    let lastWeek = -1;
    for (let day = 0; day <= final.payrollThroughDay; day++) {
      const cutoff = simMinute(Math.min(final.now, (day + 1) * MINUTES_PER_DAY));
      if (member.hiredAt >= cutoff) continue;
      const week = Math.floor(day / 7);
      if (week !== lastWeek) {
        lastWeek = week;
        priorGross = 0;
      }
      const entries = final.payrollAccruals.filter(
        (p) => p.staffId === member.id && p.payrollDay === day,
      );
      const entry = entries[0];
      if (entries.length !== 1 || !entry) {
        issues.push(`payroll_missing:${member.id}:${day}`);
        continue;
      }
      const entitlement = cumulativeEntitlement(member, day, cutoff);
      const expected = Math.max(0, entitlement.gross - priorGross);
      priorGross += expected;
      const accrualEvents = accrued.filter((e) => e.accrualId === entry.id);
      const event = accrualEvents[0];
      if (
        ids.has(entry.id) ||
        entry.cutoff !== cutoff ||
        entry.gross !== expected ||
        entry.workedMinutes !== entitlement.workedMinutes ||
        entry.guaranteedMinutes !== entitlement.guaranteedMinutes ||
        accrualEvents.length !== 1 ||
        event?.staffId !== member.id ||
        event.payrollDay !== day ||
        event.cutoff !== cutoff ||
        event.gross !== expected ||
        event.at < cutoff
      )
        issues.push(`payroll_accrual:${entry.id}`);
      ids.add(entry.id);
      const payments = paid.filter((e) => e.accrualId === entry.id);
      if (
        entry.paid !== payments.reduce((sum, e) => sum + e.gross, 0) ||
        entry.paid > entry.gross ||
        payments.some(
          (e) =>
            e.staffId !== member.id ||
            e.gross <= 0 ||
            e.at < cutoff ||
            e.hourlyRate !== member.hourlyRate,
        )
      )
        issues.push(`payroll_payment:${entry.id}`);
      outstanding += entry.gross - entry.paid;
    }
  }
  for (const entry of final.payrollAccruals)
    if (!ids.has(entry.id)) issues.push(`payroll_orphan:${entry.id}`);
  for (const event of [...accrued, ...paid])
    if (!event.accrualId || !ids.has(event.accrualId))
      issues.push(`payroll_orphan_event:${event.id}`);
  if (outstanding !== final.operator.wageArrears) issues.push('payroll_payable_reconciliation');
  return issues;
}
