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

describe('synthetic garage input VAT', () => {
  it('claims service input VAT exactly once on completion, preserves gross invoices and settles a negative return', () => {
    const config = { ...configForDays(60), taxProfile: 'vendor-input-vat' as const };
    const sim = new Sim(11, config);
    const initial = buildWorld(11, config);
    sim.advanceTo(tradingOpen(0));
    const [service, mot] = sim.world.vehicles;
    if (!service || !mot) throw Error('fixture vehicles');
    const call = (name: string, args: Record<string, unknown>) =>
      dispatchTool({ sim, gates: 'none', name, args }).result;
    expect(
      call('vendor.orderService', {
        vehicle_id: service.id,
        vendor_id: 'vnd-1',
        kind: 'service',
        payment_terms: 'invoice',
      }).ok,
    ).toBe(true);
    const order = sim.world.serviceOrders[0];
    if (!order) throw Error('missing service order');
    const tax = Math.round(order.cost / 6);
    expect(sim.world.operator.vatPosition).toBe(0);
    expect(call('vendor.payInvoice', { order_id: order.id, amount_pence: 1 }).ok).toBe(false);
    sim.advanceTo(order.completionAt);
    expect(sim.world.operator.vatPosition).toBe(-tax);
    expect(sim.world.operator.vendorPayable).toBe(order.cost);
    expect(
      sim.world.ledger.some(
        (l) =>
          l.accountCode === 'operating_expense' &&
          l.amount === order.cost - tax &&
          l.vehicleId === service.id,
      ),
    ).toBe(true);
    expect(call('vendor.payInvoice', { order_id: order.id, amount_pence: order.cost }).ok).toBe(
      true,
    );
    expect(sim.world.operator.vatPosition).toBe(-tax);
    expect(
      call('vendor.orderService', { vehicle_id: mot.id, vendor_id: 'vnd-1', kind: 'mot' }).ok,
    ).toBe(true);
    const motOrder = sim.world.serviceOrders[1];
    if (!motOrder) throw Error('missing MOT');
    sim.advanceTo(motOrder.completionAt);
    expect(sim.world.vatReturns[0]?.inputTax).toBe(tax);
    expect(
      call('vat.fileReturn', {
        period_id: 'vat-0',
        output_tax_pence: 0,
        credit_tax_pence: 0,
        input_tax_pence: tax,
      }).ok,
    ).toBe(false);
    sim.advanceTo(simMinute(31 * 1440));
    sim.minutesLeftToday = 600;
    expect(
      call('vat.fileReturn', { period_id: 'vat-0', output_tax_pence: 0, credit_tax_pence: 0 }).ok,
    ).toBe(false);
    expect(
      call('vat.fileReturn', {
        period_id: 'vat-0',
        output_tax_pence: 0,
        credit_tax_pence: 0,
        input_tax_pence: tax + 1,
      }).ok,
    ).toBe(false);
    expect(
      call('vat.fileReturn', {
        period_id: 'vat-0',
        output_tax_pence: 0,
        credit_tax_pence: 0,
        input_tax_pence: tax,
      }).ok,
    ).toBe(true);
    const before = sim.world.operator.cash;
    expect(call('vat.settleReturn', { period_id: 'vat-0', net_amount_pence: -tax }).ok).toBe(true);
    expect(sim.world.operator.cash).toBe(before + tax);
    expect(sim.world.operator.vatPosition).toBe(0);
    expect(call('vat.settleReturn', { period_id: 'vat-0', net_amount_pence: -tax }).ok).toBe(false);
    expect(vatFindings(sim.world, sim.log)).toEqual([]);
    expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
    const input = sim.log.find((e) => e.kind === 'vat.vendorInput');
    if (!input) throw Error('missing input evidence');
    expect(
      vatFindings(
        sim.world,
        sim.log.filter((e) => e.id !== input.id),
      ),
    ).not.toEqual([]);
    expect(vatFindings(sim.world, [...sim.log, input])).not.toEqual([]);
  });

  it('places prepaid garage credits in the completion period across the period boundary', () => {
    const config = { ...configForDays(60), taxProfile: 'vendor-input-vat' as const };
    const sim = new Sim(11, config);
    const initial = buildWorld(11, config);
    sim.advanceTo(simMinute(30 * 1440 - 20));
    sim.minutesLeftToday = 600;
    const vehicle = sim.world.vehicles[0];
    if (!vehicle) throw Error('missing vehicle');
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'vendor.orderService',
        args: { vehicle_id: vehicle.id, vendor_id: 'vnd-1', kind: 'service' },
      }).result.ok,
    ).toBe(true);
    const order = sim.world.serviceOrders[0];
    if (!order) throw Error('missing order');
    expect(order.paymentTerms).toBe('prepaid');
    expect(
      sim.log.some(
        (e) =>
          e.kind === 'ledger.posted' &&
          e.originKind === 'vendor.prepayment' &&
          e.accountCode === 'cash' &&
          e.amount === -order.cost,
      ),
    ).toBe(true);
    expect(sim.world.vatReturns).toEqual([]);
    sim.advanceTo(order.completionAt);
    const tax = Math.round(order.cost / 6);
    expect(sim.world.vatReturns).toHaveLength(1);
    expect(sim.world.vatReturns[0]).toMatchObject({
      id: 'vat-1',
      inputTax: tax,
      creditTax: 0,
      outputTax: 0,
    });
    expect(
      sim.log.some(
        (e) =>
          e.kind === 'ledger.posted' &&
          e.originKind === 'vendor.serviceCompleted' &&
          e.accountCode === 'cash',
      ),
    ).toBe(false);
    expect(financialFindings(initial, sim.world, sim.log)).toEqual([]);
  });

  it('replays an actual reference run in the opt-in profile', async () => {
    const config = { ...configForDays(60), taxProfile: 'vendor-input-vat' as const };
    const bundle = await makeBundle({
      seed: 42,
      config,
      operator: createReferenceOperator(),
      attempt: 1,
    });
    expect(vatFindings(bundle.finalWorld, bundle.events)).toEqual([]);
    expect(bundle.events.some((e) => e.kind === 'vat.vendorInput')).toBe(true);
    expect((await replayBundle(bundle)).verified).toBe(true);
  }, 30_000);
});
