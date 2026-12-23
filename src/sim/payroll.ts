import { type Pence, addPence, pence, roundPence, subPence } from '../util/money.js';
import { MINUTES_PER_DAY, type SimMinute, dayOf, simMinute } from '../util/time.js';
import type { Sim } from './sim.js';
import type { PayrollAccrual, Staff } from './types.js';

/** A guaranteed weekly wage and actual roster wages are cumulative alternatives, not two separate expenses. */
export function cumulativeEntitlement(member: Staff, payrollDay: number, cutoff: SimMinute) {
  const start = Math.max(Math.floor(payrollDay / 7) * 7 * MINUTES_PER_DAY, member.hiredAt);
  const workedMinutes = member.shifts.reduce(
    (total, shift) =>
      total + Math.max(0, Math.min(shift.end, cutoff) - Math.max(shift.start, start)),
    0,
  );
  const guaranteedMinutes =
    (member.contractedHours * 60 * Math.max(0, cutoff - start)) / (7 * MINUTES_PER_DAY);
  return {
    workedMinutes,
    guaranteedMinutes,
    gross: roundPence((Math.max(workedMinutes, guaranteedMinutes) * member.hourlyRate) / 60),
  };
}
export function outstandingPayroll(sim: Sim, staffId: string): Pence {
  return sim.world.payrollAccruals
    .filter((entry) => entry.staffId === staffId)
    .reduce<Pence>((sum, entry) => addPence(sum, subPence(entry.gross, entry.paid)), pence(0));
}

export function settlePayroll(
  sim: Sim,
  staffId: string,
  amount: Pence,
  paymentType: 'automatic' | 'manual',
): boolean {
  const member = sim.world.staff.find((s) => s.id === staffId);
  if (
    !member ||
    amount <= 0 ||
    amount > outstandingPayroll(sim, staffId) ||
    amount > sim.world.operator.cash - sim.world.operator.depositsHeld
  )
    return false;
  sim.debitCash(amount);
  sim.patchOperator({ wageArrears: subPence(sim.world.operator.wageArrears, amount) });
  sim.postJournal('payroll.settlement', [
    { accountCode: 'cash', amount: pence(-amount) },
    { accountCode: 'wages_payable', amount: pence(-amount) },
  ]);
  let remaining = amount;
  const next = sim.world.payrollAccruals.map((entry) => {
    if (entry.staffId !== staffId || remaining === 0) return entry;
    const applied = pence(Math.min(remaining, entry.gross - entry.paid));
    if (applied === 0) return entry;
    remaining = subPence(remaining, applied);
    sim.emit({
      kind: 'payroll.run',
      staffId,
      hours: applied / member.hourlyRate,
      hourlyRate: member.hourlyRate,
      ageBand: member.ageBand,
      gross: applied,
      accrualId: entry.id,
      paymentType,
    });
    return { ...entry, paid: addPence(entry.paid, applied) };
  });
  sim.world = { ...sim.world, payrollAccruals: next };
  return true;
}

function accrueDay(sim: Sim, day: number, cutoff: SimMinute): void {
  const week = Math.floor(day / 7);
  for (const member of sim.world.staff) {
    if (member.hiredAt >= cutoff) continue;
    const entitled = cumulativeEntitlement(member, day, cutoff);
    const prior = sim.world.payrollAccruals
      .filter((p) => p.staffId === member.id && Math.floor(p.payrollDay / 7) === week)
      .reduce((sum, p) => sum + p.gross, 0);
    const gross = pence(Math.max(0, entitled.gross - prior));
    const entry: PayrollAccrual = {
      id: `wage-${member.id}-${day}`,
      staffId: member.id,
      payrollDay: day,
      cutoff,
      gross,
      paid: pence(0),
      workedMinutes: entitled.workedMinutes,
      guaranteedMinutes: entitled.guaranteedMinutes,
    };
    sim.world = { ...sim.world, payrollAccruals: [...sim.world.payrollAccruals, entry] };
    sim.emit({
      kind: 'payroll.accrued',
      accrualId: entry.id,
      staffId: member.id,
      payrollDay: day,
      cutoff,
      gross,
      workedMinutes: entry.workedMinutes,
      guaranteedMinutes: entry.guaranteedMinutes,
    });
    if (gross > 0) {
      sim.patchOperator({ wageArrears: addPence(sim.world.operator.wageArrears, gross) });
      sim.postJournal('payroll.accrued', [
        { accountCode: 'operating_expense', amount: gross },
        { accountCode: 'wages_payable', amount: gross },
      ]);
    }
  }
  sim.world = { ...sim.world, payrollThroughDay: day };
  for (const member of sim.world.staff) {
    const available = Math.max(0, sim.world.operator.cash - sim.world.operator.depositsHeld);
    const amount = pence(Math.min(available, outstandingPayroll(sim, member.id)));
    if (amount > 0 && !settlePayroll(sim, member.id, amount, 'automatic'))
      throw Error('payroll settlement failed');
  }
}
export function processPayroll(sim: Sim): void {
  while (sim.world.payrollThroughDay < dayOf(sim.now) - 1) {
    const day = sim.world.payrollThroughDay + 1;
    accrueDay(sim, day, simMinute((day + 1) * MINUTES_PER_DAY));
  }
}
export function finalizePayroll(sim: Sim): void {
  processPayroll(sim);
  const day = dayOf(sim.now);
  if (sim.now > day * MINUTES_PER_DAY && sim.world.payrollThroughDay < day)
    accrueDay(sim, day, sim.now);
}
export function nextPayrollDeadline(sim: Sim): SimMinute {
  return simMinute((sim.world.payrollThroughDay + 2) * MINUTES_PER_DAY);
}
