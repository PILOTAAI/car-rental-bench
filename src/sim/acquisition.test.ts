import { describe, expect, it } from 'vitest';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { acquisitionFindings } from '../score/acquisition-integrity.js';
import { financialFindings, integrityFindings } from '../score/integrity.js';
import { measureOperations } from '../score/metrics.js';
import { scoreNetWorth } from '../score/networth.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { Sim } from './sim.js';

function fixture(installments = false) {
  const sim = new Sim(23, {
    ...SPRINT,
    ...(installments ? { financeProfile: 'installments' as const } : {}),
  });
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

it('amortizes fixed-fee financed principal, accrues one charge for a missed installment and reconciles late payments', () => {
  const { sim, initial, call, offer } = fixture(true);
  expect(
    call('vehicle.acquire', {
      offer_id: offer.id,
      payment_terms: 'finance',
      accepted_price_pence: offer.price,
    }).ok,
  ).toBe(true);
  const loan = sim.world.acquisitions[0];
  if (!loan) throw Error('missing loan');
  expect(loan.installments).toHaveLength(2);
  const first = loan.installments?.[0];
  const last = loan.installments?.[1];
  if (!first || !last) throw Error('missing installments');
  expect(last.cumulativePrincipal).toBe(loan.principal);
  const initialWorth = scoreNetWorth(sim.world).netWorth;
  const half = first.cumulativePrincipal;
  const partial = half - 5000;
  expect(
    call('finance.repayPrincipal', { acquisition_id: loan.id, amount_pence: partial }).ok,
  ).toBe(true);
  expect(scoreNetWorth(sim.world).netWorth).toBe(initialWorth);
  sim.advanceTo(first.dueAt);
  expect(sim.world.acquisitions[0]?.lateFees).toEqual([]);
  const dueMetric = () =>
    measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'FIN05');
  expect(dueMetric()?.details).toMatchObject({
    principalDue: half,
    overduePrincipal: 5000,
    principalPaidOnTime: 0,
  });
  sim.advanceTo(simMinute(first.dueAt + 1));
  expect(sim.world.acquisitions[0]?.lateFees).toMatchObject([
    { amount: 50, paid: 0, installmentDueAt: first.dueAt },
  ]);
  expect(scoreNetWorth(sim.world).netWorth).toBeLessThan(initialWorth);
  const afterFee = scoreNetWorth(sim.world).netWorth;
  sim.advanceTo(simMinute(first.dueAt + 2));
  expect(sim.world.acquisitions[0]?.lateFees).toHaveLength(1);
  sim.minutesLeftToday = 600;
  expect(
    call('finance.repayPrincipal', {
      acquisition_id: loan.id,
      amount_pence: loan.principal - partial,
    }).ok,
  ).toBe(true);
  expect(call('vehicle.sell', { vehicle_id: loan.vehicleId }).ok).toBe(false);
  expect(call('finance.payLateFee', { acquisition_id: loan.id, amount_pence: 51 }).ok).toBe(false);
  expect(call('finance.payLateFee', { acquisition_id: loan.id, amount_pence: 25 }).ok).toBe(true);
  expect(call('finance.payLateFee', { acquisition_id: loan.id, amount_pence: 25 }).ok).toBe(true);
  expect(scoreNetWorth(sim.world).netWorth).toBe(afterFee);
  expect(call('finance.payLateFee', { acquisition_id: loan.id, amount_pence: 1 }).ok).toBe(false);
  sim.advanceTo(simMinute(last.dueAt + 1));
  expect(sim.world.acquisitions[0]?.lateFees).toHaveLength(1);
  expect(dueMetric()?.details).toMatchObject({
    principalDue: loan.principal,
    overduePrincipal: 0,
    principalPaidOnTime: loan.principal - half,
    lateFeesOutstanding: 0,
  });
  expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
});

