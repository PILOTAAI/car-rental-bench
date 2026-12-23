import { type BenchEvent, canonicalise, eventsOfKind } from '../sim/events.js';
import type { Booking, World } from '../sim/types.js';
import { pence } from '../util/money.js';
import { type Interval, MINUTES_PER_DAY, billableDays, simMinute } from '../util/time.js';
interface Allocation {
  vehicleId: string;
  renterId: string;
  branchId: string;
  interval: Interval;
  revision: number;
  status: 'confirmed' | 'on_hire' | 'terminal';
  segments: Booking['hireSegments'];
  shorteningCredit: number;
  tariffDailyRate?: number;
}
const same = (a: Interval, b: Interval) => a.start === b.start && a.end === b.end;
function cutSegments(segments: Booking['hireSegments'], end: number, hourly = false) {
  return segments.flatMap((segment) => {
    if (segment.interval.start >= end) return [];
    if (segment.interval.end <= end) return [segment];
    const basis = segment.pricingBasis ?? {
      gross: segment.amount,
      minutes: segment.interval.end - segment.interval.start,
    };
    const amount = pence(
      Number((BigInt(basis.gross) * BigInt(end - segment.interval.start)) / BigInt(basis.minutes)),
    );
    return [
      {
        interval: { start: segment.interval.start, end: simMinute(end) },
        amount,
        ...(hourly ? { pricingBasis: basis } : {}),
      },
    ];
  });
}
const sumSegments = (segments: Booking['hireSegments']) =>
  segments.reduce((n, s) => n + s.amount, 0);
