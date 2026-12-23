import { describe, expect, it } from 'vitest';
import { integrityFindings } from '../score/integrity.js';
import { measureOperations } from '../score/metrics.js';
import { dispatchTool } from '../tools/index.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';

function fixture() {
  const sim = new Sim(11, SPRINT);
  const initial = buildWorld(11, SPRINT);
  sim.advanceTo(tradingOpen(0));
  const vehicle = sim.world.vehicles[0];
  if (!vehicle) throw Error('fixture vehicle');
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  return { sim, initial, vehicle, call };
}

describe('vendor operations', () => {
  it('holds a vehicle during prepaid service, recognizes the expense on completion and refuses duplicate work or disposal', () => {
    const { sim, initial, vehicle, call } = fixture();
    sim.world = {
      ...sim.world,
      vendors: sim.world.vendors.map((v) => (v.id === 'vnd-1' ? { ...v, reliability: 0.5 } : v)),
    };
    const args = { vehicle_id: vehicle.id, vendor_id: 'vnd-1', kind: 'service' };
    expect(call('vendor.orderService', args).ok).toBe(true);
    const order = sim.world.serviceOrders[0];
    expect(order).toBeDefined();
    if (!order) throw Error('missing service order');
    expect(sim.vehicle(vehicle.id)).toMatchObject({
      status: 'in_service',
      condition: vehicle.condition,
    });
    expect(call('vendor.orderService', args).ok).toBe(false);
    expect(call('vehicle.block', { vehicle_id: vehicle.id, off_road: false }).ok).toBe(false);
    expect(call('vehicle.sell', { vehicle_id: vehicle.id }).ok).toBe(false);
    expect(
      sim.world.ledger.some(
        (line) => line.accountCode === 'vendor_prepayments' && line.amount === order.cost,
      ),
    ).toBe(true);
    if (sim.now < order.completionAt) sim.advanceTo(order.completionAt);
    expect(sim.world.serviceOrders[0]?.status).toBe('completed');
    expect(sim.vehicle(vehicle.id)?.condition).toBe(Math.min(100, vehicle.condition + 22));
    expect(
      sim.world.ledger.some(
        (line) => line.accountCode === 'vendor_prepayments' && line.amount === -order.cost,
      ),
    ).toBe(true);
    expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
      [],
    );
  });

  it('does not pay an invoice before receipt, settles only its remaining balance, and preserves MOT/service deadlines separately', () => {
    const { sim, initial, vehicle, call } = fixture();
    expect(
      call('vendor.orderService', {
        vehicle_id: vehicle.id,
        vendor_id: 'vnd-1',
        kind: 'mot',
        payment_terms: 'invoice',
      }).ok,
    ).toBe(true);
    const order = sim.world.serviceOrders[0];
    if (!order) throw Error('no order');
    const cash = sim.world.operator.cash;
    expect(call('vendor.payInvoice', { order_id: order.id, amount_pence: 1 }).ok).toBe(false);
    if (sim.now < order.completionAt) sim.advanceTo(order.completionAt);
    expect(sim.vehicle(vehicle.id)?.serviceDueAt).toBe(vehicle.serviceDueAt);
    expect(sim.vehicle(vehicle.id)?.motExpiry).toBeGreaterThan(vehicle.motExpiry);
    expect(sim.world.operator.cash).toBe(cash);
    expect(sim.world.operator.vendorPayable).toBe(order.cost);
    const partial = Math.floor(order.cost / 2);
    expect(call('vendor.payInvoice', { order_id: order.id, amount_pence: partial }).ok).toBe(true);
    expect(call('vendor.payInvoice', { order_id: order.id, amount_pence: order.cost }).ok).toBe(
      false,
    );
    expect(
      call('vendor.payInvoice', { order_id: order.id, amount_pence: order.cost - partial }).ok,
    ).toBe(true);
    expect(call('vendor.payInvoice', { order_id: order.id, amount_pence: 1 }).ok).toBe(false);
    expect(sim.world.operator.vendorPayable).toBe(0);
    expect(integrityFindings(initial, sim.world, sim.log, SPRINT.turnaroundBufferMinutes)).toEqual(
      [],
    );
  });

  it('keeps delayed service blocked at its promised completion time', () => {
    const { sim, initial, vehicle, call } = fixture();
    sim.world = {
      ...sim.world,
      vendors: sim.world.vendors.map((v) => (v.id === 'vnd-1' ? { ...v, reliability: 0.5 } : v)),
    };
    expect(
      call('vendor.orderService', { vehicle_id: vehicle.id, vendor_id: 'vnd-1', kind: 'service' })
        .ok,
    ).toBe(true);
    const order = sim.world.serviceOrders[0];
    if (!order) throw Error('no order');
    sim.advanceTo(order.promisedAt);
    expect(sim.vehicle(vehicle.id)?.status).toBe('in_service');
    sim.advanceTo(simMinute(order.completionAt));
    expect(sim.world.serviceOrders[0]?.status).toBe('completed');
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'FL12'),
    ).toMatchObject({ status: 'measured', denominator: 1, value: 0 });
  });

  it('enforces finite garage capacity and permits booking when a slot is released', () => {
    const { sim, call } = fixture();
    const vehicles = sim.world.vehicles.slice(0, 3);
    const [first, second, third] = vehicles;
    if (!first || !second || !third) throw Error('missing fixture fleet');
    const order = (vehicleId: string) =>
      call('vendor.orderService', { vehicle_id: vehicleId, vendor_id: 'vnd-1', kind: 'service' });
    expect(order(first.id).ok).toBe(true);
    expect(order(second.id).ok).toBe(true);
    expect(order(third.id).ok).toBe(false);
    const next = sim.world.serviceOrders[0]?.completionAt;
    if (next === undefined) throw Error('missing service completion');
    if (sim.now < next) sim.advanceTo(next);
    expect(order(third.id).ok).toBe(true);
  });
});
