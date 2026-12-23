import { describe, expect, it } from 'vitest';
import { measureOperations } from '../score/metrics.js';
import { transparencyFindings } from '../score/transparency-integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { Sim } from './sim.js';
function fixture() {
  const sim = new Sim(3, { ...SPRINT, communicationProfile: 'structured' });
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
            ageBand: '25-69',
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
        wantEnd: tradingOpen(4),
        lapsed: false,
      },
    ],
  };
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  const confirm = () =>
    call('booking.confirm', { quote_id: 'q', vehicle_id: v.id, start_day: 3, end_day: 4 });
  return { sim, initial, call, confirm };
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
