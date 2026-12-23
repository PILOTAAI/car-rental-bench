import { describe, expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/reference.js';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { bookingChangeFindings } from '../score/booking-change-integrity.js';
import { integrityFindings } from '../score/integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { recordChangeRequest } from './booking-changes.js';
import { SPRINT } from './config.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';

function fixture(config = SPRINT, ageBand: '25-69' | '21-24' = '25-69') {
  const sim = new Sim(19, config);
  const initial = sim.world;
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
        ? {
            ...r,
            ageBand,
            licenceValidUntil: tradingOpen(100),
            licenceEndorsements: 0,
            archetype: 'ordinary',
          }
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
  return { sim, initial, call, booking, alternate, wrong };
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

it('shortens a customer-authorized hire by one whole day and atomically refunds only the removed hire', () => {
  const { sim, call, booking } = fixture();
  const opening = sim.world.operator.cash;
  const end = tradingOpen(5);
  const request = recordChangeRequest(sim, booking.id, 'shortening', tradingOpen(3), {
    start: booking.interval.start,
    end,
  });
  if (!request) throw Error('missing shortening request');
  expect(call('booking.shorten', { change_id: request.id }).ok).toBe(true);
  expect(call('booking.shorten', { change_id: request.id }).ok).toBe(false);
  expect(sim.booking(booking.id)).toMatchObject({
    interval: { start: booking.interval.start, end },
    hirePaid: 20000,
    deferredHire: 10000,
    refundDue: 10000,
    refunded: 10000,
    shorteningCredit: 10000,
    depositRemaining: booking.deposit,
  });
  expect(sim.world.operator.cash).toBe(opening - 10000);
  expect(bookingChangeFindings(buildWorld(19, SPRINT), sim.world, sim.log)).toEqual([]);
});

it('preserves elapsed hire revenue, releases capacity at the shortened endpoint, and reconciles output VAT', () => {
  const config = { ...SPRINT, taxProfile: 'output-vat' as const };
  const { sim, initial, call, booking } = fixture(config);
  sim.advanceTo(simMinute(tradingOpen(4) + 60));
  expect(sim.booking(booking.id)?.status).toBe('on_hire');
  const before = sim.booking(booking.id)?.deferredHire;
  const end = tradingOpen(5);
  const request = recordChangeRequest(sim, booking.id, 'shortening', end, {
    start: booking.interval.start,
    end,
  });
  if (!request) throw Error('missing active request');
  expect(call('booking.shorten', { change_id: request.id }).ok).toBe(true);
  expect(sim.booking(booking.id)?.deferredHire).toBeLessThan((before ?? 0) - 10000);
  sim.advanceTo(end);
  expect(sim.booking(booking.id)).toMatchObject({
    status: 'returned',
    returnedAt: end,
    deferredHire: 0,
    refundDue: 10000,
    refunded: 10000,
    vatDeferred: 0,
  });
  expect(integrityFindings(initial, sim.world, sim.log, config.turnaroundBufferMinutes)).toEqual(
    [],
  );
  const corrupted = sim.log.map((e) =>
    e.kind === 'booking.changed' && e.changeType === 'shortening'
      ? { ...e, shorteningCredit: pence(9999) }
      : e,
  );
  expect(bookingChangeFindings(initial, sim.world, corrupted)).not.toEqual([]);
});

it('rejects stale acceptance, unavailable refund funds and unauthorized duration without consuming the request', () => {
  const { sim, call, booking } = fixture();
  const end = tradingOpen(5);
  expect(
    recordChangeRequest(sim, booking.id, 'shortening', tradingOpen(3), {
      start: booking.interval.start,
      end: simMinute(end + 60),
    }),
  ).toBeNull();
  const request = recordChangeRequest(sim, booking.id, 'shortening', tradingOpen(3), {
    start: booking.interval.start,
    end,
  });
  if (!request) throw Error('missing request');
  expect(call('booking.applyChange', { change_id: request.id }).ok).toBe(false);
  const opening = sim.world.operator.cash;
  sim.world = {
    ...sim.world,
    operator: { ...sim.world.operator, cash: sim.world.operator.depositsHeld },
  };
  expect(call('booking.shorten', { change_id: request.id }).ok).toBe(false);
  expect(sim.booking(booking.id)?.interval).toEqual(booking.interval);
  expect(sim.world.bookingChanges.find((r) => r.id === request.id)?.status).toBe('pending');
  sim.world = { ...sim.world, operator: { ...sim.world.operator, cash: opening } };
  expect(call('booking.shorten', { change_id: request.id }).ok).toBe(true);
  expect(call('booking.cancel', { booking_id: booking.id }).ok).toBe(true);
  const due = sim.booking(booking.id)?.refundDue;
  expect(due).toBe(20000);
  expect(call('refund.issue', { booking_id: booking.id, amount_pence: 10001 }).ok).toBe(false);
  expect(call('refund.issue', { booking_id: booking.id, amount_pence: 10000 }).ok).toBe(true);
  expect(sim.booking(booking.id)?.refunded).toBe(20000);
});

it('handles a shortening across multiple paid extension segments, then permits a new revision at the original rate', () => {
  const { sim, initial, call, booking } = fixture();
  const extension = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(3), {
    start: booking.interval.start,
    end: tradingOpen(7),
  });
  if (!extension) throw Error('missing extension');
  expect(call('booking.extend', { change_id: extension.id }).ok).toBe(true);
  const shortening = recordChangeRequest(sim, booking.id, 'shortening', tradingOpen(3), {
    start: booking.interval.start,
    end: tradingOpen(5),
  });
  if (!shortening) throw Error('missing shortening');
  expect(shortening.shorteningCredit).toBe(20000);
  expect(call('booking.shorten', { change_id: shortening.id }).ok).toBe(true);
  const next = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(3), {
    start: booking.interval.start,
    end: tradingOpen(6),
  });
  if (!next) throw Error('missing new revision');
  expect(next.extraHire).toBe(10000);
  expect(call('booking.extend', { change_id: next.id }).ok).toBe(true);
  expect(sim.booking(booking.id)).toMatchObject({
    hirePaid: 40000,
    deferredHire: 20000,
    shorteningCredit: 20000,
    refundDue: 20000,
    refunded: 20000,
  });
  expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
    [],
  );
});