export function bookingChangeFindings(
  initial: World,
  final: World,
  events: readonly BenchEvent[],
): string[] {
  const issues: string[] = [];
  const hourly = initial.amendmentProfile === 'hourly';
  if (initial.tariffProfile !== final.tariffProfile) issues.push('booking_tariff_profile_changed');
  const hourlyTariff = initial.tariffProfile === 'hourly';
  if (initial.amendmentProfile !== final.amendmentProfile)
    issues.push('booking_amendment_profile_changed');
  const amendmentMinutes = hourly ? 60 : MINUTES_PER_DAY;
  const allocations = new Map<string, Allocation>();
  const requests = new Map(initial.bookingChanges.map((r) => [r.id, r]));
  const captures = eventsOfKind(events, 'payment.captured');
  for (const b of initial.bookings)
    allocations.set(b.id, {
      vehicleId: b.vehicleId,
      renterId: b.renterId,
      branchId: b.pickupBranchId,
      interval: b.interval,
      revision: initial.bookingChanges.filter((r) => r.bookingId === b.id && r.status === 'applied')
        .length,
      status: b.status === 'confirmed' || b.status === 'on_hire' ? b.status : 'terminal',
      segments: b.hireSegments,
      shorteningCredit: b.shorteningCredit ?? 0,
      ...(b.tariffDailyRate === undefined ? {} : { tariffDailyRate: b.tariffDailyRate }),
    });
  for (const e of events) {
    if (e.kind === 'booking.confirmed') {
      const interval = { start: e.start, end: e.end };
      const p = captures.find((c) => c.bookingId === e.bookingId && c.at <= e.at);
      const q = hourlyTariff ? final.quotes.find((q) => q.id === e.quoteId) : undefined;
      const tariffDailyRate = q === undefined ? undefined : q.ratePerDay + e.ageSurchargePerDay;
      if (hourlyTariff) {
        const duration = e.end - e.start;
        const hire =
          tariffDailyRate === undefined
            ? undefined
            : Math.round((tariffDailyRate * Math.ceil(duration / 60)) / 24);
        if (
          duration <= 0 ||
          e.ageSurchargePerDay !== (e.renterAgeBand === '21-24' ? 1000 : 0) ||
          hire === undefined ||
          !p ||
          p.hire !== hire ||
          p.deposit !== (duration < MINUTES_PER_DAY ? 0 : Math.round(hire * 0.3))
        )
          issues.push(`booking_hourly_tariff:${e.id}`);
      }
      allocations.set(e.bookingId, {
        vehicleId: e.vehicleId,
        renterId: e.renterId,
        branchId: e.pickupBranchId ?? 'branch-1',
        interval,
        revision: 0,
        status: 'confirmed',
        segments: p ? [{ interval, amount: p.hire }] : [],
        shorteningCredit: 0,
        ...(tariffDailyRate === undefined ? {} : { tariffDailyRate }),
      });
    } else if (
      ['booking.cancelled', 'hire.dispatched', 'vehicle.returned', 'vehicle.lost'].includes(
        e.kind,
      ) &&
      'bookingId' in e
    ) {
      const b = allocations.get(e.bookingId);
      if (b) b.status = e.kind === 'hire.dispatched' ? 'on_hire' : 'terminal';
    } else if (e.kind === 'booking.changeRequested') {
      const r = e.request;
      const b = allocations.get(r.bookingId);
      const extension = r.kind === 'extension';
      const shortening = r.kind === 'shortening';
      const base = b?.segments[0];
      const originalBasis =
        base?.pricingBasis ??
        (base
          ? { gross: base.amount, minutes: base.interval.end - base.interval.start }
          : undefined);
      const quote = final.quotes.find((q) => q.id === r.extensionQuoteId);
      const duration = r.requestedInterval.end - r.originalInterval.end;
      if (
        requests.has(r.id) ||
        !b ||
        (b.status !== 'confirmed' && !((extension || shortening) && b.status === 'on_hire')) ||
        b.renterId !== r.renterId ||
        b.vehicleId !== r.originalVehicleId ||
        b.revision !== r.revision ||
        !same(b.interval, r.originalInterval) ||
        final.vehicles.find((v) => v.id === r.originalVehicleId)?.vehicleClass !==
          r.acceptedVehicleClass ||
        r.issuedAt !== e.at ||
        r.status !== 'pending' ||
        r.appliedAt !== null ||
        r.expiresAt <= e.at ||
        r.expiresAt >
          (extension
            ? r.originalInterval.end
            : shortening
              ? r.requestedInterval.end
              : Math.min(r.originalInterval.start, r.requestedInterval.start)) ||
        r.requestedInterval.end > final.horizonDays * MINUTES_PER_DAY ||
        (extension
          ? r.shorteningCredit !== undefined ||
            !base ||
            !originalBasis ||
            !quote ||
            quote.purpose !== 'extension' ||
            quote.renterId !== r.renterId ||
            quote.vehicleClass !== r.acceptedVehicleClass ||
            quote.expiresAt !== r.expiresAt ||
            quote.issuedAt !== r.issuedAt ||
            duration <= 0 ||
            duration % amendmentMinutes !== 0 ||
            r.requestedInterval.start !== r.originalInterval.start ||
            r.extraHire !==
              (b?.tariffDailyRate !== undefined
                ? Math.round((b.tariffDailyRate * Math.ceil(duration / 60)) / 24)
                : hourly
                  ? Math.round(
                      (originalBasis.gross * duration) /
                        (Math.ceil(originalBasis.minutes / MINUTES_PER_DAY) * MINUTES_PER_DAY),
                    )
                  : ((base.amount / billableDays(base.interval)) * duration) / MINUTES_PER_DAY) ||
            r.extraHire === undefined ||
            r.extraHire <= 0
          : shortening
            ? !b ||
              r.extraHire !== undefined ||
              r.extensionQuoteId !== undefined ||
              r.requestedInterval.start !== r.originalInterval.start ||
              r.requestedInterval.end <= Math.max(e.at, r.originalInterval.start) ||
              duration >= 0 ||
              duration % amendmentMinutes !== 0 ||
              r.shorteningCredit === undefined ||
              r.shorteningCredit <= 0 ||
              r.shorteningCredit !==
                sumSegments(b.segments) -
                  sumSegments(cutSegments(b.segments, r.requestedInterval.end, hourly))
            : r.shorteningCredit !== undefined ||
              r.extraHire !== undefined ||
              r.extensionQuoteId !== undefined ||
              r.requestedInterval.end - r.requestedInterval.start !==
                r.originalInterval.end - r.originalInterval.start ||
              (r.kind === 'substitution') !== same(r.requestedInterval, r.originalInterval))
      )
        issues.push(`booking_change_request:${r.id}`);
      requests.set(r.id, r);
    } else if (e.kind === 'booking.changed') {
      const r = requests.get(e.changeId);
      const b = allocations.get(e.bookingId);
      const extension = r?.kind === 'extension';
      const shortening = r?.kind === 'shortening';
      if (
        !r ||
        r.status !== 'pending' ||
        e.at < r.issuedAt ||
        e.at >= r.expiresAt ||
        !b ||
        (b.status !== 'confirmed' && !((extension || shortening) && b.status === 'on_hire')) ||
        r.bookingId !== e.bookingId ||
        r.renterId !== b.renterId ||
        r.revision !== b.revision ||
        r.originalVehicleId !== b.vehicleId ||
        !same(r.originalInterval, b.interval) ||
        !same(e.interval, r.requestedInterval) ||
        (r.kind === 'substitution') !== (b.vehicleId !== e.vehicleId) ||
        (e.changeType === 'extension') !== extension ||
        (e.changeType === 'shortening') !== shortening ||
        (!shortening && e.shorteningCredit !== undefined) ||
        final.vehicles.find((v) => v.id === e.vehicleId)?.vehicleClass !== r.acceptedVehicleClass
      ) {
        issues.push(`booking_change_application:${e.id}`);
        continue;
      }
      const offset = e.interval.start - b.interval.start;
      let segments: Booking['hireSegments'];
      if (extension) {
        const p = final.payments.find(
          (p) =>
            p.quoteId === r.extensionQuoteId &&
            p.bookingId === e.bookingId &&
            p.status === 'captured',
        );
        const cap = p && captures.find((c) => c.paymentId === p.id);
        if (
          !cap ||
          r.extraHire === undefined ||
          cap.hire !== r.extraHire ||
          cap.deposit !== 0 ||
          cap.at !== e.at ||
          Number(cap.id.slice(3)) >= Number(e.id.slice(3))
        )
          issues.push(`booking_extension_capture:${e.id}`);
        segments = [
          ...b.segments,
          {
            interval: { start: b.interval.end, end: e.interval.end },
            amount: r.extraHire ?? pence(0),
          },
        ];
      } else if (shortening) {
        segments = cutSegments(b.segments, e.interval.end, hourly);
        const credit = sumSegments(b.segments) - sumSegments(segments);
        const refunds = eventsOfKind(events, 'refund.issued').filter(
          (f) =>
            f.bookingId === e.bookingId &&
            f.at === e.at &&
            Number(f.id.slice(3)) < Number(e.id.slice(3)),
        );
        if (
          credit <= 0 ||
          credit !== r.shorteningCredit ||
          credit !== e.shorteningCredit ||
          refunds.length !== 1 ||
          refunds[0]?.amount !== credit
        )
          issues.push(`booking_shortening_refund:${e.id}`);
      } else
        segments = b.segments.map((s) => ({
          ...s,
          interval: {
            start: simMinute(s.interval.start + offset),
            end: simMinute(s.interval.end + offset),
          },
        }));
      requests.set(r.id, { ...r, status: 'applied', appliedAt: e.at });
      allocations.set(e.bookingId, {
        ...b,
        vehicleId: e.vehicleId,
        interval: e.interval,
        revision: b.revision + 1,
        segments,
        shorteningCredit: b.shorteningCredit + (shortening ? (e.shorteningCredit ?? 0) : 0),
      });
    } else if (e.kind === 'booking.changeExpired') {
      const r = requests.get(e.changeId);
      if (!r || r.status !== 'pending' || e.at !== r.expiresAt)
        issues.push(`booking_change_expiry:${e.id}`);
      else requests.set(r.id, { ...r, status: 'expired' });
    }
  }
  if (canonicalise([...requests.values()]) !== canonicalise(final.bookingChanges))
    issues.push('booking_change_state_reconciliation');
  for (const [id, b] of allocations) {
    const booking = final.bookings.find((x) => x.id === id);
    if (
      !booking ||
      booking.vehicleId !== b.vehicleId ||
      booking.renterId !== b.renterId ||
      booking.tariffDailyRate !== b.tariffDailyRate ||
      booking.pickupBranchId !== b.branchId ||
      !same(booking.interval, b.interval) ||
      canonicalise(booking.hireSegments) !== canonicalise(b.segments) ||
      (booking.shorteningCredit ?? 0) !== b.shorteningCredit ||
      booking.refunded < b.shorteningCredit ||
      booking.hirePaid !== sumSegments(b.segments) + b.shorteningCredit
    )
      issues.push(`booking_allocation_reconciliation:${id}`);
  }
  return issues;
}
