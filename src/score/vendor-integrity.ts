import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import type { World } from '../sim/types.js';
import { pence, scalePence } from '../util/money.js';
import { MINUTES_PER_DAY } from '../util/time.js';

export function vendorFindings(world: World, events: readonly BenchEvent[]): string[] {
  const issues: string[] = [];
  const ordered = eventsOfKind(events, 'vendor.ordered');
  const completed = eventsOfKind(events, 'vendor.completed');
  const paid = eventsOfKind(events, 'vendor.invoicePaid');
  const ids = new Set<string>();
  let payable = 0;
  for (const order of world.serviceOrders) {
    if (ids.has(order.id)) issues.push(`vendor_duplicate:${order.id}`);
    ids.add(order.id);
    const requested = ordered.filter((e) => e.orderId === order.id);
    const receipt = completed.filter((e) => e.orderId === order.id);
    const payments = paid.filter((e) => e.orderId === order.id);
    const request = requested[0];
    const done = receipt[0];
    const vendor = world.vendors.find((v) => v.id === order.vendorId);
    if (
      requested.length !== 1 ||
      request?.vehicleId !== order.vehicleId ||
      request.vendorId !== order.vendorId ||
      request.serviceKind !== order.kind ||
      request.cost !== order.cost ||
      request.paymentTerms !== order.paymentTerms ||
      request.promisedAt !== order.promisedAt ||
      request.at !== order.orderedAt ||
      !vendor ||
      vendor.kind !== 'garage' ||
      order.cost !==
        (order.kind === 'recall'
          ? 0
          : scalePence(
              order.kind === 'mot' ? pence(5400) : pence(18000),
              vendor.quoteMultiplier,
            )) ||
      request.recallId !== order.recallId ||
      order.promisedAt !== order.orderedAt + (order.kind === 'mot' ? 30 : 60) ||
      order.completionAt !== order.promisedAt + (vendor.reliability < 0.65 ? 30 : 0)
    )
      issues.push(`vendor_order:${order.id}`);
    if (order.status === 'completed') {
      if (
        receipt.length !== 1 ||
        done?.vehicleId !== order.vehicleId ||
        done.vendorId !== order.vendorId ||
        done.serviceKind !== order.kind ||
        done.cost !== order.cost ||
        done.at !== order.completedAt ||
        done.at !== order.completionAt ||
        done.invoiceDueAt !== order.invoiceDueAt ||
        done.invoiceDueAt !==
          (order.paymentTerms === 'invoice' ? done.at + 7 * MINUTES_PER_DAY : null) ||
        (order.kind !== 'recall' &&
          done.newDueAt !== done.at + (order.kind === 'mot' ? 365 : 120) * MINUTES_PER_DAY) ||
        done.recallId !== order.recallId ||
        done.at < order.orderedAt
      )
        issues.push(`vendor_receipt:${order.id}`);
    } else if (receipt.length !== 0 || order.completedAt !== null || order.invoiceDueAt !== null)
      issues.push(`vendor_incomplete:${order.id}`);
    const expected =
      order.paymentTerms === 'prepaid'
        ? order.cost
        : payments.reduce((sum, e) => sum + e.amount, 0);
    if (
      order.paidAmount !== expected ||
      expected > order.cost ||
      payments.some(
        (e) => e.amount <= 0 || order.completedAt === null || e.at < order.completedAt,
      ) ||
      (order.paymentTerms === 'prepaid' && payments.length > 0)
    )
      issues.push(`vendor_payment:${order.id}`);
    if (order.status === 'completed' && order.paymentTerms === 'invoice')
      payable += order.cost - order.paidAmount;
  }
  const active = new Map<string, string>();
  for (const event of events) {
    if (event.kind === 'vendor.ordered') {
      const vendor = world.vendors.find((v) => v.id === event.vendorId);
      const activeOrders = [...active.keys()].filter(
        (id) => world.serviceOrders.find((o) => o.id === id)?.vendorId === event.vendorId,
      );
      if (
        !vendor ||
        activeOrders.length >= vendor.capacity ||
        [...active.values()].includes(event.vehicleId)
      )
        issues.push(`vendor_capacity:${event.id}`);
      active.set(event.orderId, event.vehicleId);
    } else if (event.kind === 'vendor.completed') {
      if (active.get(event.orderId) !== event.vehicleId)
        issues.push(`vendor_completion_order:${event.id}`);
      active.delete(event.orderId);
    }
  }
  for (const event of [...ordered, ...completed, ...paid])
    if (!ids.has(event.orderId)) issues.push(`vendor_orphan:${event.id}`);
  for (const vehicle of world.vehicles)
    if ((vehicle.status === 'in_service') !== [...active.values()].includes(vehicle.id))
      issues.push(`vendor_vehicle_state:${vehicle.id}`);
  if (payable !== world.operator.vendorPayable) issues.push('vendor_payable_reconciliation');
  return issues;
}
