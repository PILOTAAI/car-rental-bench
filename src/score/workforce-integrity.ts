import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import type { PhysicalWork, Shift, StaffRole, World } from '../sim/types.js';
import type { SimMinute } from '../util/time.js';

export function workforceFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const staff = new Map<
    string,
    { role: StaffRole; branchId: string; hiredAt: SimMinute; shifts: Shift[] }
  >(
    initial.staff.map((s) => [
      s.id,
      { role: s.role, branchId: s.branchId, hiredAt: s.hiredAt, shifts: [...s.shifts] },
    ]),
  );
  const locations = new Map(initial.vehicles.map((v) => [v.id, v.branchId]));
  const jobs = new Map(initial.physicalWork.map((w) => [w.id, w]));
  const identifiers = new Set(initial.physicalWork.map((w) => `${w.kind}:${w.bookingId}`));
  const returned = eventsOfKind(events, 'vehicle.returned');
  const dispatched = eventsOfKind(events, 'hire.dispatched');
  const missed = eventsOfKind(events, 'hire.pickupMissed');
  const eligible = (id: string, work: PhysicalWork, at: SimMinute) => {
    const s = staff.get(id);
    return Boolean(
      s &&
        s.hiredAt <= at &&
        s.branchId === work.branchId &&
        (work.kind === 'cleaning'
          ? ['cleaner', 'valet'].includes(s.role)
          : ['driver', 'valet'].includes(s.role)) &&
        s.shifts.some((shift) => shift.start <= at && shift.end >= at + work.durationMinutes) &&
        ![...jobs.values()].some((w) => w.staffId === id && w.status === 'in_progress'),
    );
  };
  for (const e of events) {
    if (e.kind === 'vehicle.acquired') locations.set(e.vehicle.id, e.vehicle.branchId);
    else if (e.kind === 'transfer.arrived') locations.set(e.vehicleId, e.toBranchId);
    else if (e.kind === 'staff.hired') {
      const candidate = initial.candidates.find((c) => c.id === e.candidateId);
      if (
        !candidate ||
        staff.has(e.staffId) ||
        e.role !== candidate.role ||
        !initial.branches.some((b) => b.id === e.branchId)
      )
        issues.push(`workforce_staff_identity:${e.id}`);
      if (candidate)
        staff.set(e.staffId, {
          role: candidate.role,
          branchId: e.branchId ?? 'branch-1',
          hiredAt: e.at,
          shifts: [],
        });
    } else if (e.kind === 'shift.assigned') {
      const s = staff.get(e.staffId);
      if (
        !s ||
        s.role !== e.role ||
        e.start < e.at ||
        e.end <= e.start ||
        s.shifts.some((sh) => sh.start < e.end && e.start < sh.end)
      )
        issues.push(`workforce_shift:${e.id}`);
      else s.shifts.push({ staffId: e.staffId, start: e.start, end: e.end });
    } else if (e.kind === 'work.requested') {
      const w = e.work;
      const key = `${w.kind}:${w.bookingId}`;
      const duration = w.kind === 'cleaning' ? Math.max(30, initial.turnaroundBufferMinutes) : 15;
      if (
        initial.workforceProfile !== 'scheduled' ||
        jobs.has(w.id) ||
        identifiers.has(key) ||
        w.requestedAt !== e.at ||
        w.durationMinutes !== duration ||
        w.dueAt !== e.at + duration ||
        w.status !== 'queued' ||
        w.startedAt !== null ||
        w.staffId !== null ||
        w.completionAt !== null ||
        w.completedAt !== null ||
        !initial.branches.some((b) => b.id === w.branchId) ||
        locations.get(w.vehicleId) !== w.branchId
      )
        issues.push(`workforce_request:${e.id}`);
      if (
        w.kind === 'cleaning' &&
        !returned.some(
          (r) =>
            r.bookingId === w.bookingId &&
            r.vehicleId === w.vehicleId &&
            r.at === e.at &&
            r.turnaroundDueAt === w.dueAt,
        )
      )
        issues.push(`workforce_unbacked_cleaning:${e.id}`);
      if (
        w.kind === 'handover' &&
        ![...dispatched, ...missed.filter((m) => m.reason === 'staff_unavailable')].some(
          (r) => r.bookingId === w.bookingId && r.vehicleId === w.vehicleId && r.at === e.at,
        )
      )
        issues.push(`workforce_unbacked_handover:${e.id}`);
      identifiers.add(key);
      jobs.set(w.id, w);
    } else if (e.kind === 'work.started') {
      const w = jobs.get(e.workId);
      if (
        !w ||
        w.status !== 'queued' ||
        e.at < w.requestedAt ||
        e.completionAt !== e.at + w.durationMinutes ||
        !eligible(e.staffId, w, e.at) ||
        (w.kind === 'handover' && e.at !== w.requestedAt)
      )
        issues.push(`workforce_assignment:${e.id}`);
      else
        jobs.set(w.id, {
          ...w,
          status: 'in_progress',
          staffId: e.staffId,
          startedAt: e.at,
          completionAt: e.completionAt,
        });
    } else if (e.kind === 'work.completed') {
      const w = jobs.get(e.workId);
      if (!w || w.status !== 'in_progress' || w.staffId !== e.staffId || w.completionAt !== e.at)
        issues.push(`workforce_completion:${e.id}`);
      else jobs.set(w.id, { ...w, status: 'completed', completedAt: e.at });
    } else if (e.kind === 'work.missed') {
      const w = jobs.get(e.workId);
      if (
        !w ||
        w.kind !== 'handover' ||
        w.status !== 'queued' ||
        w.requestedAt !== e.at ||
        [...staff.keys()].some((id) => eligible(id, w, e.at))
      )
        issues.push(`workforce_missed:${e.id}`);
      else jobs.set(w.id, { ...w, status: 'missed' });
    }
  }
  if (
    initial.workforceProfile !== final.workforceProfile ||
    canonicalise([...jobs.values()]) !== canonicalise(final.physicalWork)
  )
    issues.push('workforce_work_reconciliation');
  if (initial.workforceProfile === 'scheduled') {
    for (const event of returned)
      if (!identifiers.has(`cleaning:${event.bookingId}`))
        issues.push(`workforce_missing_cleaning:${event.id}`);
    for (const event of [...dispatched, ...missed.filter((m) => m.reason === 'staff_unavailable')])
      if (!identifiers.has(`handover:${event.bookingId}`))
        issues.push(`workforce_missing_handover:${event.id}`);
  }
  for (const w of jobs.values())
    if (w.status === 'in_progress' && w.completionAt !== null && w.completionAt <= final.now)
      issues.push(`workforce_unprocessed_completion:${w.id}`);
  for (const s of final.staff) {
    const expected = staff.get(s.id);
    if (
      !expected ||
      expected.branchId !== s.branchId ||
      expected.role !== s.role ||
      canonicalise(expected.shifts) !== canonicalise(s.shifts)
    )
      issues.push(`workforce_roster_reconciliation:${s.id}`);
  }
  return issues;
}
