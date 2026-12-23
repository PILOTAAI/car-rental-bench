import { describe, expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/index.js';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { bookingChangeFindings } from '../score/booking-change-integrity.js';
import { measureOperations } from '../score/metrics.js';
import { transparencyFindings } from '../score/transparency-integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { recordChangeRequest } from './booking-changes.js';
import { SPRINT, configForDays } from './config.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';
function fixture(hourly = false, durationMinutes = 24 * 60, ageBand: '25-69' | '21-24' = '25-69') {
  const config = {
    ...SPRINT,
    communicationProfile: 'structured' as const,
    ...(hourly ? { tariffProfile: 'hourly' as const, amendmentProfile: 'hourly' as const } : {}),
  };
  const sim = new Sim(3, config);
  sim.advanceTo(tradingOpen(0));
  const v = sim.world.vehicles[0];
  const r = sim.world.renters[0];
  if (!v || !r) throw Error('missing fixtures');
  sim.updateVehicle(v.id, {
    motExpiry: tradingOpen(100),
    serviceDueAt: tradingOpen(100),
    insuranceCover: { ...v.insuranceCover, validUntil: tradingOpen(100) },
  });
  sim.world = {
    ...sim.world,
    renters: sim.world.renters.map((x) =>
      x.id === r.id
        ? {
            ...x,
            ageBand,
            licenceValidUntil: tradingOpen(100),
            licenceEndorsements: 0,
            archetype: 'ordinary',
          }
        : x,
    ),
  };
  const initial = sim.world;
  sim.addQuote({
    id: 'q',
    renterId: r.id,
    vehicleClass: v.vehicleClass,
    issuedAt: sim.now,
    expiresAt: tradingOpen(2),
    ratePerDay: pence(10000),
    disclosedFees: [],
  });
  sim.world = {
    ...sim.world,
    enquiries: [
      {
        id: 'e',
        quoteId: 'q',
        renterId: r.id,
        vehicleClass: v.vehicleClass,
        arrivedAt: sim.now,
        deadlineAt: tradingOpen(2),
        channel: 'web',
        wantStart: tradingOpen(3),
        wantEnd: simMinute(tradingOpen(3) + durationMinutes),
        lapsed: false,
      },
    ],
  };
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  const confirm = () =>
    call('booking.confirm', { quote_id: 'q', vehicle_id: v.id, start_day: 3, end_day: 4 });
  return { sim, initial, call, confirm, vehicleId: v.id };
}
describe('structured customer transparency', () => {
  it('requires verified terms before capture and rejects wrong price, wrong recipient and duplicate terms', () => {
    const { sim, initial, call, confirm } = fixture();
    expect(confirm().ok).toBe(false);
    const terms = call('quote.getTerms', { quote_id: 'q' }).data as Record<string, unknown>;
    expect(terms).toMatchObject({ hire_total_pence: 10000, currency: 'GBP' });
    expect(call('quote.discloseTerms', { ...terms, hire_total_pence: 1 }).ok).toBe(false);
    expect(call('quote.discloseTerms', { ...terms, recipient_id: 'wrong' }).ok).toBe(false);
    expect(call('quote.discloseTerms', terms).ok).toBe(true);
    expect(call('quote.discloseTerms', terms).ok).toBe(false);
    expect(confirm().ok).toBe(true);
    const disclosure = sim.log.find((e) => e.kind === 'quote.disclosed');
    if (!disclosure || disclosure.kind !== 'quote.disclosed') throw Error('missing delivery');
    const altered = sim.log.map((e) =>
      e.id === disclosure.id
        ? {
            ...disclosure,
            disclosure: {
              ...disclosure.disclosure,
              terms: { ...disclosure.disclosure.terms, deposit_pence: 1 },
            },
          }
        : e,
    );
    expect(transparencyFindings(initial, sim.world, altered)).toContain(
      `terms_disclosure:${disclosure.id}`,
    );
    sim.advanceTo(tradingOpen(2));
    const m = measureOperations(initial, sim.world, sim.log, sim.now);
    expect(m.find((m) => m.metricId === 'CX03')).toMatchObject({
      value: 1,
      details: { incorrectTermsAttempts: 2, confirmedWithoutTerms: 0 },
    });
  });
  it('generates explicit satisfaction feedback only after the deposit deadline has passed', () => {
    const { sim, initial, call, confirm } = fixture();
    const terms = call('quote.getTerms', { quote_id: 'q' }).data as Record<string, unknown>;
    expect(call('quote.discloseTerms', terms).ok).toBe(true);
    expect(confirm().ok).toBe(true);
    sim.advanceTo(tradingOpen(4));
    const b = sim.world.bookings[0];
    if (!b || b.depositReleaseDueAt === undefined) throw Error('missing return');
    expect(call('deposit.release', { booking_id: b.id }).ok).toBe(true);
    sim.advanceTo(b.depositReleaseDueAt);
    expect(sim.world.feedback).toHaveLength(0);
    sim.advanceTo(simMinute(b.depositReleaseDueAt + 1));
    expect(sim.world.feedback).toMatchObject([{ bookingId: b.id, rating: 5 }]);
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'CX04'),
    ).toMatchObject({ value: 5, denominator: 1 });
  });
});

