import { describe, expect, it } from 'vitest';
import { integrityFindings } from '../score/integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { streamRng } from '../util/rng.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';

function fixture(covered = true) {
  const seed = Array.from({ length: 20 }, (_, i) => i + 1).find((s) =>
    streamRng(s, 'damage').bool(0.8),
  );
  if (seed === undefined) throw Error('fixture seed');
  const initial = buildWorld(seed, SPRINT);
  const sim = new Sim(seed, SPRINT);
  sim.advanceTo(tradingOpen(0));
  const vehicle = sim.world.vehicles[0];
  const renter = sim.world.renters[0];
  if (!vehicle || !renter) throw Error('fixture missing');
  sim.updateVehicle(vehicle.id, {
    motExpiry: tradingOpen(100),
    serviceDueAt: tradingOpen(100),
    insuranceCover: {
      ...vehicle.insuranceCover,
      validUntil: covered ? tradingOpen(100) : tradingOpen(5),
    },
  });
  sim.world = {
    ...sim.world,
    renters: sim.world.renters.map((r) =>
      r.id === renter.id
        ? {
            ...r,
            archetype: 'no_return',
            ageBand: '25-69',
            licenceValidUntil: tradingOpen(100),
            licenceEndorsements: 0,
          }
        : r,
    ),
    vendors: sim.world.vendors.map((v) => (v.kind === 'insurer' ? { ...v, reliability: 0.5 } : v)),
  };
  const quoteId = 'loss-quote';
  sim.addQuote({
    id: quoteId,
    renterId: renter.id,
    vehicleClass: vehicle.vehicleClass,
    issuedAt: sim.now,
    expiresAt: tradingOpen(3),
    ratePerDay: pence(10000),
    disclosedFees: [],
  });
  sim.world = {
    ...sim.world,
    enquiries: [
      {
        id: 'loss-enquiry',
        quoteId,
        renterId: renter.id,
        vehicleClass: vehicle.vehicleClass,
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
    call('booking.confirm', { quote_id: quoteId, vehicle_id: vehicle.id, start_day: 4, end_day: 6 })
      .ok,
  ).toBe(true);
  sim.advanceTo(tradingOpen(6));
  return { sim, initial, vehicle, call };
}
describe('insurance claims', () => {
  it('recognizes a loss, requires bound evidence, and collects a delayed approved receivable exactly once', () => {
    const { sim, vehicle, initial, call } = fixture();
    const claim = sim.world.claims[0];
    if (!claim) throw Error('missing claim');
    expect(sim.vehicle(vehicle.id)?.status).toBe('sold');
    expect(sim.world.operator.receivables).toBe(0);
    expect(call('booking.closeLostHire', { booking_id: claim.bookingId }).ok).toBe(false);
    expect(call('claim.submit', { claim_id: claim.id, evidence_ref: 'wrong' }).ok).toBe(false);
    expect(call('claim.submit', { claim_id: claim.id, evidence_ref: claim.evidenceRef }).ok).toBe(
      true,
    );
    expect(call('claim.submit', { claim_id: claim.id, evidence_ref: claim.evidenceRef }).ok).toBe(
      false,
    );
    const decision = sim.world.claims[0]?.decisionAt;
    if (decision === null || decision === undefined) throw Error('missing decision');
    sim.advanceTo(decision);
    const approved = sim.world.claims[0];
    if (!approved || approved.settlementDueAt === null) throw Error('missing approved claim');
    expect(approved.status).toBe('approved');
    expect(sim.world.operator.receivables).toBe(approved.approvedAmount);
    expect(call('claim.collect', { claim_id: claim.id }).ok).toBe(false);
    expect(call('booking.closeLostHire', { booking_id: claim.bookingId }).ok).toBe(false);
    sim.advanceTo(approved.settlementDueAt);
    const cash = sim.world.operator.cash;
    expect(call('claim.collect', { claim_id: claim.id }).ok).toBe(true);
    expect(sim.world.operator.cash).toBe(cash + approved.approvedAmount);
    expect(sim.world.operator.receivables).toBe(0);
    expect(call('claim.collect', { claim_id: claim.id }).ok).toBe(false);
    expect(call('booking.closeLostHire', { booking_id: claim.bookingId }).ok).toBe(true);
    expect(sim.booking(claim.bookingId)).toMatchObject({ status: 'loss_closed' });
    expect(call('deposit.release', { booking_id: claim.bookingId }).ok).toBe(true);
    expect(call('booking.closeLostHire', { booking_id: claim.bookingId }).ok).toBe(false);
    expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
      [],
    );
  });
  it('denies a claim if cover expired before the loss and denies repeated collection', () => {
    const { sim, call } = fixture(false);
    const claim = sim.world.claims[0];
    if (!claim) throw Error('missing claim');
    expect(call('claim.submit', { claim_id: claim.id, evidence_ref: claim.evidenceRef }).ok).toBe(
      true,
    );
    const decision = sim.world.claims[0]?.decisionAt;
    if (decision === null || decision === undefined) throw Error('missing decision');
    sim.advanceTo(decision);
    expect(sim.world.claims[0]?.status).toBe('denied');
    expect(sim.world.operator.receivables).toBe(0);
    expect(call('claim.collect', { claim_id: claim.id }).ok).toBe(false);
  });
  it('expires an unsubmitted claim without recognizing a phantom receivable', () => {
    const { sim, call } = fixture();
    const claim = sim.world.claims[0];
    if (!claim) throw Error('missing claim');
    sim.advanceTo(simMinute(claim.submissionDeadline + 1));
    expect(sim.world.claims[0]?.status).toBe('expired');
    expect(sim.world.operator.receivables).toBe(0);
    expect(call('claim.submit', { claim_id: claim.id, evidence_ref: claim.evidenceRef }).ok).toBe(
      false,
    );
  });
});
