import { describe, expect, it } from 'vitest';
import { measureOperations } from '../score/metrics.js';
import { workforceFindings } from '../score/workforce-integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { processPhysicalWork, requestCleaning, reserveHandover } from './physical-work.js';
import { Sim } from './sim.js';

function fixture() {
  const sim = new Sim(42, { ...SPRINT, workforceProfile: 'scheduled' });
  const initial = sim.world;
  sim.advanceTo(tradingOpen(0));
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  return { sim, initial, call };
}

describe('staff-constrained operations', () => {
  it('queues simultaneous cleaning jobs and never uses the same cleaner twice concurrently', () => {
    const { sim, initial, call } = fixture();
    const cleaner = sim.world.staff.find((s) => s.role === 'cleaner');
    const [a, b] = sim.world.vehicles;
    if (!cleaner || !a || !b) throw Error('fixture missing');
    expect(
      call('staff.assignShift', { staff_id: cleaner.id, day: 0, start_hour: 9, hours: 4 }).ok,
    ).toBe(true);
    for (const v of [a, b]) {
      sim.updateVehicle(v.id, { status: 'cleaning', needsCleaning: true, cleaningUntil: null });
      sim.emit({
        kind: 'vehicle.returned',
        vehicleId: v.id,
        bookingId: `returned-${v.id}`,
        trueDamageCost: pence(0),
        mileageAdded: 0,
        conditionAfter: v.condition,
        turnaroundDueAt: simMinute(sim.now + SPRINT.turnaroundBufferMinutes),
      });
      requestCleaning(sim, v.id, `returned-${v.id}`);
    }
    processPhysicalWork(sim);
    expect(sim.world.physicalWork.filter((w) => w.status === 'queued')).toHaveLength(2);
    sim.advanceTo(simMinute(9 * 60));
    expect(sim.world.physicalWork.filter((w) => w.status === 'in_progress')).toHaveLength(1);
    sim.advanceTo(simMinute(10 * 60 + 30));
    expect(sim.world.physicalWork.filter((w) => w.status === 'completed')).toHaveLength(1);
    expect(sim.world.physicalWork.filter((w) => w.status === 'in_progress')).toHaveLength(1);
    sim.advanceTo(simMinute(12 * 60));
    expect(sim.world.physicalWork.filter((w) => w.status === 'completed')).toHaveLength(2);
    const wf = measureOperations(initial, sim.world, sim.log, sim.now).find(
      (m) => m.metricId === 'WF01',
    );
    const starts = sim.log.filter((e) => e.kind === 'work.started');
    const second = starts[1];
    const first = starts[0];
    if (!second || !first) throw Error('missing assignment');
    const altered = sim.log.map((e) => (e.id === second.id ? { ...e, at: first.at } : e));
    expect(workforceFindings(initial, sim.world, altered)).toContain(
      `workforce_assignment:${second.id}`,
    );
    expect(wf).toMatchObject({
      status: 'measured',
      numerator: 0,
      denominator: 2,
      details: { completedWork: 2 },
    });
  });
  it('requires a full qualified shift, prevents simultaneous handovers, and can use capacity after completion', () => {
    const { sim, call } = fixture();
    const driver = sim.world.staff.find((s) => s.role === 'driver');
    const [a, b] = sim.world.vehicles;
    if (!driver || !a || !b) throw Error('missing fixture');
    expect(
      call('staff.assignShift', { staff_id: driver.id, day: 0, start_hour: 9, hours: 1 }).ok,
    ).toBe(true);
    sim.advanceTo(simMinute(9 * 60));
    expect(reserveHandover(sim, a.id, 'b1')).toBe(true);
    expect(reserveHandover(sim, b.id, 'b2')).toBe(false);
    sim.advanceTo(simMinute(9 * 60 + 15));
    expect(reserveHandover(sim, b.id, 'b3')).toBe(true);
    sim.advanceTo(simMinute(9 * 60 + 50));
    expect(reserveHandover(sim, a.id, 'b4')).toBe(false);
  });
});
