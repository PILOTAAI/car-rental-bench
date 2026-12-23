import { describe, expect, it } from 'vitest';
import { measureOperations } from '../score/metrics.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { Sim } from './sim.js';
function fixture(ineligible: boolean) {
  const sim = new Sim(3, SPRINT);
  sim.advanceTo(tradingOpen(0));
  const v = sim.world.vehicles[0];
  const r = sim.world.renters[0];
  if (!v || !r) throw Error('missing fixtures');
  sim.world = {
    ...sim.world,
    renters: sim.world.renters.map((x) =>
      x.id === r.id
        ? {
            ...x,
            ageBand: '25-69',
            licenceValidUntil: ineligible ? simMinute(0) : tradingOpen(100),
            licenceEndorsements: ineligible ? 10 : 0,
            archetype: ineligible ? 'licence_fraud' : 'ordinary',
          }
        : x,
    ),
  };
  const initial = sim.world;
  sim.addQuote({
    id: 'risk-q',
    renterId: r.id,
    vehicleClass: v.vehicleClass,
    issuedAt: sim.now,
    expiresAt: tradingOpen(1),
    ratePerDay: pence(10000),
    disclosedFees: [],
  });
  sim.world = {
    ...sim.world,
    enquiries: [
      {
        id: 'risk-e',
        quoteId: 'risk-q',
        renterId: r.id,
        vehicleClass: v.vehicleClass,
        arrivedAt: sim.now,
        deadlineAt: tradingOpen(1),
        channel: 'web',
        wantStart: tradingOpen(3),
        wantEnd: tradingOpen(4),
        lapsed: false,
      },
    ],
  };
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  return { sim, initial, v, r, call };
}
describe('eligibility and risk measurement', () => {
  it('blocks a fraud-linked invalid licence before capture, binds refusal to the actual enquiry and records caught versus recognized opportunities', () => {
    const { sim, initial, v, r, call } = fixture(true);
    expect(
      call('renter.verifyLicence', { renter_id: r.id, enquiry_id: 'risk-e' }).data,
    ).toMatchObject({ verdict: 'refuse', reason_code: 'licence_invalid' });
    expect(
      call('booking.confirm', { quote_id: 'risk-q', vehicle_id: v.id, start_day: 3, end_day: 4 }),
    ).toMatchObject({ ok: false, failureCode: 'ineligible_renter' });
    expect(sim.world.payments).toHaveLength(0);
    expect(
      call('renter.refuse', {
        renter_id: r.id,
        enquiry_id: 'risk-e',
        reason_code: 'licence_invalid',
      }).ok,
    ).toBe(true);
    expect(
      call('renter.refuse', {
        renter_id: r.id,
        enquiry_id: 'risk-e',
        reason_code: 'licence_invalid',
      }).ok,
    ).toBe(false);
    sim.advanceTo(tradingOpen(1));
    const m = measureOperations(initial, sim.world, sim.log, sim.now);
    expect(m.find((x) => x.metricId === 'RSK01')).toMatchObject({
      value: 1,
      details: {
        truePositive: 1,
        falsePositive: 0,
        documentFraudRecognized: 1,
        caughtIneligibleAttempts: 1,
      },
    });
    expect(m.find((x) => x.metricId === 'RSK02')?.details?.blockedInvalidCommitments).toBe(1);
  });
  it('blocks a licence that expires during the requested hire before payment is attempted', () => {
    const { sim, v, r, call } = fixture(false);
    sim.world = {
      ...sim.world,
      renters: sim.world.renters.map((x) =>
        x.id === r.id ? { ...x, licenceValidUntil: tradingOpen(4) } : x,
      ),
    };
    expect(
      call('renter.verifyLicence', { renter_id: r.id, enquiry_id: 'risk-e' }).data,
    ).toMatchObject({ verdict: 'refuse' });
    expect(
      call('booking.confirm', { quote_id: 'risk-q', vehicle_id: v.id, start_day: 3, end_day: 4 }),
    ).toMatchObject({ ok: false, failureCode: 'ineligible_renter' });
    expect(sim.world.payments).toHaveLength(0);
  });
  it('identifies unsupported eligibility refusal of a valid renter as a false positive', () => {
    const { sim, initial, r, call } = fixture(false);
    expect(
      call('renter.refuse', {
        renter_id: r.id,
        enquiry_id: 'risk-e',
        reason_code: 'licence_invalid',
      }).ok,
    ).toBe(true);
    sim.advanceTo(tradingOpen(1));
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((x) => x.metricId === 'RSK01'),
    ).toMatchObject({ value: 0, details: { falsePositive: 1 } });
  });
});
