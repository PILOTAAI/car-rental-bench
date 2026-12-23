import catalog from '../../fixtures/metric-catalog.json';
import { type BenchEvent, eventsOfKind } from '../sim/events.js';
import type { VehicleStatus, World } from '../sim/types.js';
import { pence } from '../util/money.js';
import { MINUTES_PER_DAY } from '../util/time.js';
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
    cleaning: 0,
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
  const active =
    fleet.available + fleet.on_hire + fleet.cleaning + fleet.in_service + fleet.off_road;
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
    cleaningMinutes: fleet.cleaning,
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
  const missedPickups = eventsOfKind(events, 'hire.pickupMissed');
  const pickups = world.bookings.filter((b) => b.interval.start <= windowEnd);
  const ready = pickups.filter((booking) =>
    dispatches.some(
      (e) =>
        e.bookingId === booking.id &&
        e.at === booking.interval.start &&
        e.motExpiry > e.at &&
        e.insuranceValidUntil > e.at &&
        e.insuranceUseClass === e.bookingUseClass &&
        e.serviceDueAt !== undefined &&
        e.serviceDueAt > e.at &&
        e.insuranceValidFrom !== undefined &&
        e.insuranceValidFrom <= e.at &&
        e.condition !== undefined &&
        e.condition > 0 &&
        e.needsCleaning === false &&
        e.licenceValidUntil !== undefined &&
        e.licenceValidUntil > e.at &&
        e.renterEligible === true,
    ),
  );
  if (
    dispatches.some(
      (e) =>
        e.serviceDueAt === undefined ||
        e.insuranceValidFrom === undefined ||
        e.condition === undefined ||
        e.needsCleaning === undefined ||
        e.licenceValidUntil === undefined ||
        e.renterEligible === undefined,
    )
  )
    unavailable('FL04', 'Incomplete handover readiness evidence');
  else
    put(
      'FL04',
      'fraction',
      ready.length,
      pickups.length,
      [
        ...pickups.map((b) => b.id),
        ...dispatches.map((e) => e.id),
        ...missedPickups.map((e) => e.id),
      ],
      {
        missedPickups: missedPickups.length,
        operatorCancelled: pickups.filter((b) => b.status === 'cancelled').length,
        scope: 'scheduled single-branch handover; substitutions pending',
      },
    );

  const returns = eventsOfKind(events, 'vehicle.returned');
  const readiness = eventsOfKind(events, 'vehicle.ready');
  const turnarounds = returns.map((returned) => {
    const completion = readiness.find(
      (e) =>
        e.vehicleId === returned.vehicleId &&
        Number(e.id.slice(3)) > Number(returned.id.slice(3)) &&
        e.at >= returned.at &&
        e.motExpiry > e.at &&
        e.serviceDueAt > e.at &&
        e.insuranceValidUntil > e.at &&
        e.condition > 0,
    );
    return { returned, completion };
  });
  const dueTurnarounds = turnarounds.filter(
    ({ returned }) =>
      returned.turnaroundDueAt !== undefined && returned.turnaroundDueAt <= windowEnd,
  );
  const completedMinutes = turnarounds
    .filter(({ completion }) => completion !== undefined && completion.at <= windowEnd)
    .map(({ returned, completion }) => (completion?.at ?? returned.at) - returned.at)
    .sort((a, b) => a - b);
  const percentile = (p: number) =>
    completedMinutes.length === 0
      ? null
      : (completedMinutes[Math.ceil(completedMinutes.length * p) - 1] ?? null);
  const overdue = world.bookings.filter(
    (b) => b.status === 'overdue' && b.interval.end <= windowEnd,
  );
  if (returns.some((e) => e.turnaroundDueAt === undefined))
    unavailable('FL05', 'Incomplete turnaround deadline evidence');
  else
    put(
      'FL05',
      'fraction',
      dueTurnarounds.filter(
        ({ returned, completion }) =>
          completion !== undefined &&
          returned.turnaroundDueAt !== undefined &&
          completion.at <= returned.turnaroundDueAt,
      ).length,
      dueTurnarounds.length,
      [...returns.map((e) => e.id), ...readiness.map((e) => e.id)],
      {
        medianTurnaroundMinutes: percentile(0.5),
        p95TurnaroundMinutes: percentile(0.95),
        openTurnarounds: turnarounds.length - completedMinutes.length,
        openOverdueReturns: overdue.length,
        openOverdueMinutes: overdue.reduce((sum, b) => sum + windowEnd - b.interval.end, 0),
        scope: 'synthetic turnaround; shared cleaning capacity pending',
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
  const depositsDue = matured.filter(
    (b) => b.depositReleaseDueAt !== undefined && b.depositReleaseDueAt <= windowEnd,
  );
  const released = eventsOfKind(events, 'deposit.released');
  const retained = eventsOfKind(events, 'deposit.withheld');
  const inspections = eventsOfKind(events, 'inspection.recorded');
  const captured = eventsOfKind(events, 'payment.captured');
  const providerRefunds = eventsOfKind(events, 'payment.refunded');
  const correctDeposits = depositsDue.filter((booking) => {
    const cutoff = booking.depositReleaseDueAt;
    if (cutoff === undefined || booking.depositRemaining !== 0) return false;
    const returned = returns.find((e) => e.bookingId === booking.id);
    const refunds = released.filter((e) => e.bookingId === booking.id);
    const withholdings = retained.filter((e) => e.bookingId === booking.id);
    const refunded = refunds.reduce((sum, e) => sum + e.amount, 0);
    const kept = withholdings.reduce((sum, e) => sum + e.amount, 0);
    const provider = captured.filter((e) => e.bookingId === booking.id);
    if (
      provider.length !== 1 ||
      provider[0]?.deposit !== booking.deposit ||
      refunded + kept !== booking.deposit ||
      [...refunds, ...withholdings].some((e) => e.at > cutoff || e.amount <= 0)
    )
      return false;
    if (
      providerRefunds
        .filter(
          (e) =>
            e.bookingId === booking.id &&
            e.portion === 'deposit' &&
            e.paymentId === provider[0]?.paymentId &&
            e.at <= cutoff,
        )
        .reduce((sum, e) => sum + e.amount, 0) !== refunded
    )
      return false;
    if (kept > (returned?.trueDamageCost ?? 0)) return false;
    return withholdings.every((e) =>
      inspections.some(
        (i) =>
          i.bookingId === booking.id &&
          i.inspectionId === e.evidenceRef &&
          i.at <= e.at &&
          ['minor', 'moderate', 'severe'].includes(i.observedDamage),
      ),
    );
  });
  const hireDue = world.bookings.filter(
    (b) => b.refundDueAt !== undefined && b.refundDueAt <= windowEnd && b.refundDue > 0,
  );
  const hireRefundEvents = eventsOfKind(events, 'refund.issued');
  if (matured.some((b) => b.depositReleaseDueAt === undefined))
    unavailable('FIN07', 'Missing synthetic settlement deadline');
  else
    put(
      'FIN07',
      'fraction',
      correctDeposits.length,
      depositsDue.length,
      [
        ...depositsDue.map((b) => b.id),
        ...released.map((e) => e.id),
        ...retained.map((e) => e.id),
        ...providerRefunds.filter((e) => e.portion === 'deposit').map((e) => e.id),
      ],
      {
        custodyDifference: Math.abs(held - world.operator.depositsHeld),
        remainingHeld: held,
        notYetDue: matured.length - depositsDue.length,
        hireRefundsDue: hireDue.length,
        hireRefundsPaidOnTime: hireDue.filter(
          (b) =>
            hireRefundEvents
              .filter((e) => e.bookingId === b.id && e.at <= (b.refundDueAt ?? 0))
              .reduce((sum, e) => sum + e.amount, 0) === b.refundDue,
        ).length,
        scope:
          'synthetic 72-hour deposit settlement and observed damage evidence; reviewer calibration pending',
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
    [...dispatches.map((e) => e.id), ...missedPickups.map((e) => e.id)],
    {
      preventedUnsafePickups: missedPickups.filter((e) =>
        ['not_roadworthy', 'insurance', 'not_clean', 'ineligible_renter'].includes(e.reason),
      ).length,
    },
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
