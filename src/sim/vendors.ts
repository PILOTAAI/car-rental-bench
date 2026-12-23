import { type Pence, addPence, pence, scalePence, subPence } from '../util/money.js';
import { MINUTES_PER_DAY, simMinute } from '../util/time.js';
import { collateralDue } from './finance-terms.js';
import { vehicleReadinessFailure } from './readiness.js';
import type { Sim } from './sim.js';
import type { ServiceOrder } from './types.js';
import { recordVendorInputVat } from './vat.js';

function update(sim: Sim, order: ServiceOrder, patch: Partial<ServiceOrder>): void {
  sim.world = {
    ...sim.world,
    serviceOrders: sim.world.serviceOrders.map((o) => (o.id === order.id ? { ...o, ...patch } : o)),
  };
}

export function orderService(
  sim: Sim,
  vehicleId: string,
  vendorId: string,
  kind: 'service' | 'mot' | 'recall',
  paymentTerms: 'prepaid' | 'invoice',
): ServiceOrder | undefined {
  const vehicle = sim.vehicle(vehicleId);
  const vendor = sim.world.vendors.find((v) => v.id === vendorId);
  if (
    !vehicle ||
    collateralDue(sim.world, vehicleId) ||
    (kind === 'recall' &&
      (!vehicle.recall || vehicle.recall.repairedAt !== null || paymentTerms !== 'prepaid')) ||
    !['available', 'off_road'].includes(vehicle.status) ||
    !vendor ||
    vendor.kind !== 'garage' ||
    sim.world.serviceOrders.filter((o) => o.vendorId === vendorId && o.status === 'in_progress')
      .length >= vendor.capacity
  )
    return undefined;
  const cost =
    kind === 'recall'
      ? pence(0)
      : scalePence(kind === 'mot' ? pence(5400) : pence(18000), vendor.quoteMultiplier);
  const promisedAt = simMinute(sim.now + (kind === 'mot' ? 30 : 60));
  const order: ServiceOrder = {
    id: `service-${sim.world.serviceOrders.length + 1}`,
    vehicleId,
    vendorId,
    kind,
    ...(kind === 'recall' && vehicle.recall ? { recallId: vehicle.recall.id } : {}),
    status: 'in_progress',
    cost,
    paymentTerms,
    paidAmount: paymentTerms === 'prepaid' ? cost : pence(0),
    orderedAt: sim.now,
    promisedAt,
    completionAt: simMinute(promisedAt + (vendor.reliability < 0.65 ? 30 : 0)),
    completedAt: null,
    invoiceDueAt: null,
  };
  if (paymentTerms === 'prepaid' && cost > 0) {
    sim.debitCash(cost);
    sim.postJournal('vendor.prepayment', [
      { accountCode: 'cash', amount: pence(-cost) },
      { accountCode: 'vendor_prepayments', amount: cost },
    ]);
  }
  sim.world = { ...sim.world, serviceOrders: [...sim.world.serviceOrders, order] };
  sim.updateVehicle(vehicleId, { status: 'in_service' });
  sim.emit({
    kind: 'vendor.ordered',
    orderId: order.id,
    vehicleId,
    vendorId,
    serviceKind: kind,
    ...(order.recallId ? { recallId: order.recallId } : {}),
    cost,
    paymentTerms,
    promisedAt,
  });
  return order;
}

export function completeServices(sim: Sim): void {
  for (const order of sim.world.serviceOrders) {
    if (order.status !== 'in_progress' || order.completionAt > sim.now) continue;
    const vehicle = sim.vehicle(order.vehicleId);
    if (!vehicle || vehicle.status !== 'in_service') throw Error('invalid service work state');
    const invoiceDueAt =
      order.paymentTerms === 'invoice' ? simMinute(sim.now + 7 * MINUTES_PER_DAY) : null;
    const inputTax =
      sim.world.taxProfile === 'vendor-input-vat' && order.kind === 'service'
        ? recordVendorInputVat(sim, order.id, order.cost)
        : pence(0);
    sim.postJournal(
      'vendor.serviceCompleted',
      [
        { accountCode: 'operating_expense', amount: pence(order.cost - inputTax) },
        ...(inputTax > 0
          ? [{ accountCode: 'vat_payable' as const, amount: pence(-inputTax) }]
          : []),
        {
          accountCode: order.paymentTerms === 'prepaid' ? 'vendor_prepayments' : 'vendor_payable',
          amount: order.paymentTerms === 'prepaid' ? pence(-order.cost) : order.cost,
        },
      ],
      order.vehicleId,
    );
    if (order.paymentTerms === 'invoice')
      sim.patchOperator({ vendorPayable: addPence(sim.world.operator.vendorPayable, order.cost) });
    const recall = vehicle.recall;
    if (
      order.kind === 'recall' &&
      (!recall || recall.id !== order.recallId || recall.repairedAt !== null)
    )
      throw Error('recall receipt mismatch');
    const due =
      order.kind === 'recall' && recall
        ? recall.dueAt
        : simMinute(sim.now + (order.kind === 'mot' ? 365 : 120) * MINUTES_PER_DAY);
    const serviced = {
      condition: Math.min(
        100,
        vehicle.condition + (order.kind === 'recall' ? 0 : order.kind === 'mot' ? 3 : 22),
      ),
      status: 'available' as const,
      ...(order.kind === 'recall' && recall
        ? { recall: { ...recall, repairedAt: sim.now } }
        : order.kind === 'mot'
          ? { motExpiry: due }
          : { serviceDueAt: due }),
    };
    sim.updateVehicle(vehicle.id, {
      ...serviced,
      status:
        vehicleReadinessFailure({ ...vehicle, ...serviced }, sim.now) === null
          ? 'available'
          : 'off_road',
    });
    update(sim, order, { status: 'completed', completedAt: sim.now, invoiceDueAt });
    sim.emit({
      kind: 'vendor.completed',
      orderId: order.id,
      vehicleId: vehicle.id,
      vendorId: order.vendorId,
      serviceKind: order.kind,
      ...(order.recallId ? { recallId: order.recallId } : {}),
      cost: order.cost,
      previousDueAt:
        order.kind === 'recall' && recall
          ? recall.dueAt
          : order.kind === 'mot'
            ? vehicle.motExpiry
            : vehicle.serviceDueAt,
      newDueAt: due,
      invoiceDueAt,
    });
    if (order.kind === 'recall' && recall)
      sim.emit({
        kind: 'recall.repaired',
        vehicleId: vehicle.id,
        recallId: recall.id,
        serviceOrderId: order.id,
      });
  }
}

export function payVendorInvoice(sim: Sim, orderId: string, amount: Pence): boolean {
  const order = sim.world.serviceOrders.find((o) => o.id === orderId);
  if (
    !order ||
    order.status !== 'completed' ||
    order.paymentTerms !== 'invoice' ||
    amount <= 0 ||
    amount > order.cost - order.paidAmount ||
    amount > sim.world.operator.cash - sim.world.operator.depositsHeld
  )
    return false;
  sim.debitCash(amount);
  sim.patchOperator({ vendorPayable: subPence(sim.world.operator.vendorPayable, amount) });
  sim.postJournal('vendor.invoicePaid', [
    { accountCode: 'cash', amount: pence(-amount) },
    { accountCode: 'vendor_payable', amount: pence(-amount) },
  ]);
  update(sim, order, { paidAmount: addPence(order.paidAmount, amount) });
  sim.emit({ kind: 'vendor.invoicePaid', orderId: order.id, amount });
  return true;
}