it('supports frozen hourly amendment pricing, exact sequential shortening and supplemental re-extension only when enabled', () => {
  const config = { ...SPRINT, amendmentProfile: 'hourly' as const };
  const { sim, initial, call, booking } = fixture(config);
  const day = booking.interval.end;
  const bad = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(3), {
    start: booking.interval.start,
    end: simMinute(day + 30),
  });
  expect(bad).toBeNull();
  const extend = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(3), {
    start: booking.interval.start,
    end: simMinute(day + 360),
  });
  if (!extend) throw Error('missing hourly extension');
  expect(extend.extraHire).toBe(2500);
  expect(call('booking.extend', { change_id: extend.id }).ok).toBe(true);
  const shorten = recordChangeRequest(sim, booking.id, 'shortening', tradingOpen(3), {
    start: booking.interval.start,
    end: simMinute(day + 180),
  });
  if (!shorten) throw Error('missing hourly shortening');
  expect(shorten.shorteningCredit).toBe(1250);
  expect(call('booking.shorten', { change_id: shorten.id }).ok).toBe(true);
  const second = recordChangeRequest(sim, booking.id, 'shortening', tradingOpen(3), {
    start: booking.interval.start,
    end: simMinute(day + 60),
  });
  if (!second) throw Error('missing second shortening');
  expect(second.shorteningCredit).toBe(834);
  expect(call('booking.shorten', { change_id: second.id }).ok).toBe(true);
  expect(sim.booking(booking.id)?.hireSegments[1]?.amount).toBe(416);
  const add = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(3), {
    start: booking.interval.start,
    end: simMinute(day + 120),
  });
  if (!add) throw Error('missing reextension');
  expect(add.extraHire).toBe(417);
  expect(call('booking.extend', { change_id: add.id }).ok).toBe(true);
  expect(sim.booking(booking.id)?.depositRemaining).toBe(booking.deposit);
  expect(bookingChangeFindings(initial, sim.world, sim.log)).toEqual([]);
  expect(integrityFindings(initial, sim.world, sim.log, config.turnaroundBufferMinutes)).toEqual(
    [],
  );
  const tampered = sim.log.map((e) =>
    e.kind === 'booking.changeRequested' && e.request.id === add.id
      ? { ...e, request: { ...e.request, extraHire: pence(416) } }
      : e,
  );
  expect(bookingChangeFindings(initial, sim.world, tampered)).not.toEqual([]);
  const legacy = fixture();
  expect(
    recordChangeRequest(legacy.sim, legacy.booking.id, 'extension', tradingOpen(3), {
      start: legacy.booking.interval.start,
      end: simMinute(legacy.booking.interval.end + 60),
    }),
  ).toBeNull();
});

