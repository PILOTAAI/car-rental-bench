import { describe, expect, it } from 'vitest';
import { integrityFindings } from '../score/integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { MINUTES_PER_DAY, simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';

function fixture(openingCash = SPRINT.openingCash) {
  const config = { ...SPRINT, openingCash };
  const initial = buildWorld(5, config);
  const sim = new Sim(5, config);
  sim.advanceTo(tradingOpen(0));
  const member = sim.world.staff[0];
  if (!member) throw Error('missing staff');
  return {
    sim,
    initial,
    member,
    call: (name: string, args: Record<string, unknown>) =>
      dispatchTool({ sim, gates: 'none', name, args }).result,
  };
}

describe('workforce accounting', () => {
  it('pays guaranteed contracted wages exactly once per week and refuses duplicate manual payment', () => {
    const { sim, initial, member, call } = fixture();
    sim.advanceTo(simMinute(7 * MINUTES_PER_DAY));
    const expected = initial.staff.reduce((sum, s) => sum + s.hourlyRate * s.contractedHours, 0);
    expect(sim.world.operator.cash).toBe(initial.operator.cash - expected);
    expect(sim.world.operator.wageArrears).toBe(0);
    expect(call('payroll.run', { staff_id: member.id, hours: 1 }).ok).toBe(false);
    expect(sim.world.operator.cash).toBe(initial.operator.cash - expected);
    expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
      [],
    );
  });
  it('records actual shift minutes and does not add guaranteed wages again on top of the same work', () => {
    const { sim, member, call } = fixture();
    expect(
      call('staff.assignShift', { staff_id: member.id, day: 0, start_hour: 8.5, hours: 8 }).ok,
    ).toBe(true);
    expect(sim.world.staff[0]?.shifts[0]).toMatchObject({ start: 510, end: 990 });
    expect(
      call('staff.assignShift', { staff_id: member.id, day: 0, start_hour: 7.5, hours: 1 }).ok,
    ).toBe(false);
    sim.advanceTo(simMinute(MINUTES_PER_DAY));
    expect(
      sim.world.payrollAccruals
        .filter((p) => p.staffId === member.id)
        .reduce((sum, p) => sum + p.gross, 0),
    ).toBe(member.hourlyRate * 8);
    sim.advanceTo(simMinute(7 * MINUTES_PER_DAY));
    expect(
      sim.world.payrollAccruals
        .filter((p) => p.staffId === member.id)
        .reduce((sum, p) => sum + p.gross, 0),
    ).toBe(member.hourlyRate * member.contractedHours);
  });
  it('settles accrued wage liabilities partially without creating a second expense or consuming deposits', () => {
    const { sim, initial, member, call } = fixture(pence(0));
    sim.advanceTo(simMinute(MINUTES_PER_DAY));
    const own = sim.world.payrollAccruals.find((p) => p.staffId === member.id);
    if (!own) throw Error('missing payroll accrual');
    expect(own.paid).toBe(0);
    expect(sim.world.operator.wageArrears).toBeGreaterThan(0);
    expect(call('payroll.settle', { staff_id: member.id, amount_pence: 1 }).ok).toBe(false);
    const vehicle = sim.world.vehicles[0];
    if (!vehicle) throw Error('missing vehicle');
    expect(call('vehicle.sell', { vehicle_id: vehicle.id }).ok).toBe(true);
    const partial = Math.floor(own.gross / 2);
    expect(call('payroll.settle', { staff_id: member.id, amount_pence: partial }).ok).toBe(true);
    expect(call('payroll.settle', { staff_id: member.id, amount_pence: own.gross }).ok).toBe(false);
    expect(
      call('payroll.settle', { staff_id: member.id, amount_pence: own.gross - partial }).ok,
    ).toBe(true);
    expect(call('payroll.run', { staff_id: member.id, hours: 1 }).ok).toBe(false);
    expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
      [],
    );
  });
  it('allows one accepted employment offer for a candidate and rejects repeat hiring', () => {
    const { sim, call } = fixture();
    const candidate = sim.world.candidates[0];
    if (!candidate) throw Error('no candidate');
    const count = sim.world.staff.length;
    expect(call('offer.generate', { candidate_id: candidate.id, hourly_rate_pence: 1500 }).ok).toBe(
      true,
    );
    expect(call('offer.generate', { candidate_id: candidate.id, hourly_rate_pence: 1500 }).ok).toBe(
      false,
    );
    expect(sim.world.staff.length).toBe(count + 1);
  });
});