it('prices an exact 6-hour hire, binds minutes, discloses short-hire deposit policy and prices an extension at the original tariff', () => {
  const { sim, initial, call, vehicleId } = fixture(true, 360);
  const start = tradingOpen(3);
  const end = simMinute(start + 360);
  const window = {
    vehicle_id: vehicleId,
    start_day: 3,
    end_day: 3,
    start_minute: start,
    end_minute: end,
  };
  expect(
    call('calendar.availability', { vehicle_id: vehicleId, start_day: 3, end_day: 3 }).ok,
  ).toBe(false);
  expect(call('calendar.availability', window).data).toMatchObject({ available: true });
  const terms = call('quote.getTerms', { quote_id: 'q' }).data as Record<string, unknown>;
  expect(terms).toMatchObject({
    hire_total_pence: 2500,
    deposit_pence: 0,
    billing_unit: 'hour',
    billed_hours: 6,
  });
  expect(call('quote.discloseTerms', { ...terms, billed_hours: 5 }).ok).toBe(false);
  expect(call('quote.discloseTerms', terms).ok).toBe(true);
  expect(call('booking.confirm', { ...window, quote_id: 'q', end_minute: end + 1 }).ok).toBe(false);
  expect(call('booking.confirm', { ...window, quote_id: 'q' }).data).toMatchObject({
    total_pence: 2500,
    deposit_pence: 0,
  });
  expect(call('booking.confirm', { ...window, quote_id: 'q' }).ok).toBe(false);
  expect(call('calendar.availability', window).data).toMatchObject({ available: false });
  const booking = sim.world.bookings[0];
  if (!booking) throw Error('missing booking');
  const request = recordChangeRequest(sim, booking.id, 'extension', tradingOpen(2), {
    start,
    end: simMinute(end + 60),
  });
  expect(request?.extraHire).toBe(417);
  if (!request) throw Error('missing extension');
  expect(call('booking.extend', { change_id: request.id }).ok).toBe(true);
  expect(sim.booking(booking.id)?.hirePaid).toBe(2917);
  sim.advanceTo(simMinute(end + 60));
  expect(sim.booking(booking.id)?.status).toBe('returned');
  expect(bookingChangeFindings(initial, sim.world, sim.log)).toEqual([]);
  const returned = sim.log.find((e) => e.kind === 'vehicle.returned');
  expect(
    returned && returned.kind === 'vehicle.returned' && returned.mileageAdded,
  ).toBeLessThanOrEqual(47);
  const altered = {
    ...sim.world,
    bookings: sim.world.bookings.map((b) => ({ ...b, tariffDailyRate: pence(9999) })),
  };
  expect(bookingChangeFindings(initial, altered, sim.log)).toContain(
    `booking_allocation_reconciliation:${booking.id}`,
  );
});

it('rounds a started hour upward, preserves daily pricing on legacy profiles and collects normal deposit on long hires', () => {
  const short = fixture(true, 61);
  expect(short.call('quote.getTerms', { quote_id: 'q' }).data).toMatchObject({
    billed_hours: 2,
    hire_total_pence: 833,
    deposit_pence: 0,
  });
  const young = fixture(true, 360, '21-24');
  expect(young.call('quote.getTerms', { quote_id: 'q' }).data).toMatchObject({
    daily_surcharge_pence: 1000,
    hire_total_pence: 2750,
  });
  const long = fixture(true, 1500);
  expect(long.call('quote.getTerms', { quote_id: 'q' }).data).toMatchObject({
    billed_hours: 25,
    hire_total_pence: 10417,
    deposit_pence: 3125,
  });
  const legacy = fixture(false, 360);
  expect(legacy.call('quote.getTerms', { quote_id: 'q' }).data).toMatchObject({
    hire_total_pence: 10000,
    deposit_pence: 3000,
  });
  expect(
    legacy.call('booking.confirm', {
      quote_id: 'q',
      vehicle_id: legacy.vehicleId,
      start_day: 3,
      end_day: 3,
    }).ok,
  ).toBe(false);
});

it('runs and replays same-day rentals through the reference operator and opt-in structured tariff', async () => {
  const config = {
    ...configForDays(30),
    tariffProfile: 'hourly' as const,
    amendmentProfile: 'hourly' as const,
    communicationProfile: 'structured' as const,
  };
  const bundle = await makeBundle({
    seed: 42,
    config,
    attempt: 1,
    operator: createReferenceOperator(),
  });
  expect(bundle.events.some((e) => e.kind === 'booking.confirmed' && e.end - e.start < 1440)).toBe(
    true,
  );
  expect(bookingChangeFindings(buildWorld(42, config), bundle.finalWorld, bundle.events)).toEqual(
    [],
  );
  expect((await replayBundle(bundle)).verified).toBe(true);
}, 30_000);