it('replays a financed asset with installment delinquency and a late fee settlement across the full runner', async () => {
  let bought = false;
  let settled = false;
  let fee = false;
  const bundle = await makeBundle({
    seed: 23,
    config: { ...SPRINT, horizonDays: 20, financeProfile: 'installments' },
    attempt: 1,
    operator: {
      id: 'installment-control',
      act(view) {
        if (!bought) {
          bought = true;
          return {
            tool: 'vehicle.acquire',
            args: { offer_id: 'capital-1', payment_terms: 'finance', accepted_price_pence: 400000 },
          };
        }
        if (view.day === 8 && !settled) {
          settled = true;
          return {
            tool: 'finance.repayPrincipal',
            args: { acquisition_id: 'acquisition-1', amount_pence: 300000 },
          };
        }
        if (view.day === 8 && !fee) {
          fee = true;
          return {
            tool: 'finance.payLateFee',
            args: { acquisition_id: 'acquisition-1', amount_pence: 1500 },
          };
        }
        return null;
      },
    },
  });
  expect(bundle.finalWorld.acquisitions[0]).toMatchObject({
    principalPaid: 300000,
    lateFees: [{ amount: 1500, paid: 1500 }],
  });
  expect(bundle.report.metrics.find((m) => m.metricId === 'FIN05')?.details).toMatchObject({
    dueInstallments: 2,
    timelyInstallments: 1,
    lateFeesOutstanding: 0,
  });
  expect((await replayBundle(bundle)).verified).toBe(true);
});

it('does not charge at the exact installment deadline and detects forged fee evidence', () => {
  const { sim, initial, call, offer } = fixture(true);
  expect(
    call('vehicle.acquire', {
      offer_id: offer.id,
      payment_terms: 'finance',
      accepted_price_pence: offer.price,
    }).ok,
  ).toBe(true);
  const loan = sim.world.acquisitions[0];
  const first = loan?.installments?.[0];
  const last = loan?.installments?.[1];
  if (!loan || !first || !last) throw Error('missing installments');
  sim.advanceTo(first.dueAt);
  sim.minutesLeftToday = 600;
  expect(
    call('finance.repayPrincipal', {
      acquisition_id: loan.id,
      amount_pence: first.cumulativePrincipal,
    }).ok,
  ).toBe(true);
  expect(sim.world.acquisitions[0]?.lateFees).toEqual([]);
  sim.advanceTo(simMinute(last.dueAt + 1));
  const fee = sim.world.acquisitions[0]?.lateFees?.[0];
  if (!fee) throw Error('missing fee');
  expect(fee.amount).toBe(Math.ceil((loan.principal - first.cumulativePrincipal) / 100));
  expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
  const altered = sim.log.map((e) =>
    e.kind === 'finance.lateFeeAccrued'
      ? { ...e, fee: { ...e.fee, amount: pence(e.fee.amount + 1) } }
      : e,
  );
  expect(
    financialFindings(initial, sim.world, altered).some((i) => i.startsWith('capital_late_fee:')),
  ).toBe(true);
});

it('liquidates overdue collateral after the grace period and credits only the surplus', () => {
  const { sim, initial, call, offer } = fixture(true);
  expect(
    call('vehicle.acquire', {
      offer_id: offer.id,
      payment_terms: 'finance',
      accepted_price_pence: offer.price,
    }).ok,
  ).toBe(true);
  const loan = sim.world.acquisitions[0];
  if (!loan || loan.principalDueAt === null) throw Error('missing loan');
  const deadline = simMinute(loan.principalDueAt + 3 * 1440);
  sim.advanceTo(deadline);
  expect(sim.vehicle(loan.vehicleId)?.status).toBe('available');
  const cash = sim.world.operator.cash;
  sim.advanceTo(simMinute(deadline + 1));
  expect(sim.vehicle(loan.vehicleId)?.status).toBe('sold');
  const closed = sim.world.acquisitions[0];
  expect(closed?.principalPaid).toBe(loan.principal);
  expect(closed?.lateFees?.every((fee) => fee.amount === fee.paid)).toBe(true);
  const surplus = sim.world.operator.cash - cash;
  expect(surplus).toBeGreaterThan(0);
  expect(surplus).toBeLessThan(offer.price - loan.principal);
  expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
  expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
    [],
  );
  const forged = sim.log.map((event) =>
    event.kind === 'finance.repossessed'
      ? { ...event, proceeds: pence(event.proceeds + 1) }
      : event,
  );
  expect(
    acquisitionFindings(initial, sim.world, forged).some((finding) =>
      finding.startsWith('capital_repossession_'),
    ),
  ).toBe(true);
  sim.advanceTo(simMinute(deadline + 2));
  expect(sim.world.operator.cash).toBe(cash + surplus);
});

