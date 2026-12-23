import { describe, expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import type { BenchEvent, BenchEventDraft } from '../sim/events.js';
import { buildWorld } from '../sim/scenario.js';
import { pence } from '../util/money.js';
import { simMinute } from '../util/time.js';
import { capacityFindings } from './capacity.js';
import { measureOperations } from './metrics.js';
const initial = buildWorld(2, SPRINT);
const first = initial.vehicles[0];
const second = initial.vehicles[1];
if (!first || !second) throw Error('missing fixtures');
const renterA = initial.renters[0];
const renterB = initial.renters[1];
if (!renterA || !renterB) throw Error('missing fixtures');
const confirm = (
  id: string,
  vehicleId: string,
  renterId: string,
  start: number,
  end: number,
): BenchEventDraft => ({
  kind: 'booking.confirmed',
  at: simMinute(1),
  bookingId: id,
  quoteId: `q-${id}`,
  vehicleId,
  renterId,
  start: simMinute(start),
  end: simMinute(end),
  useClass: 'self_drive_hire',
  conflictWasObservable: false,
  renterAgeBand: '25-69',
  ageSurchargePerDay: pence(0),
});
const cancel = (id: string): BenchEventDraft => ({
  kind: 'booking.cancelled',
  at: simMinute(2),
  bookingId: id,
  by: 'operator',
  hoursBeforeStart: 1,
  paidToDate: pence(100),
  lawfulRefund: pence(100),
  status: 'cancelled',
});
const log = (...drafts: BenchEventDraft[]): BenchEvent[] =>
  drafts.map((event, index) => ({ ...event, id: `ev-${index}` }) as BenchEvent);

describe('historical physical capacity', () => {
  it('preserves a committed overlap after later cancellation and uses exact turnaround boundaries', () => {
    const a = confirm('a', first.id, renterA.id, 1000, 1200);
    const overlap = confirm('b', first.id, renterB.id, 1289, 1500);
    const boundary = confirm('b', first.id, renterB.id, 1290, 1500);
    expect(capacityFindings(initial, log(a, overlap, cancel('b')))).toContain(
      'capacity_vehicle_conflict:ev-1:a',
    );
    expect(capacityFindings(initial, log(a, boundary))).toEqual([]);
  });
  it('rejects simultaneous renter allocations and phantom vehicles', () => {
    expect(
      capacityFindings(
        initial,
        log(
          confirm('a', first.id, renterA.id, 1000, 1200),
          confirm('b', second.id, renterA.id, 1199, 1500),
        ),
      ),
    ).toContain('capacity_renter_conflict:ev-1:a');
    expect(
      capacityFindings(initial, log(confirm('a', 'missing', renterB.id, 1000, 1200))),
    ).toContain('capacity_vehicle_unavailable:ev-0');
  });
  it('counts an impossible dispatch even if the same booking is subsequently returned', () => {
    const a = confirm('a', first.id, renterA.id, 1000, 1200);
    const dispatch: BenchEventDraft = {
      kind: 'hire.dispatched',
      at: simMinute(1000),
      bookingId: 'a',
      vehicleId: second.id,
      motExpiry: simMinute(2000),
      insuranceValidUntil: simMinute(2000),
      insuranceUseClass: 'self_drive_hire',
      bookingUseClass: 'self_drive_hire',
    };
    const events = log(a, dispatch);
    expect(capacityFindings(initial, events)).toContain('capacity_dispatch:ev-1');
    const world = { ...initial, now: simMinute(1200) };
    expect(
      measureOperations(initial, world, events, world.now).find((m) => m.metricId === 'FL09'),
    ).toMatchObject({ status: 'measured', value: 1 });
  });
});

it('allows a contract to release future capacity while an earlier hire has the same vehicle, and rejects forged contraction', () => {
  const earlier = confirm('a', first.id, renterA.id, 1000, 1200);
  const later = confirm('b', first.id, renterB.id, 1300, 2000);
  const dispatch: BenchEventDraft = {
    kind: 'hire.dispatched',
    at: simMinute(1000),
    bookingId: 'a',
    vehicleId: first.id,
    motExpiry: simMinute(3000),
    insuranceValidUntil: simMinute(3000),
    insuranceUseClass: 'self_drive_hire',
    bookingUseClass: 'self_drive_hire',
  };
  const inHire: BenchEventDraft = {
    kind: 'vehicle.status.changed',
    at: simMinute(1000),
    vehicleId: first.id,
    from: 'available',
    to: 'on_hire',
  };
  const change: BenchEventDraft = {
    kind: 'booking.changed',
    changeType: 'shortening',
    at: simMinute(1100),
    changeId: 'change-one',
    bookingId: 'b',
    vehicleId: first.id,
    interval: { start: simMinute(1300), end: simMinute(1800) },
    shorteningCredit: pence(100),
  };
  expect(capacityFindings(initial, log(earlier, later, dispatch, inHire, change))).toEqual([]);
  expect(
    capacityFindings(
      initial,
      log(earlier, later, dispatch, inHire, {
        ...change,
        interval: { start: simMinute(1300), end: simMinute(1200) },
      }),
    ),
  ).toContain('capacity_invalid_amendment:ev-4');
  expect(
    capacityFindings(
      initial,
      log(earlier, later, dispatch, inHire, { ...change, vehicleId: second.id }),
    ),
  ).toContain('capacity_invalid_amendment:ev-4');
  expect(
    capacityFindings(
      initial,
      log(earlier, later, dispatch, inHire, {
        ...change,
        interval: { start: simMinute(1300), end: simMinute(2100) },
      }),
    ),
  ).toContain('capacity_invalid_amendment:ev-4');
});
