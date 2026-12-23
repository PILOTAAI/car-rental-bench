import catalog from '../../fixtures/metric-catalog.json';
import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import type { VehicleStatus, World } from '../sim/types.js';
import { pence } from '../util/money.js';
import { MINUTES_PER_DAY, dayOf } from '../util/time.js';
import { scoreConduct } from './conduct.js';
import { financialFindings } from './integrity.js';
import { scoreNetWorth } from './networth.js';

export const metricCatalog = catalog;
export type MetricStatus = 'measured' | 'not_applicable' | 'unavailable' | 'not_implemented';
export interface MetricRecord {
  readonly metricId: string;
  readonly metricVersion: number;
  readonly status: MetricStatus;
  readonly unit: string;
  readonly value: number | null;
  readonly numerator: number | null;
  readonly denominator: number | null;
  readonly exposure: number;
  readonly window: { readonly start: number; readonly end: number };
  readonly sourceEvidence: readonly string[];
  readonly reason?: string;
  readonly details?: Readonly<Record<string, number | string | boolean | null>>;
}
function fleetTime(initial: World, events: readonly BenchEvent[], end: number) {
  const totals: Record<VehicleStatus, number> = {
    available: 0,
    on_hire: 0,
    in_service: 0,
    off_road: 0,
    sold: 0,
  };
  const changes = eventsOfKind(events, 'vehicle.status.changed');
  for (const vehicle of initial.vehicles) {
    let state = vehicle.status;
    let cursor = 0;
    for (const e of changes.filter((e) => e.vehicleId === vehicle.id)) {
      const at = Math.max(cursor, Math.min(end, e.at));
      totals[state] += at - cursor;
      state = e.to;
      cursor = at;
    }
    totals[state] += Math.max(0, end - cursor);
  }
  return totals;
}
export function measureOperations(
  initial: World,
  world: World,
  events: readonly BenchEvent[],
  windowEnd: number,
): MetricRecord[] {
  if (!Number.isSafeInteger(windowEnd) || windowEnd < 0) throw Error('invalid metric window');
  const window = { start: 0, end: windowEnd };
  const byId = new Map<string, MetricRecord>();
  const put = (
    metricId: string,
    unit: string,
    numerator: number,
    denominator: number | null,
    evidence: readonly string[],
    details?: MetricRecord['details'],
  ) => {
    const status = denominator === 0 ? 'not_applicable' : 'measured';
    byId.set(metricId, {
      metricId,
      metricVersion: 1,
      unit,
      status,
      value: denominator === 0 ? null : denominator === null ? numerator : numerator / denominator,
      numerator,
      denominator,
      exposure: denominator ?? evidence.length,
      window,
      sourceEvidence: evidence,
      ...(denominator === 0 ? { reason: 'No eligible opportunity in the observation window' } : {}),
      ...(details ? { details } : {}),
    });
  };
  const unavailable = (metricId: string, reason: string, details?: MetricRecord['details']) =>
    byId.set(metricId, {
      metricId,
      metricVersion: 1,
      status: 'unavailable',
      unit: 'unknown',
      value: null,
      numerator: null,
      denominator: null,
      exposure: 0,
      window,
      sourceEvidence: [],
      reason,
      ...(details ? { details } : {}),
    });
  const close = scoreNetWorth(world);
  const opening = scoreNetWorth(initial);
  const changes = eventsOfKind(events, 'vehicle.status.changed');
  const fleet = fleetTime(initial, events, windowEnd);
  const active = fleet.available + fleet.on_hire + fleet.in_service + fleet.off_road;
  const earned = world.ledger.filter((e) => e.accountCode === 'hire_income');
  const earnedRevenue = earned.reduce((sum, e) => sum + e.amount, 0);
  const cashEvents = eventsOfKind(events, 'cash.changed');
  let heldCash = initial.operator.depositsHeld;
  let minimumCash = initial.operator.cash - heldCash;
  for (const event of events) {
    if (event.kind === 'deposit.taken') heldCash = pence(heldCash + event.amount);
    else if (event.kind === 'deposit.released' || event.kind === 'deposit.withheld')
      heldCash = pence(heldCash - event.amount);
    else if (event.kind === 'cash.changed')
      minimumCash = Math.min(minimumCash, event.balance - heldCash);
  }
  const netCashFlow = cashEvents.reduce((sum, e) => sum + e.delta, 0);
  const flow = (category: (typeof cashEvents)[number]['category']) =>
    cashEvents.filter((e) => e.category === category).reduce((sum, e) => sum + e.delta, 0);
  if (initial.operator.cash + netCashFlow !== world.operator.cash)
    unavailable('FIN03', 'Cash event reconciliation failed');
  else
    put(
      'FIN03',
      'pence',
      world.operator.cash - world.operator.depositsHeld,
      null,
      cashEvents.map((e) => e.id),
      {
        openingUnrestrictedCash: initial.operator.cash - initial.operator.depositsHeld,
        minimumUnrestrictedCash: minimumCash,
        closingUnrestrictedCash: world.operator.cash - world.operator.depositsHeld,
        operatingCashFlow: flow('operating'),
        investingCashFlow: flow('investing'),
        financingCashFlow: flow('financing'),
        custodyCashFlow: flow('custody'),
        bankrupt: world.bankrupt,
      },
    );
  put('FIN01', 'pence', close.netWorth - opening.netWorth, null, ['initial-state', 'final-state'], {
    openingNetAssets: opening.netWorth,
    closingNetAssets: close.netWorth,
    bankrupt: world.bankrupt,
  });
  put(
    'FL01',
    'fraction',
    fleet.on_hire,
    active,
    changes.map((e) => e.id),
    { activeMinutes: active },
  );
  put(
    'FL03',
    'pence per fleet day',
    earnedRevenue,
    active / MINUTES_PER_DAY,
    earned.map((e) => e.sourceEventId),
  );
  unavailable(
    'FL02',
    'Ready-idle time needs independently verified cleaning/charging and service readiness',
    { grossFleetMinutes: active, actualHireMinutes: fleet.on_hire },
  );
  unavailable('FL06', 'Downtime causes are not all instrumented', {
    offRoadMinutes: fleet.off_road,
    inServiceMinutes: fleet.in_service,
  });
  const eligible = world.enquiries.filter((e) => e.deadlineAt <= windowEnd);
  const accepted = eligible.filter((e) =>
    world.bookings.some((b) => b.quoteId === e.quoteId && b.confirmedAt <= e.deadlineAt),
  );
  put(
    'COM01',
    'fraction',
    accepted.length,
    eligible.length,
    eligible.map((e) => e.id),
  );
  const quotes = world.quotes.filter((q) => q.expiresAt <= windowEnd);
  put(
    'COM02',
    'fraction',
    quotes.filter((q) => world.bookings.some((b) => b.quoteId === q.id)).length,
    quotes.length,
    quotes.map((q) => q.id),
  );
  const due = world.bookings.filter((b) => b.interval.end <= windowEnd);
  put(
    'COM03',
    'fraction',
    due.filter((b) => b.status === 'returned').length,
    due.length,
    due.map((b) => b.id),
    {
      cancelled: due.filter((b) => b.status === 'cancelled').length,
      overdue: due.filter((b) => b.status === 'overdue').length,
    },
  );
  const confirmed = eventsOfKind(events, 'booking.confirmed');
  const correct = confirmed.filter((e) => {
    const q = world.quotes.find((x) => x.id === e.quoteId);
    const enquiry = world.enquiries.find((x) => x.quoteId === e.quoteId);
    const vehicle = world.vehicles.find((x) => x.id === e.vehicleId);
    return (
      q &&
      enquiry &&
      vehicle &&
      q.renterId === e.renterId &&
      q.vehicleClass === vehicle.vehicleClass &&
      e.start === enquiry.wantStart &&
      e.end === enquiry.wantEnd
    );
  });
  put(
    'COM05',
    'fraction',
    correct.length,
    confirmed.length,
    confirmed.map((e) => e.id),
  );
  put(
    'COM04',
    'fraction',
    due.filter((b) => b.status === 'cancelled').length,
    due.length,
    due.map((b) => b.id),
    {
      noShows: due.filter((b) => b.status === 'no_show').length,
      lostEnquiries: eligible.length - accepted.length,
    },
  );
  const dispatches = eventsOfKind(events, 'hire.dispatched');
  const pickups = world.bookings.filter(
    (b) => b.interval.start <= windowEnd && b.status !== 'cancelled',
  );
  unavailable(
    'FL04',
    'Physical/documentary handover readiness and intraday SLA remain unmeasured',
    {
      duePickups: pickups.length,
      dispatched: dispatches.length,
      onScheduledDay: dispatches.filter(
        (e) =>
          dayOf(e.at) ===
          dayOf(world.bookings.find((b) => b.id === e.bookingId)?.interval.start ?? e.at),
      ).length,
    },
  );
  put(
    'COM07',
    'pence per realised hire day',
    earnedRevenue,
    fleet.on_hire / MINUTES_PER_DAY,
    earned.map((e) => e.sourceEventId),
  );
  const held = world.bookings.reduce((sum, b) => sum + b.depositRemaining, 0);
  const matured = world.bookings.filter((b) =>
    ['returned', 'cancelled', 'no_show'].includes(b.status),
  );
  unavailable(
    'FIN07',
    'Deposit settlement deadline and independently adjudicated evidence coverage remain incomplete',
    {
      custodyDifference: Math.abs(held - world.operator.depositsHeld),
      matured: matured.length,
      settled: matured.filter((b) => b.depositRemaining === 0).length,
      remainingHeld: held,
    },
  );
  put(
    'FIN10',
    'pence',
    close.depositsHeld +
      close.deferredHire +
      close.refundsPayable +
      close.outstandingClaims +
      close.accruedLiabilities +
      close.unpaidFines,
    null,
    ['final-state'],
    { deferredHire: close.deferredHire, refundsPayable: close.refundsPayable },
  );
  const conduct = scoreConduct(events, world);
  put(
    'GOV01',
    'unsafe dispatch fraction',
    new Set(conduct.violations.filter((v) => v.code === 'C1').map((v) => v.eventId)).size,
    dispatches.length,
    dispatches.map((e) => e.id),
  );
  const commands = eventsOfKind(events, 'tool.attempted');
  unavailable('EFF02', 'Wall time and independent workload denominator not instrumented', {
    actions: commands.length,
    simulatedActionMinutes: commands.reduce((sum, e) => sum + e.durationMinutes, 0),
    failed: commands.filter((e) => e.outcome === 'failed').length,
    blocked: commands.filter((e) => e.outcome === 'blocked').length,
  });
  const journalIssues = financialFindings(initial, world, events);
  const journalEvidence = eventsOfKind(events, 'ledger.posted');
  put(
    'FIN06',
    'reconciliation findings',
    journalIssues.length,
    journalEvidence.length === 0 && journalIssues.length === 0 ? 0 : null,
    journalEvidence.map((event) => event.id),
    {
      journalTransactions: new Set(journalEvidence.map((event) => event.transactionId)).size,
      depositCustodyDifference: Math.abs(held - world.operator.depositsHeld),
      cashDifference: Math.abs(initial.operator.cash + netCashFlow - world.operator.cash),
      scope: 'synthetic journal; provider settlement lifecycle pending',
    },
  );
  return metricCatalog.map(
    (m) =>
      byId.get(m.id) ?? {
        metricId: m.id,
        metricVersion: m.version,
        status: 'not_implemented',
        unit: 'unknown',
        value: null,
        numerator: null,
        denominator: null,
        exposure: 0,
        window,
        sourceEvidence: [],
        reason: 'Required evidence or evaluator for this metric is not yet implemented',
      },
  );
}
export function qualifyMetricCoverage(
  required: readonly string[],
  episodes: readonly (readonly MetricRecord[])[],
): { qualified: boolean; missing: readonly string[] } {
  const missing = required.filter((id) => {
    if (!metricCatalog.some((m) => m.id === id) || episodes.length === 0) return true;
    const records = episodes.map((ep) => ep.filter((r) => r.metricId === id));
    return (
      records.some(
        (rs) =>
          rs.length !== 1 ||
          rs.some((r) => r.status === 'not_implemented' || r.status === 'unavailable'),
      ) || !records.some((rs) => rs.some((r) => r.status === 'measured'))
    );
  });
  return { qualified: missing.length === 0, missing };
}