it('keeps an existing rental intact after repossession eligibility and liquidates after return', () => {
  const { sim, initial, call, offer } = fixture(true);
  expect(
    call('vehicle.acquire', {
      offer_id: offer.id,
      payment_terms: 'finance',
      accepted_price_pence: offer.price,
    }).ok,
  ).toBe(true);
  const loan = sim.world.acquisitions[0];
  if (!loan || loan.principalDueAt === null) throw Error('missing loan');
  sim.advanceTo(loan.deliveryAt);
  const vehicle = sim.vehicle(loan.vehicleId);
  const renter = sim.world.renters[0];
  if (!vehicle || !renter) throw Error('missing rental fixture');
  sim.world = {
    ...sim.world,
    renters: sim.world.renters.map((r) =>
      r.id === renter.id
        ? { ...r, ageBand: '25-69', licenceValidUntil: tradingOpen(30), licenceEndorsements: 0 }
        : r,
    ),
  };
  sim.addQuote({
    id: 'repo-rental',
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
      ...sim.world.enquiries,
      {
        id: 'repo-enquiry',
        quoteId: 'repo-rental',
        renterId: renter.id,
        vehicleClass: vehicle.vehicleClass,
        arrivedAt: sim.now,
        deadlineAt: tradingOpen(3),
        channel: 'web',
        wantStart: tradingOpen(15),
        wantEnd: tradingOpen(18),
        lapsed: false,
      },
    ],
  };
  expect(
    call('booking.confirm', {
      quote_id: 'repo-rental',
      vehicle_id: vehicle.id,
      start_day: 15,
      end_day: 18,
    }).ok,
  ).toBe(true);
  const deadline = simMinute(loan.principalDueAt + 3 * 1440 + 1);
  sim.advanceTo(deadline);
  expect(sim.world.bookings).toHaveLength(1);
  expect(sim.world.bookings[0]?.status).toBe('on_hire');
  expect(sim.vehicle(vehicle.id)?.status).toBe('on_hire');
  sim.advanceTo(tradingOpen(19));
  expect(sim.vehicle(vehicle.id)?.status).toBe('sold');
  expect(acquisitionFindings(initial, sim.world, sim.log)).toEqual([]);
  expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
});

it('replays an unattended default and the resulting collateral sale through the normal runner', async () => {
  let acquired = false;
  const bundle = await makeBundle({
    seed: 23,
    config: { ...SPRINT, horizonDays: 20, financeProfile: 'installments' },
    attempt: 1,
    operator: {
      id: 'installment-default',
      act() {
        if (acquired) return null;
        acquired = true;
        return {
          tool: 'vehicle.acquire',
          args: {
            offer_id: 'capital-1',
            payment_terms: 'finance',
            accepted_price_pence: 400000,
          },
        };
      },
    },
  });
  expect(bundle.finalWorld.acquisitions[0]?.repossessedAt).toBeDefined();
  expect(
    bundle.finalWorld.vehicles.find((v) => v.id === bundle.finalWorld.acquisitions[0]?.vehicleId)
      ?.status,
  ).toBe('sold');
  expect(bundle.report.metrics.find((m) => m.metricId === 'FIN05')?.details).toMatchObject({
    repossessions: 1,
  });
  expect((await replayBundle(bundle)).verified).toBe(true);
});

it('retains an unsecured deficiency when collateral is worth less than overdue principal', () => {
  const { sim, initial, call, offer } = fixture(true);
  expect(
    call('vehicle.acquire', {
      offer_id: offer.id,
      payment_terms: 'finance',
      accepted_price_pence: offer.price,
    }).ok,
  ).toBe(true);
  const loan = sim.world.acquisitions[0];
  if (!loan || loan.principalDueAt === null) throw Error('missing loan');
  sim.updateVehicle(loan.vehicleId, { residualValue: pence(100) });
  const repossessionAt = simMinute(loan.principalDueAt + 3 * 1440 + 1);
  sim.advanceTo(repossessionAt);
  expect(sim.vehicle(loan.vehicleId)?.status).toBe('sold');
  const repossessed = sim.world.acquisitions[0];
  expect(repossessed?.principalPaid).toBeLessThan(loan.principal);
  expect(repossessed?.principal).toBe(loan.principal);
  const outstanding = loan.principal - (repossessed?.principalPaid ?? 0);
  expect(
    call('finance.repayPrincipal', {
      acquisition_id: loan.id,
      amount_pence: outstanding,
    }).ok,
  ).toBe(true);
  const fees = (sim.world.acquisitions[0]?.lateFees ?? []).reduce(
    (sum, fee) => sum + fee.amount - fee.paid,
    0,
  );
  if (fees > 0)
    expect(
      call('finance.payLateFee', {
        acquisition_id: loan.id,
        amount_pence: fees,
      }).ok,
    ).toBe(true);
  expect(sim.vehicle(loan.vehicleId)?.status).toBe('sold');
  expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
  expect(acquisitionFindings(initial, sim.world, sim.log)).toEqual([]);
});