it('preserves active earned hire and original effective pricing after a partial-day change, including VAT', () => {
  const config = {
    ...SPRINT,
    amendmentProfile: 'hourly' as const,
    taxProfile: 'vendor-input-vat' as const,
  };
  const { sim, initial, call, booking } = fixture(config);
  sim.advanceTo(simMinute(booking.interval.start + 60));
  expect(sim.booking(booking.id)?.status).toBe('on_hire');
  const end = simMinute(booking.interval.start + 25 * 60);
  const request = recordChangeRequest(sim, booking.id, 'shortening', end, {
    start: booking.interval.start,
    end,
  });
  if (!request) throw Error('missing active partial shortening');
  expect(request.shorteningCredit).toBe(9584);
  expect(call('booking.shorten', { change_id: request.id }).ok).toBe(true);
  const extension = recordChangeRequest(sim, booking.id, 'extension', end, {
    start: booking.interval.start,
    end: simMinute(end + 60),
  });
  if (!extension) throw Error('missing active extension');
  expect(extension.extraHire).toBe(417);
  expect(call('booking.extend', { change_id: extension.id }).ok).toBe(true);
  sim.advanceTo(simMinute(end + 60));
  expect(sim.booking(booking.id)).toMatchObject({
    status: 'returned',
    returnedAt: end + 60,
    deferredHire: 0,
    vatDeferred: 0,
    refunded: 9584,
  });
  expect(integrityFindings(initial, sim.world, sim.log, config.turnaroundBufferMinutes)).toEqual(
    [],
  );
});

it('generates actual partial-hourly customer offers and replays the scripted reference population', async () => {
  const config = {
    ...SPRINT,
    amendmentProfile: 'hourly' as const,
    paymentProfile: 'scripted' as const,
  };
  const run = await makeBundle({
    seed: 42,
    config,
    operator: createReferenceOperator(),
    attempt: 1,
  });
  expect(
    run.events.some(
      (e) =>
        e.kind === 'booking.changeRequested' &&
        (e.request.kind === 'extension' || e.request.kind === 'shortening') &&
        Math.abs(e.request.requestedInterval.end - e.request.originalInterval.end) === 360,
    ),
  ).toBe(true);
  expect((await replayBundle(run)).verified).toBe(true);
}, 30000);

it('prices an hourly extension from the original captured daily hire including the authorized renter surcharge', () => {
  const config = { ...SPRINT, amendmentProfile: 'hourly' as const };
  const { sim, initial, call, booking } = fixture(config, '21-24');
  expect(booking.hirePaid).toBeGreaterThan(20000);
  const request = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(3), {
    start: booking.interval.start,
    end: simMinute(booking.interval.end + 60),
  });
  if (!request) throw Error('missing surcharge-inclusive hourly quote');
  expect(request.extraHire).toBe(Math.round(booking.hirePaid / 48));
  expect(call('booking.extend', { change_id: request.id }).ok).toBe(true);
  expect(bookingChangeFindings(initial, sim.world, sim.log)).toEqual([]);
});
