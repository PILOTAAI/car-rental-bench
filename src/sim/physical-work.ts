import { simMinute } from '../util/time.js';
import { vehicleReadinessFailure } from './readiness.js';
import type { Sim } from './sim.js';
import type { PhysicalWork, StaffRole } from './types.js';

export function qualifiedRole(kind: PhysicalWork['kind'], role: StaffRole): boolean {
  return kind === 'cleaning'
    ? role === 'cleaner' || role === 'valet'
    : role === 'driver' || role === 'valet';
}
function update(sim: Sim, work: PhysicalWork, patch: Partial<PhysicalWork>) {
  sim.world = {
    ...sim.world,
    physicalWork: sim.world.physicalWork.map((w) => (w.id === work.id ? { ...w, ...patch } : w)),
  };
}
function request(
  sim: Sim,
  vehicleId: string,
  bookingId: string,
  kind: PhysicalWork['kind'],
): PhysicalWork {
  const vehicle = sim.vehicle(vehicleId);
  if (!vehicle || sim.world.physicalWork.some((w) => w.bookingId === bookingId && w.kind === kind))
    throw Error('invalid duplicate physical workload');
  const duration = kind === 'cleaning' ? Math.max(30, sim.config.turnaroundBufferMinutes) : 15;
  const work: PhysicalWork = {
    id: `work-${sim.world.physicalWork.length + 1}`,
    kind,
    bookingId,
    vehicleId,
    branchId: vehicle.branchId,
    requestedAt: sim.now,
    dueAt: simMinute(sim.now + duration),
    durationMinutes: duration,
    staffId: null,
    startedAt: null,
    completionAt: null,
    completedAt: null,
    status: 'queued',
  };
  sim.world = { ...sim.world, physicalWork: [...sim.world.physicalWork, work] };
  sim.emit({ kind: 'work.requested', work });
  return work;
}
function start(sim: Sim, w: PhysicalWork): boolean {
  const end = simMinute(sim.now + w.durationMinutes);
  const staff = sim.world.staff.find(
    (s) =>
      s.branchId === w.branchId &&
      qualifiedRole(w.kind, s.role) &&
      s.hiredAt <= sim.now &&
      s.shifts.some((shift) => shift.start <= sim.now && shift.end >= end) &&
      !sim.world.physicalWork.some(
        (other) => other.staffId === s.id && other.status === 'in_progress',
      ),
  );
  if (!staff) return false;
  update(sim, w, {
    status: 'in_progress',
    staffId: staff.id,
    startedAt: sim.now,
    completionAt: end,
  });
  sim.emit({ kind: 'work.started', workId: w.id, staffId: staff.id, completionAt: end });
  if (w.kind === 'cleaning') sim.updateVehicle(w.vehicleId, { cleaningUntil: end });
  return true;
}
export function requestCleaning(sim: Sim, vehicleId: string, bookingId: string): void {
  request(sim, vehicleId, bookingId, 'cleaning');
}
export function reserveHandover(sim: Sim, vehicleId: string, bookingId: string): boolean {
  if (sim.config.workforceProfile === 'basic') return true;
  const w = request(sim, vehicleId, bookingId, 'handover');
  if (start(sim, w)) return true;
  update(sim, w, { status: 'missed' });
  sim.emit({ kind: 'work.missed', workId: w.id, reason: 'no_qualified_capacity' });
  return false;
}
export function processPhysicalWork(sim: Sim): void {
  if (sim.config.workforceProfile === 'basic') return;
  for (const w of sim.world.physicalWork) {
    if (w.status !== 'in_progress' || w.completionAt === null || w.completionAt > sim.now) continue;
    update(sim, w, { status: 'completed', completedAt: sim.now });
    sim.emit({ kind: 'work.completed', workId: w.id, staffId: w.staffId ?? '' });
    if (w.kind === 'cleaning') {
      const vehicle = sim.vehicle(w.vehicleId);
      if (!vehicle || vehicle.status !== 'cleaning') throw Error('invalid physical cleaning state');
      const next = {
        ...vehicle,
        status: 'available' as const,
        needsCleaning: false,
        cleaningUntil: null,
      };
      sim.updateVehicle(vehicle.id, {
        status: vehicleReadinessFailure(next, sim.now) ? 'off_road' : 'available',
        needsCleaning: false,
        cleaningUntil: null,
      });
    }
  }
  for (const w of sim.world.physicalWork
    .filter((w) => w.kind === 'cleaning' && w.status === 'queued')
    .sort(
      (a, b) =>
        a.requestedAt - b.requestedAt || a.id.localeCompare(b.id, undefined, { numeric: true }),
    ))
    start(sim, w);
}
