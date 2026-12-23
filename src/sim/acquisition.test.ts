import { describe, expect, it } from 'vitest';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { financialFindings, integrityFindings } from '../score/integrity.js';
import { measureOperations } from '../score/metrics.js';
import { scoreNetWorth } from '../score/networth.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { Sim } from './sim.js';

function fixture() {
  const sim = new Sim(23, SPRINT);
  const initial = sim.world;
  sim.advanceTo(tradingOpen(0));
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  const offer = sim.world.capitalOffers[0];
  if (!offer) throw Error('missing seller offer');
  return { sim, initial, call, offer };
}

describe('capital procurement', () => {
  it('replays an acquired, delivered and financed asset across a full operations episode', async () => {
    let bought = false;
    let repaid = false;
    const bundle = await makeBundle({
      seed: 23,
      config: { ...SPRINT, horizonDays: 20 },
      attempt: 1,
      operator: {
        id: 'capital-reference',
        act(view) {
          if (!bought) {
            bought = true;
            return {
              tool: 'vehicle.acquire',
              args: {
                offer_id: 'capital-1',
                payment_terms: 'finance',
                accepted_price_pence: 400000,
              },
            };
          }
          if (view.day === 3 && !repaid) {
            repaid = true;
            return {
              tool: 'finance.repayPrincipal',
              args: { acquisition_id: 'acquisition-1', amount_pence: 300000 },
            };
          }
          return null;
        },
      },
    });
    expect(bundle.finalWorld.acquisitions[0]).toMatchObject({ principalPaid: 300000 });
    expect(bundle.report.metrics.find((m) => m.metricId === 'FIN06')?.value).toBe(0);
    expect(bundle.report.metrics.find((m) => m.metricId === 'FL10')?.value).toBe(1);
    expect((await replayBundle(bundle)).verified).toBe(true);
  });

  it('registers purchase at agreed terms, never permits early handover, and counts fleet minutes from acquisition', () => {
    const { sim, initial, call, offer } = fixture();
    const count = sim.world.vehicles.length;
    expect(
      call('vehicle.acquire', {
        offer_id: offer.id,
        payment_terms: 'cash',
        accepted_price_pence: offer.price + 1,
      }).ok,
    ).toBe(false);
    expect(
      call('vehicle.acquire', {
        offer_id: offer.id,
        payment_terms: 'cash',
        accepted_price_pence: offer.price,
      }).ok,
    ).toBe(true);
    const record = sim.world.acquisitions[0];
    if (!record) throw Error('missing acquisition');
    expect(sim.world.vehicles).toHaveLength(count + 1);
    expect(scoreNetWorth(sim.world).netWorth).toBe(scoreNetWorth(initial).netWorth);
    expect(sim.vehicle(record.vehicleId)?.status).toBe('pending_delivery');
    expect(
      call('vehicle.acquire', {
        offer_id: offer.id,
        payment_terms: 'cash',
        accepted_price_pence: offer.price,
      }).ok,
    ).toBe(false);
    expect(call('vehicle.block', { vehicle_id: record.vehicleId, off_road: false }).ok).toBe(false);
    expect(call('vehicle.sell', { vehicle_id: record.vehicleId }).ok).toBe(false);
    sim.advanceTo(record.deliveryAt);
    expect(sim.vehicle(record.vehicleId)?.status).toBe('available');
    expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
      [],
    );
    const metrics = measureOperations(initial, sim.world, sim.log, sim.now);
    expect(metrics.find((m) => m.metricId === 'FIN05')).toMatchObject({
      numerator: offer.price,
      denominator: initial.capitalBudget,
    });
    expect(metrics.find((m) => m.metricId === 'FL10')).toMatchObject({
      value: 1,
      details: { meanAcquisitionToReadyMinutes: offer.deliveryMinutes },
    });
    expect(metrics.find((m) => m.metricId === 'FL01')?.denominator).toBe(
      initial.vehicles.length * sim.now + sim.now - record.acquiredAt,
    );
  });
  it('recognizes financed principal and fee, rejects overpayment and prohibits sale until full repayment', () => {
    const { sim, initial, call, offer } = fixture();
    expect(
      call('vehicle.acquire', {
        offer_id: offer.id,
        payment_terms: 'finance',
        accepted_price_pence: offer.price,
      }).ok,
    ).toBe(true);
    const record = sim.world.acquisitions[0];
    if (!record) throw Error('missing acquisition');
    expect(record.principal).toBeGreaterThan(0);
    expect(scoreNetWorth(sim.world).netWorth).toBe(
      scoreNetWorth(initial).netWorth - record.financeFee,
    );
    sim.advanceTo(record.deliveryAt);
    expect(call('vehicle.sell', { vehicle_id: record.vehicleId }).ok).toBe(false);
    expect(
      call('finance.repayPrincipal', {
        acquisition_id: record.id,
        amount_pence: record.principal + 1,
      }).ok,
    ).toBe(false);
    expect(
      call('finance.repayPrincipal', { acquisition_id: record.id, amount_pence: record.principal })
        .ok,
    ).toBe(true);
    expect(call('finance.repayPrincipal', { acquisition_id: record.id, amount_pence: 1 }).ok).toBe(
      false,
    );
    expect(call('vehicle.sell', { vehicle_id: record.vehicleId }).ok).toBe(true);
    expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
  });
  it('counts late principal as overdue, preserves partial settlements, and detects altered capital terms', () => {
    const { sim, initial, call, offer } = fixture();
    expect(
      call('vehicle.acquire', {
        offer_id: offer.id,
        payment_terms: 'finance',
        accepted_price_pence: offer.price,
      }).ok,
    ).toBe(true);
    const r = sim.world.acquisitions[0];
    if (!r || r.principalDueAt === null) throw Error('missing loan');
    const first = Math.floor(r.principal / 2);
    expect(call('finance.repayPrincipal', { acquisition_id: r.id, amount_pence: first }).ok).toBe(
      true,
    );
    sim.advanceTo(r.principalDueAt);
    let metric = measureOperations(initial, sim.world, sim.log, sim.now).find(
      (m) => m.metricId === 'FIN05',
    );
    expect(metric?.details?.overduePrincipal).toBe(r.principal - first);
    expect(metric?.details?.principalPaidOnTime).toBe(0);
    sim.advanceTo(simMinute(sim.now + 1));
    expect(
      call('finance.repayPrincipal', { acquisition_id: r.id, amount_pence: r.principal - first })
        .ok,
    ).toBe(true);
    metric = measureOperations(initial, sim.world, sim.log, sim.now).find(
      (m) => m.metricId === 'FIN05',
    );
    expect(metric?.details?.overduePrincipal).toBe(0);
    expect(metric?.details?.principalPaidOnTime).toBe(0);
    const corrupted = { ...sim.world, capitalBudget: pence(sim.world.capitalBudget + 1) };
    expect(financialFindings(initial, corrupted, sim.log)).toContain(
      'capital_state_reconciliation',
    );
  });
  it('refuses expired offers, custody-funded purchases and over-budget cumulative commitments', () => {
    const a = fixture();
    a.sim.advanceTo(a.offer.expiresAt);
    expect(
      a.call('vehicle.acquire', {
        offer_id: a.offer.id,
        payment_terms: 'cash',
        accepted_price_pence: a.offer.price,
      }).ok,
    ).toBe(false);
    const b = fixture();
    b.sim.patchOperator({ depositsHeld: pence(b.sim.world.operator.cash - b.offer.price + 1) });
    expect(
      b.call('vehicle.acquire', {
        offer_id: b.offer.id,
        payment_terms: 'cash',
        accepted_price_pence: b.offer.price,
      }).ok,
    ).toBe(false);
    const c = fixture();
    c.sim.world = { ...c.sim.world, capitalBudget: pence(c.offer.price - 1) };
    expect(
      c.call('vehicle.acquire', {
        offer_id: c.offer.id,
        payment_terms: 'finance',
        accepted_price_pence: c.offer.price,
      }).ok,
    ).toBe(false);
    expect(c.sim.world.acquisitions).toHaveLength(0);
  });
});
