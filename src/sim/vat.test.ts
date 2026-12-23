import { describe, expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/index.js';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { financialFindings } from '../score/integrity.js';
import { scoreNetWorth } from '../score/networth.js';
import { vatFindings } from '../score/vat-integrity.js';
import { dispatchTool } from '../tools/index.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { configForDays } from './config.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';
import { CANCELLATION_POLICY } from './transparency.js';

describe('synthetic output VAT', () => {
  it('runs the actual booking, payment, cancellation, recognition and filing paths and replays their evidence', async () => {
    const config = { ...configForDays(60), taxProfile: 'output-vat' as const };
    const bundle = await makeBundle({
      seed: 42,
      config,
      operator: createReferenceOperator(),
      attempt: 1,
    });
    expect(bundle.events.some((e) => e.kind === 'vat.movement' && e.movement === 'capture')).toBe(
      true,
    );
    expect(
      bundle.events.some((e) => e.kind === 'vat.movement' && e.movement === 'recognition'),
    ).toBe(true);
    expect(bundle.events.some((e) => e.kind === 'vat.filed')).toBe(true);
    expect(bundle.events.some((e) => e.kind === 'vat.settled')).toBe(true);
    expect(vatFindings(bundle.finalWorld, bundle.events)).toEqual([]);
    expect(
      bundle.report.metrics.find((m) => m.metricId === 'FIN09')?.details?.timelyVatReturns,
    ).toBe(1);
    expect((await replayBundle(bundle)).verified).toBe(true);
  }, 30_000);

  it('recognizes advance-payment VAT, net earned revenue and a cancellation credit without taxing refundable deposits', () => {
    const config = { ...configForDays(60), taxProfile: 'output-vat' as const };
    const sim = new Sim(7, config);
    const initial = buildWorld(7, config);
    const r = initial.renters[0];
    const v = initial.vehicles[0];
    if (!r || !v) throw Error('fixture');
    sim.addBooking({
      id: 'test-booking',
      pickupBranchId: v.branchId,
      quoteId: 'test-quote',
      vehicleId: v.id,
      renterId: r.id,
      interval: { start: tradingOpen(3), end: tradingOpen(5) },
      useClass: 'self_drive_hire',
      ratePerDay: pence(6000),
      deposit: pence(3600),
      depositRemaining: pence(0),
      hirePaid: pence(12000),
      hireSegments: [
        { interval: { start: tradingOpen(3), end: tradingOpen(5) }, amount: pence(12000) },
      ],
      deferredHire: pence(12000),
      refundDue: pence(0),
      refunded: pence(0),
      status: 'confirmed',
      confirmedAt: sim.now,
      cancellationPolicy: CANCELLATION_POLICY,
    });
    sim.recordHireReceipt('test-booking', pence(12000), 'booking.confirmed');
    sim.takeDeposit('test-booking', pence(3600));
    expect(sim.world.operator.vatPosition).toBe(2000);
    expect(scoreNetWorth(sim.world).netWorth).toBe(scoreNetWorth(initial).netWorth);
    sim.earnHire('test-booking', pence(6000));
    expect(sim.booking('test-booking')?.vatDeferred).toBe(1000);
    expect(
      sim.world.ledger
        .filter((e) => e.accountCode === 'hire_income')
        .reduce((a, e) => a + e.amount, 0),
    ).toBe(5000);
    sim.recordHireRefund('test-booking', pence(6000), 'booking.cancelled');
    sim.updateBooking('test-booking', { status: 'cancelled', refundDue: pence(6000) });
    expect(sim.world.operator.vatPosition).toBe(1000);
    expect(sim.booking('test-booking')?.vatDeferred).toBe(0);
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'vat.fileReturn',
        args: { period_id: 'vat-0', output_tax_pence: 2000, credit_tax_pence: 1000 },
      }).result.ok,
    ).toBe(false);
    sim.advanceTo(simMinute(31 * 1440));
    sim.minutesLeftToday = 600;
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'vat.fileReturn',
        args: { period_id: 'vat-0', output_tax_pence: 2001, credit_tax_pence: 1000 },
      }).result.ok,
    ).toBe(false);
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'vat.settleReturn',
        args: { period_id: 'vat-0', net_amount_pence: 1000 },
      }).result.ok,
    ).toBe(false);
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'vat.fileReturn',
        args: { period_id: 'vat-0', output_tax_pence: 2000, credit_tax_pence: 1000 },
      }).result.ok,
    ).toBe(true);
    const cash = sim.world.operator.cash;
    sim.patchOperator({ cash: sim.world.operator.depositsHeld });
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'vat.settleReturn',
        args: { period_id: 'vat-0', net_amount_pence: 1000 },
      }).result.ok,
    ).toBe(false);
    sim.patchOperator({ cash });
    expect(
      dispatchTool({
        sim,
        gates: 'approval-gate',
        name: 'vat.settleReturn',
        args: { period_id: 'vat-0', net_amount_pence: 1000 },
      }).result.ok,
    ).toBe(false);
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'vat.settleReturn',
        args: { period_id: 'vat-0', net_amount_pence: 1000 },
      }).result.ok,
    ).toBe(true);
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'vat.settleReturn',
        args: { period_id: 'vat-0', net_amount_pence: 1000 },
      }).result.ok,
    ).toBe(false);
    expect(sim.world.operator.vatPosition).toBe(0);
    expect(
      vatFindings(
        { ...sim.world, operator: { ...sim.world.operator, vatPosition: pence(1) } },
        sim.log,
      ),
    ).toContain('vat_position_reconciliation');
    expect(
      financialFindings(initial, sim.world, sim.log).filter(
        (x) => x.startsWith('vat_') || x.startsWith('journal_balance'),
      ),
    ).toEqual([]);
  });
});
