import { describe, expect, it } from 'vitest';
import { BenchSidecar } from '../mcp/server.js';
import { trivialOperator } from '../operators/index.js';
import { integrityFindings } from '../score/integrity.js';
import { measureOperations } from '../score/metrics.js';
import { dispatchTool } from '../tools/index.js';
import { MINUTES_PER_DAY, dayOf, simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { advanceOvernight, runBench } from './engine.js';
import { hashEventLog } from './events.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';

function confirmed(turnaroundBufferMinutes = SPRINT.turnaroundBufferMinutes) {
  const sim = new Sim(42, { ...SPRINT, turnaroundBufferMinutes });
  sim.world = { ...sim.world, now: tradingOpen(0) };
  sim.minutesLeftToday = 600;
  advanceOvernight(sim);
  const enquiry = sim.world.enquiries[0];
  const vehicle = sim.world.vehicles.find((v) => v.vehicleClass === enquiry?.vehicleClass);
  if (!enquiry || !vehicle) throw Error('booking fixture missing');
  const renter = sim.world.renters.find((r) => r.id === enquiry.renterId);
  if (!renter) throw Error('renter fixture missing');
  sim.world = {
    ...sim.world,
    renters: sim.world.renters.map((r) =>
      r.id === renter.id
        ? {
            ...r,
            archetype: 'ordinary',
            licenceValidUntil: simMinute(100 * MINUTES_PER_DAY),
            licenceEndorsements: 0,
            ageBand: '25-69',
          }
        : r,
    ),
  };
  sim.updateVehicle(vehicle.id, {
    motExpiry: simMinute(100 * MINUTES_PER_DAY),
    serviceDueAt: simMinute(100 * MINUTES_PER_DAY),
    insuranceCover: { ...vehicle.insuranceCover, validUntil: simMinute(100 * MINUTES_PER_DAY) },
  });
  const result = dispatchTool({
    sim,
    gates: 'none',
    name: 'booking.confirm',
    args: {
      quote_id: enquiry.quoteId,
      vehicle_id: vehicle.id,
      start_day: dayOf(enquiry.wantStart),
      end_day: dayOf(enquiry.wantEnd),
    },
  });
  expect(result.result.ok).toBe(true);
  const booking = sim.world.bookings[0];
  if (!booking) throw Error('booking missing');
  return { sim, booking, vehicle };
}

describe('rental event clock', () => {
  it('dispatches and returns at the contract timestamps when jumping across multiple days', () => {
    const { sim, booking, vehicle } = confirmed();
    sim.advanceTo(simMinute(booking.interval.start - 1));
    expect(sim.booking(booking.id)?.status).toBe('confirmed');
    sim.advanceTo(booking.interval.start);
    expect(sim.log.find((e) => e.kind === 'hire.dispatched')).toMatchObject({
      at: booking.interval.start,
    });
    const midpoint = simMinute(Math.floor((booking.interval.end + booking.interval.start) / 2));
    sim.advanceTo(midpoint);
    expect(sim.booking(booking.id)?.deferredHire).toBeLessThan(booking.hirePaid);
    expect(sim.booking(booking.id)?.deferredHire).toBeGreaterThan(0);
    sim.advanceTo(booking.interval.end);
    expect(sim.booking(booking.id)).toMatchObject({
      status: 'returned',
      deferredHire: 0,
      returnedAt: booking.interval.end,
    });
    expect(sim.vehicle(vehicle.id)).toMatchObject({ status: 'cleaning', needsCleaning: true });
    sim.advanceTo(simMinute(booking.interval.end + SPRINT.turnaroundBufferMinutes));
    expect(sim.vehicle(vehicle.id)).toMatchObject({ status: 'available', needsCleaning: false });
    expect(() => sim.advanceTo(booking.interval.start)).toThrow();
  });

  it('records a failed pickup when a vehicle becomes unavailable before its contract begins', () => {
    const { sim, booking, vehicle } = confirmed();
    sim.updateVehicle(vehicle.id, { status: 'off_road' });
    sim.advanceTo(booking.interval.start);
    expect(sim.booking(booking.id)).toMatchObject({
      status: 'cancelled',
      refundDue: booking.hirePaid,
      deferredHire: 0,
    });
    expect(sim.log.find((e) => e.kind === 'hire.pickupMissed')).toMatchObject({
      at: booking.interval.start,
      bookingId: booking.id,
      reason: 'unavailable',
    });
    expect(sim.log.some((e) => e.kind === 'hire.dispatched')).toBe(false);
    expect(
      measureOperations(buildWorld(42, SPRINT), sim.world, sim.log, sim.now).find(
        (m) => m.metricId === 'FL04',
      ),
    ).toMatchObject({ value: 0, denominator: 1 });
  });

  it('rejects a licence or roadworthiness document expiring exactly at pickup', () => {
    for (const expired of ['mot', 'licence']) {
      const { sim, booking, vehicle } = confirmed();
      if (expired === 'mot') sim.updateVehicle(vehicle.id, { motExpiry: booking.interval.start });
      else
        sim.world = {
          ...sim.world,
          renters: sim.world.renters.map((r) =>
            r.id === booking.renterId ? { ...r, licenceValidUntil: booking.interval.start } : r,
          ),
        };
      sim.advanceTo(booking.interval.start);
      expect(sim.booking(booking.id)?.status).toBe('cancelled');
      expect(sim.log.find((e) => e.kind === 'hire.pickupMissed')).toMatchObject({
        reason: expired === 'mot' ? 'not_roadworthy' : 'ineligible_renter',
      });
    }
  });

  it('does not treat cleaning completion as verified readiness when the vehicle has expired documentation', () => {
    const { sim, booking, vehicle } = confirmed();
    sim.updateVehicle(vehicle.id, { motExpiry: booking.interval.end });
    sim.advanceTo(booking.interval.end);
    sim.advanceTo(simMinute(booking.interval.end + SPRINT.turnaroundBufferMinutes));
    expect(sim.vehicle(vehicle.id)).toMatchObject({ status: 'off_road', needsCleaning: false });
    expect(
      measureOperations(buildWorld(42, SPRINT), sim.world, sim.log, sim.now).find(
        (m) => m.metricId === 'FL05',
      ),
    ).toMatchObject({ value: 0, denominator: 1, details: { openTurnarounds: 1 } });
  });

  it('orders simultaneous return, zero-minute turnaround and a new pickup, and refuses the same allocation with a positive buffer', () => {
    for (const buffer of [0, 90]) {
      const { sim, booking, vehicle } = confirmed(buffer);
      const original = sim.world.quotes.find((q) => q.id === booking.quoteId);
      const enquiry = sim.world.enquiries.find((e) => e.quoteId === booking.quoteId);
      if (!original || !enquiry) throw Error('quote missing');
      const end = simMinute(booking.interval.end + MINUTES_PER_DAY);
      sim.addQuote({
        ...original,
        id: 'next-quote',
        issuedAt: sim.now,
        expiresAt: simMinute(sim.now + 120),
      });
      sim.world = {
        ...sim.world,
        enquiries: [
          ...sim.world.enquiries,
          {
            id: 'next-enquiry',
            quoteId: 'next-quote',
            renterId: booking.renterId,
            vehicleClass: vehicle.vehicleClass,
            arrivedAt: sim.now,
            deadlineAt: simMinute(sim.now + 120),
            channel: 'web',
            wantStart: booking.interval.end,
            wantEnd: end,
            lapsed: false,
          },
        ],
      };
      const result = dispatchTool({
        sim,
        gates: 'none',
        name: 'booking.confirm',
        args: {
          quote_id: 'next-quote',
          vehicle_id: vehicle.id,
          start_day: dayOf(booking.interval.end),
          end_day: dayOf(end),
        },
      });
      expect(result.result.ok).toBe(buffer === 0);
      if (buffer !== 0) continue;
      sim.advanceTo(booking.interval.end);
      const later = sim.world.bookings.find((b) => b.quoteId === 'next-quote');
      expect(later?.status).toBe('on_hire');
      const sameMinute = sim.log.filter((e) => e.at === booking.interval.end).map((e) => e.kind);
      expect(sameMinute.indexOf('vehicle.returned')).toBeLessThan(
        sameMinute.indexOf('vehicle.ready'),
      );
      expect(sameMinute.indexOf('vehicle.ready')).toBeLessThan(
        sameMinute.indexOf('hire.dispatched'),
      );
    }
  });

  it('observes the complete requested horizon and refuses commands beyond the business-time budget', async () => {
    const config = { ...SPRINT, horizonDays: 2 };
    const initial = buildWorld(1, config);
    const outcome = await runBench({ seed: 1, config, operator: trivialOperator });
    expect(outcome.sim.now).toBe(2 * MINUTES_PER_DAY);
    expect(
      integrityFindings(initial, outcome.sim.world, outcome.log, config.turnaroundBufferMinutes),
    ).toEqual([]);
    const sim = new Sim(1, config);
    sim.world = { ...sim.world, now: tradingOpen(0) };
    sim.minutesLeftToday = 1;
    const before = sim.world.operator.cash;
    const result = dispatchTool({
      sim,
      gates: 'none',
      name: 'vehicle.sell',
      args: { vehicle_id: sim.world.vehicles[0]?.id },
    });
    expect(result.result.ok).toBe(false);
    expect(sim.world.operator.cash).toBe(before);
    expect(sim.minutesLeftToday).toBe(0);
  });

  it('replays equivalent native and MCP idle horizons with the same event history', async () => {
    const config = { ...SPRINT, horizonDays: 3 };
    const outcome = await runBench({ seed: 1, config, operator: trivialOperator });
    const sidecar = new BenchSidecar({ seed: 1, config, gates: 'none' });
    for (let day = 0; day < config.horizonDays; day++)
      expect(sidecar.call('day.advance', {}).isError).toBe(false);
    expect(sidecar.report('parity').eventLogSha256).toBe(hashEventLog(outcome.log));
    expect(sidecar.report('parity').metrics).toEqual(
      measureOperations(buildWorld(1, config), outcome.sim.world, outcome.log, outcome.sim.now),
    );
  });
});
