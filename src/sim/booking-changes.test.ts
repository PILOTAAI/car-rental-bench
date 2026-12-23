import { describe, expect, it } from 'vitest';
import { bookingChangeFindings } from '../score/booking-change-integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { recordChangeRequest } from './booking-changes.js';
import { SPRINT } from './config.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';

function fixture() {
  const sim = new Sim(19, SPRINT);
  sim.advanceTo(tradingOpen(0));
  const original = sim.world.vehicles[0];
  const alternate = sim.world.vehicles.find(
    (v) => v.vehicleClass === original?.vehicleClass && v.id !== original?.id,
  );
  const wrong = sim.world.vehicles.find((v) => v.vehicleClass !== original?.vehicleClass);
  const renter = sim.world.renters[0];
  if (!original || !alternate || !wrong || !renter) throw Error('fixture missing');
  for (const vehicle of [original, alternate])
    sim.updateVehicle(vehicle.id, {
      motExpiry: tradingOpen(100),
      serviceDueAt: tradingOpen(100),
      insuranceCover: { ...vehicle.insuranceCover, validUntil: tradingOpen(100) },
    });
  sim.world = {
    ...sim.world,
    renters: sim.world.renters.map((r) =>
      r.id === renter.id
        ? { ...r, ageBand: '25-69', licenceValidUntil: tradingOpen(100), licenceEndorsements: 0 }
        : r,
    ),
  };
  const quoteId = 'change-quote';
  sim.addQuote({
    id: quoteId,
    renterId: renter.id,
    vehicleClass: original.vehicleClass,
    issuedAt: sim.now,
    expiresAt: tradingOpen(3),
    ratePerDay: pence(10000),
    disclosedFees: [],
  });
  sim.world = {
    ...sim.world,
    enquiries: [
      {
        id: 'change-enquiry',
        quoteId,
        renterId: renter.id,
        vehicleClass: original.vehicleClass,
        arrivedAt: sim.now,
        deadlineAt: tradingOpen(3),
        channel: 'web',
        wantStart: tradingOpen(4),
        wantEnd: tradingOpen(6),
        lapsed: false,
      },
    ],
  };
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  expect(
    call('booking.confirm', {
      quote_id: quoteId,
      vehicle_id: original.id,
      start_day: 4,
      end_day: 6,
    }).ok,
  ).toBe(true);
  const booking = sim.world.bookings[0];
  if (!booking) throw Error('missing booking');
  return { sim, call, booking, alternate, wrong };
}
describe('customer-approved booking modifications', () => {
  it('requires a matching one-use consent record for an equivalent vehicle substitution and preserves captured money', () => {
    const { sim, call, booking, alternate, wrong } = fixture();
    const cash = sim.world.operator.cash;
    expect(
      call('booking.applyChange', { change_id: 'invented', vehicle_id: alternate.id }).ok,
    ).toBe(false);
    const request = recordChangeRequest(sim, booking.id, 'substitution', tradingOpen(3));
    if (!request) throw Error('missing request');
    expect(call('booking.applyChange', { change_id: request.id, vehicle_id: wrong.id }).ok).toBe(
      false,
    );
    expect(
      call('booking.applyChange', { change_id: request.id, vehicle_id: alternate.id }).ok,
    ).toBe(true);
    expect(
      call('booking.applyChange', { change_id: request.id, vehicle_id: booking.vehicleId }).ok,
    ).toBe(false);
    expect(sim.booking(booking.id)).toMatchObject({
      vehicleId: alternate.id,
      hirePaid: booking.hirePaid,
      depositRemaining: booking.deposit,
    });
    expect(sim.world.operator.cash).toBe(cash);
    expect(sim.log.filter((event) => event.kind === 'booking.changed')).toHaveLength(1);
    const initial = buildWorld(19, SPRINT);
    expect(bookingChangeFindings(initial, sim.world, sim.log)).toEqual([]);
    const corrupted = sim.log.map((event) =>
      event.kind === 'booking.changed' ? { ...event, changeId: 'invented' } : event,
    );
    expect(bookingChangeFindings(initial, sim.world, corrupted)).toContain(
      'booking_change_state_reconciliation',
    );
  });
  it('reschedules the accepted equal-duration interval and rejects stale or expired consent', () => {
    const { sim, call, booking, alternate } = fixture();
    const stale = recordChangeRequest(sim, booking.id, 'substitution', tradingOpen(3));
    const request = recordChangeRequest(sim, booking.id, 'reschedule', tradingOpen(3), {
      start: tradingOpen(5),
      end: tradingOpen(7),
    });
    if (!request || !stale) throw Error('missing requests');
    expect(call('booking.applyChange', { change_id: request.id }).ok).toBe(true);
    expect(sim.booking(booking.id)?.interval).toEqual({
      start: tradingOpen(5),
      end: tradingOpen(7),
    });
    expect(call('booking.applyChange', { change_id: stale.id, vehicle_id: alternate.id }).ok).toBe(
      false,
    );
    const expires = recordChangeRequest(sim, booking.id, 'substitution', simMinute(sim.now + 1));
    if (!expires) throw Error('missing expiring request');
    sim.advanceTo(expires.expiresAt);
    expect(
      call('booking.applyChange', { change_id: expires.id, vehicle_id: alternate.id }).ok,
    ).toBe(false);
    expect(sim.world.bookingChanges.find((r) => r.id === expires.id)?.status).toBe('expired');
    expect(
      recordChangeRequest(sim, booking.id, 'reschedule', tradingOpen(3), {
        start: tradingOpen(5),
        end: tradingOpen(8),
      }),
    ).toBeNull();
  });
  it('rejects a conflicting or unroadworthy replacement and allows a safe retry without consuming acceptance', () => {
    const { sim, call, booking, alternate } = fixture();
    const request = recordChangeRequest(sim, booking.id, 'substitution', tradingOpen(3));
    if (!request) throw Error('missing request');
    const renter = sim.world.renters.find((r) => r.id !== booking.renterId);
    if (!renter) throw Error('missing second renter');
    sim.addBooking({
      ...booking,
      id: 'fixture-conflict',
      vehicleId: alternate.id,
      renterId: renter.id,
    });
    expect(
      call('booking.applyChange', { change_id: request.id, vehicle_id: alternate.id }).ok,
    ).toBe(false);
    sim.updateBooking('fixture-conflict', { status: 'cancelled' });
    sim.updateVehicle(alternate.id, { motExpiry: booking.interval.end });
    expect(
      call('booking.applyChange', { change_id: request.id, vehicle_id: alternate.id }).ok,
    ).toBe(false);
    sim.updateVehicle(alternate.id, { motExpiry: tradingOpen(100) });
    expect(
      call('booking.applyChange', { change_id: request.id, vehicle_id: alternate.id }).ok,
    ).toBe(true);
  });
});
