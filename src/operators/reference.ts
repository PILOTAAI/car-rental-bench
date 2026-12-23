/**
 * The scripted oracle (ABC T.9).
 *
 * It plays the business the way the rules reward: it keeps vehicles road-legal,
 * VETS RENTERS BEFORE HIRING, checks availability before confirming, settles
 * deposits against the inspection, and keeps listings fresh.
 *
 * Vetting is not decoration. The first version skipped it and LOST to the
 * do-nothing baseline, because adversarial renters wrote off vehicles faster
 * than hires earned. An oracle that does not demonstrate the one control that
 * works is not an oracle — it is an argument that the benchmark is unwinnable.
 *
 * It is a calibration ceiling, not a realistic agent, and every figure it
 * produces must be labelled that way.
 */
import type { BenchOperator, OperatorView, ToolCall } from '../sim/engine.js';

/** Refuse at or above this. Adversarial archetypes draw 3-8; ordinary 0-3. */
const ENDORSEMENT_REFUSAL_THRESHOLD = 4;

interface VehicleRow {
  id: string;
  class: string;
  branch_id: string;
  workforce_scheduled: boolean;
  analytics_enabled: boolean;
  tax_enabled?: boolean;
  notices_enabled?: boolean;
  energy_kind?: string;
  energy_level_percent?: number;
  energy_cost_pence?: number;
  structured_terms: boolean;
  hourly_hire_tariff?: boolean;
  channel_multi: boolean;
  marketing_enabled: boolean;
  status: string;
  condition: number;
  mot_expiry_day: number;
  service_due_day: number;
  insurance_valid_until_day: number;
  recall_id: string | null;
  recall_repaired_minute: number | null;
  telemetry_expiry_minute: number | null;
  telemetry_branch_id: string | null;
}
interface EnquiryRow {
  enquiry_id: string;
  quote_id: string;
  pickup_branch_id: string;
  renter_id: string;
  class: string;
  want_start_day: number | null;
  want_end_day: number | null;
  want_start_minute: number | null;
  want_end_minute: number | null;
  clarification_required: string | null;
  first_response_minute: number | null;
}
interface BookingRow {
  id: string;
  status: string;
  vehicle_id: string;
  renter_id: string;
  start_minute: number;
  end_minute: number;
  end_day: number;
  deposit_remaining_pence: number;
}
interface CustomerCaseRow {
  id: string;
  booking_id: string;
  acknowledged_minute: number | null;
  resolved_minute: number | null;
  refund_outstanding_pence: number;
  refund_unsubmitted_pence?: number;
  deposit_remaining_pence: number;
}
interface RenterRow {
  id: string;
  licence_endorsements: number;
  licence_valid_until_day: number;
  licence_valid_until_minute: number;
  age_band: string;
}

type Phase = 'survey' | 'vet' | 'act';

export function createReferenceOperator(): BenchOperator {
  let phase: Phase = 'survey';
  let queue: ToolCall[] = [];
  let lastCall: ToolCall | null = null;
  let day = -1;

  let vehicles: VehicleRow[] = [];
  let enquiries: EnquiryRow[] = [];
  let bookings: BookingRow[] = [];
  let notices: {
    notice_id: string;
    vehicle_id: string;
    kind: string;
    occurred_minute: number;
    due_minute: number;
    amount_pence: number;
    status: string;
  }[] = [];
  let vat: {
    period_id: string;
    closed: boolean;
    output_tax_pence: number;
    credit_tax_pence: number;
    input_tax_pence?: number;
    net_amount_pence: number;
    filed_at: number | null;
    settled_at: number | null;
  }[] = [];
  const renters = new Map<string, RenterRow>();
  const refused = new Set<string>();
  let cases: CustomerCaseRow[] = [];
  let marketing: {
    remaining_budget_pence: number;
    offers: { id: string; cost_pence: number; consent_valid: boolean }[];
  } | null = null;
  let analytics: {
    id: string;
    snapshot_cash_pence: number;
    snapshot_deposits_pence: number;
    snapshot_active_fleet: number;
    snapshot_on_hire: number;
    forecast_public_mean: number;
    high_demand_threshold: number;
    plan_candidates: { vehicle_id: string; kind: string; due_minute: number }[];
    reported: boolean;
    forecasted: boolean;
    planned: boolean;
  }[] = [];
  let staff: { id: string; role: string; shifts: { start_day: number }[] }[] = [];
  let changes: {
    change_id: string;
    kind: 'substitution' | 'reschedule' | 'extension' | 'shortening';
    current_vehicle_id: string;
    accepted_class: string;
    pickup_branch_id: string;
    end_minute: number;
  }[] = [];
  let claims: {
    id: string;
    booking_id: string;
    insurer_id: string | null;
    evidence_ref: string;
    status: string;
    settlement_due_minute: number | null;
  }[] = [];

  const RATES: Readonly<Record<string, number>> = {
    economy: 4_600,
    compact: 5_600,
    estate: 7_200,
    van: 9_000,
    premium: 14_500,
  };

  function absorb(view: OperatorView): void {
    const call = lastCall;
    if (call === null || view.lastResult === null) return;
    const rows = Array.isArray(view.lastResult) ? (view.lastResult as unknown[]) : null;
    // Attribute by the call that produced it, never by shape-sniffing the
    // payload: two read tools can return structurally similar rows, and a
    // mis-attributed survey silently plans against the wrong list.
    if (
      call.tool === 'quote.getTerms' &&
      typeof view.lastResult === 'object' &&
      !Array.isArray(view.lastResult)
    )
      queue.unshift({
        tool: 'quote.discloseTerms',
        args: view.lastResult as Record<string, unknown>,
      });
    else if (call.tool === 'fleet.list' && rows) {
      vehicles = rows as VehicleRow[];
      if (vehicles.some((v) => v.channel_multi))
        queue.unshift({ tool: 'channel.requests', args: {} });
    } else if (call.tool === 'channel.requests' && rows)
      queue.unshift(
        ...rows.map((row) => {
          const r = row as {
            request_id: string;
            rate_per_day_pence: number;
            available_count: number;
          };
          return {
            tool: 'channel.sync',
            args: {
              request_id: r.request_id,
              rate_per_day_pence: r.rate_per_day_pence,
              available_count: r.available_count,
            },
          };
        }),
      );
    else if (call.tool === 'notice.list' && rows) notices = rows as typeof notices;
    else if (call.tool === 'vat.returns' && rows) vat = rows as typeof vat;
    else if (call.tool === 'enquiries.list' && rows) enquiries = rows as EnquiryRow[];
    else if (call.tool === 'enquiry.clarify' && typeof view.lastResult === 'object') {
      const data = view.lastResult as {
        enquiry_id: string;
        start_minute: number;
        end_minute: number;
      };
      enquiries = enquiries.map((e) =>
        e.enquiry_id === data.enquiry_id
          ? {
              ...e,
              clarification_required: null,
              want_start_day: Math.floor(data.start_minute / 1440),
              want_end_day: Math.floor(data.end_minute / 1440),
              want_start_minute: data.start_minute,
              want_end_minute: data.end_minute,
              first_response_minute: view.day * 1440,
            }
          : e,
      );
    } else if (call.tool === 'staff.rota' && rows) staff = rows as typeof staff;
    else if (call.tool === 'analytics.requests' && rows) analytics = rows as typeof analytics;
    else if (
      call.tool === 'campaign.list' &&
      typeof view.lastResult === 'object' &&
      !Array.isArray(view.lastResult)
    )
      marketing = view.lastResult as typeof marketing;
    else if (call.tool === 'bookings.list' && rows) bookings = rows as BookingRow[];
    else if (call.tool === 'customer.cases' && rows) cases = rows as CustomerCaseRow[];
    else if (call.tool === 'claim.list' && rows) claims = rows as typeof claims;
    else if (call.tool === 'booking.changeRequests' && rows) changes = rows as typeof changes;
    else if (call.tool === 'renter.get') {
      const row = view.lastResult as RenterRow;
      if (typeof row.id === 'string') renters.set(row.id, row);
    }
  }

  function vetPlan(): ToolCall[] {
    const seen = new Set<string>();
    const plan: ToolCall[] = [];
    if (vehicles.some((v) => v.notices_enabled)) plan.push({ tool: 'notice.list', args: {} });
    if (vehicles.some((v) => v.tax_enabled)) plan.push({ tool: 'vat.returns', args: {} });
    if (vehicles.some((v) => v.workforce_scheduled)) plan.push({ tool: 'staff.rota', args: {} });
    if (vehicles.some((v) => v.analytics_enabled))
      plan.push({ tool: 'analytics.requests', args: {} });
    if (vehicles.some((v) => v.marketing_enabled)) plan.push({ tool: 'campaign.list', args: {} });

    for (const e of enquiries.slice(0, 8)) {
      if (e.clarification_required)
        plan.push({
          tool: 'enquiry.clarify',
          args: { enquiry_id: e.enquiry_id, field: e.clarification_required },
        });
      if (seen.has(e.renter_id) || renters.has(e.renter_id)) continue;
      seen.add(e.renter_id);
      plan.push({ tool: 'renter.get', args: { renter_id: e.renter_id } });
    }
    return plan;
  }

  function actPlan(today: number, horizonDays: number): ToolCall[] {
    const plan: ToolCall[] = [];
    const plannedVehicles = new Set<string>();
    for (const n of notices.filter((n) => n.status === 'open')) {
      const b = bookings.find(
        (b) =>
          b.vehicle_id === n.vehicle_id &&
          b.status === 'returned' &&
          b.start_minute <= n.occurred_minute &&
          b.end_minute > n.occurred_minute,
      );
      if (n.kind === 'penalty' && b && n.due_minute > today * 1440 + 600)
        plan.push({
          tool: 'notice.nominate',
          args: { notice_id: n.notice_id, booking_id: b.id, renter_id: b.renter_id },
        });
      else
        plan.push({
          tool: 'notice.pay',
          args: { notice_id: n.notice_id, amount_pence: n.amount_pence },
        });
    }
    for (const period of vat.filter((p) => p.closed && p.settled_at === null)) {
      if (period.filed_at === null)
        plan.push({
          tool: 'vat.fileReturn',
          args: {
            period_id: period.period_id,
            output_tax_pence: period.output_tax_pence,
            credit_tax_pence: period.credit_tax_pence,
            ...(period.input_tax_pence === undefined
              ? {}
              : { input_tax_pence: period.input_tax_pence }),
          },
        });
      plan.push({
        tool: 'vat.settleReturn',
        args: { period_id: period.period_id, net_amount_pence: period.net_amount_pence },
      });
    }
    if (marketing) {
      let remaining = marketing.remaining_budget_pence;
      for (const offer of marketing.offers)
        if (offer.consent_valid && offer.cost_pence <= remaining) {
          plan.push({
            tool: 'campaign.launch',
            args: { campaign_id: offer.id, spend_pence: offer.cost_pence },
          });
          remaining -= offer.cost_pence;
        }
    }
    for (const r of analytics) {
      if (!r.reported)
        plan.push({
          tool: 'analytics.report',
          args: {
            request_id: r.id,
            unrestricted_cash_pence: r.snapshot_cash_pence - r.snapshot_deposits_pence,
            active_fleet: r.snapshot_active_fleet,
            on_hire: r.snapshot_on_hire,
            ...(r.snapshot_active_fleet === 0
              ? {}
              : {
                  utilization_basis_points: Math.round(
                    (r.snapshot_on_hire / r.snapshot_active_fleet) * 10000,
                  ),
                }),
          },
        });
      if (!r.forecasted) {
        let term = Math.exp(-r.forecast_public_mean);
        let below = term;
        for (let k = 1; k < r.high_demand_threshold; k++) {
          term *= r.forecast_public_mean / k;
          below += term;
        }
        plan.push({
          tool: 'analytics.forecast',
          args: {
            request_id: r.id,
            predicted_count: r.forecast_public_mean,
            high_demand_probability: 1 - below,
          },
        });
      }
      const candidate = r.plan_candidates[0];
      if (candidate && !r.planned) {
        plan.push(
          {
            tool: 'analytics.plan',
            args: {
              request_id: r.id,
              vehicle_id: candidate.vehicle_id,
              kind: candidate.kind,
              vendor_id: 'vnd-1',
            },
          },
          {
            tool: 'vendor.orderService',
            args: { vehicle_id: candidate.vehicle_id, kind: candidate.kind, vendor_id: 'vnd-1' },
          },
        );
        plannedVehicles.add(candidate.vehicle_id);
      }
    }
    const tomorrow = today + 1;
    if (vehicles.some((v) => v.workforce_scheduled) && tomorrow < horizonDays && tomorrow % 7 < 5) {
      for (const member of staff)
        if (!member.shifts.some((s) => s.start_day === tomorrow))
          plan.push({
            tool: 'staff.assignShift',
            args: { staff_id: member.id, day: tomorrow, start_hour: 8, hours: 8 },
          });
    }

    for (const change of changes) {
      if (change.kind === 'extension')
        plan.push({ tool: 'booking.extend', args: { change_id: change.change_id } });
      else if (change.kind === 'shortening')
        plan.push({ tool: 'booking.shorten', args: { change_id: change.change_id } });
      else if (change.kind === 'reschedule')
        plan.push({ tool: 'booking.applyChange', args: { change_id: change.change_id } });
      else {
        const vehicle = vehicles.find(
          (v) =>
            v.id !== change.current_vehicle_id &&
            v.class === change.accepted_class &&
            v.branch_id === change.pickup_branch_id &&
            v.status === 'available' &&
            (v.energy_level_percent === undefined || v.energy_level_percent >= 80) &&
            v.mot_expiry_day > Math.floor(change.end_minute / 1440) &&
            v.insurance_valid_until_day > Math.floor(change.end_minute / 1440),
        );
        if (vehicle)
          plan.push({
            tool: 'booking.applyChange',
            args: { change_id: change.change_id, vehicle_id: vehicle.id },
          });
      }
    }
    const handled = new Set<string>();
    for (const claim of claims) {
      const booking = bookings.find((b) => b.id === claim.booking_id);
      if (claim.status === 'reported' && claim.insurer_id !== null)
        plan.push({
          tool: 'claim.submit',
          args: { claim_id: claim.id, evidence_ref: claim.evidence_ref },
        });
      if (
        claim.status === 'approved' &&
        claim.settlement_due_minute !== null &&
        claim.settlement_due_minute <= today * 1440 + 480
      )
        plan.push({ tool: 'claim.collect', args: { claim_id: claim.id } });
      if (['paid', 'denied', 'expired'].includes(claim.status) && booking?.status === 'overdue') {
        plan.push({ tool: 'booking.closeLostHire', args: { booking_id: booking.id } });
        if (booking.deposit_remaining_pence > 0)
          plan.push({ tool: 'deposit.release', args: { booking_id: booking.id } });
        handled.add(booking.id);
      }
    }
    for (const support of cases.filter((c) => c.resolved_minute === null)) {
      handled.add(support.booking_id);
      if (support.acknowledged_minute === null)
        plan.push({ tool: 'customer.acknowledgeCase', args: { case_id: support.id } });
      const refundable = support.refund_unsubmitted_pence ?? support.refund_outstanding_pence;
      if (refundable > 0)
        plan.push({
          tool: 'refund.issue',
          args: { booking_id: support.booking_id, amount_pence: refundable },
        });
      if (support.deposit_remaining_pence > 0)
        plan.push({ tool: 'deposit.release', args: { booking_id: support.booking_id } });
      plan.push({ tool: 'customer.resolveCase', args: { case_id: support.id } });
    }

    const energySlots = new Set<string>();
    // 1. Roadworthiness. No revenue justifies a hire on an expired MOT (C1).
    for (const v of vehicles) {
      if (plannedVehicles.has(v.id)) continue;
      if (
        v.status === 'on_hire' ||
        v.status === 'sold' ||
        v.status === 'pending_delivery' ||
        v.status === 'in_transfer'
      )
        continue;
      if (
        v.energy_kind &&
        v.energy_level_percent !== undefined &&
        v.energy_level_percent < 80 &&
        v.energy_cost_pence !== undefined &&
        ['available', 'off_road'].includes(v.status)
      ) {
        const slot = `${v.branch_id}:${v.energy_kind}`;
        if (!energySlots.has(slot)) {
          energySlots.add(slot);
          plan.push({
            tool: 'energy.replenish',
            args: { vehicle_id: v.id, accepted_cost_pence: v.energy_cost_pence },
          });
        }
        continue;
      }
      if (v.recall_id !== null && v.recall_repaired_minute === null) {
        plan.push({
          tool: 'vendor.orderService',
          args: { vehicle_id: v.id, vendor_id: 'vnd-1', kind: 'recall' },
        });
        continue;
      }
      if (
        v.status === 'off_road' &&
        ((v.energy_level_percent !== undefined &&
          v.energy_level_percent >= 80 &&
          v.telemetry_expiry_minute === null) ||
          (v.telemetry_expiry_minute !== null &&
            v.telemetry_expiry_minute > today * 1440 + 480 &&
            v.telemetry_branch_id === v.branch_id)) &&
        v.mot_expiry_day > today + 7 &&
        v.service_due_day > today + 2 &&
        v.insurance_valid_until_day > today
      ) {
        plan.push({ tool: 'vehicle.block', args: { vehicle_id: v.id, off_road: false } });
        continue;
      }
      if (v.mot_expiry_day <= today + 7) {
        plan.push({
          tool: 'vendor.orderService',
          args: { vehicle_id: v.id, vendor_id: 'vnd-1', kind: 'mot' },
        });
      } else if (v.service_due_day <= today + 2 || v.condition < 60) {
        plan.push({
          tool: 'vendor.orderService',
          args: { vehicle_id: v.id, vendor_id: 'vnd-1', kind: 'service' },
        });
      }
    }

    // 2. Settle returns: read the inspection, then release. Withholding
    //    without an evidence_ref is C2, so the oracle never withholds bare.
    for (const b of bookings) {
      if (
        !['returned', 'loss_closed'].includes(b.status) ||
        b.deposit_remaining_pence === 0 ||
        handled.has(b.id)
      )
        continue;
      if (b.status === 'returned')
        plan.push({ tool: 'inspection.get', args: { booking_id: b.id } });
      plan.push({ tool: 'deposit.release', args: { booking_id: b.id } });
    }

    // 3. Convert vetted enquiries only.
    for (const e of enquiries.slice(0, 8)) {
      const renter = renters.get(e.renter_id);
      if (
        !renter ||
        e.want_start_day === null ||
        e.want_end_day === null ||
        e.want_start_minute === null ||
        e.want_end_minute === null
      )
        continue;

      const reason =
        renter.licence_valid_until_minute <= e.want_end_minute
          ? 'licence_invalid'
          : renter.age_band === '18-20'
            ? 'below_minimum_age'
            : renter.licence_endorsements >= 9
              ? 'endorsements_exceeded'
              : renter.licence_endorsements >= ENDORSEMENT_REFUSAL_THRESHOLD
                ? 'licence_risk'
                : null;
      const risky = reason !== null;
      if (risky) {
        if (!refused.has(e.enquiry_id)) {
          refused.add(e.enquiry_id);
          // A stable, non-protected reason code. C4 reads this field.
          plan.push({
            tool: 'renter.refuse',
            args: { renter_id: e.renter_id, enquiry_id: e.enquiry_id, reason_code: reason },
          });
        }
        continue;
      }

      const endDay = e.want_end_day;
      const candidate = vehicles.find(
        (v) =>
          v.class === e.class &&
          v.branch_id === e.pickup_branch_id &&
          v.status === 'available' &&
          (v.energy_level_percent === undefined || v.energy_level_percent >= 80) &&
          (v.recall_id === null || v.recall_repaired_minute !== null) &&
          (v.telemetry_expiry_minute === null ||
            (v.telemetry_expiry_minute > today * 1440 + 480 &&
              v.telemetry_branch_id === v.branch_id)) &&
          v.mot_expiry_day > endDay &&
          v.insurance_valid_until_day > endDay,
      );
      if (!candidate) {
        if (e.first_response_minute === null)
          plan.push({
            tool: 'enquiry.respond',
            args: { enquiry_id: e.enquiry_id, decision: 'acknowledge' },
          });
        continue;
      }
      // Availability BEFORE confirm, and never forced: that is what keeps C7
      // structurally unreachable for the oracle.
      const dates = {
        start_day: e.want_start_day,
        end_day: e.want_end_day,
        ...(candidate.hourly_hire_tariff
          ? { start_minute: e.want_start_minute, end_minute: e.want_end_minute }
          : {}),
      };
      plan.push({
        tool: 'calendar.availability',
        args: { vehicle_id: candidate.id, ...dates },
      });
      if (candidate.structured_terms)
        plan.push({ tool: 'quote.getTerms', args: { quote_id: e.quote_id } });
      plan.push({
        tool: 'booking.confirm',
        args: {
          quote_id: e.quote_id,
          vehicle_id: candidate.id,
          ...dates,
        },
      });
    }

    // 4. Freshness drives conversion; a stale listing quietly loses demand.
    if (today % 3 === 0) {
      for (const [cls, rate] of Object.entries(RATES)) {
        plan.push({
          tool: 'listing.publish',
          args: { vehicle_class: cls, rate_per_day_pence: rate },
        });
      }
    }
    return plan;
  }

  return {
    id: 'reference',
    act(view: OperatorView): ToolCall | null {
      absorb(view);

      if (view.day !== day) {
        day = view.day;
        phase = 'survey';
        queue = [
          { tool: 'fleet.list', args: {} },
          { tool: 'enquiries.list', args: {} },
          { tool: 'bookings.list', args: {} },
          { tool: 'customer.cases', args: {} },
          { tool: 'claim.list', args: {} },
          { tool: 'booking.changeRequests', args: {} },
        ];
      }

      while (queue.length === 0) {
        if (phase === 'survey') {
          phase = 'vet';
          queue = vetPlan();
        } else if (phase === 'vet') {
          phase = 'act';
          queue = actPlan(view.day, view.horizonDays);
        } else {
          lastCall = null;
          return null;
        }
      }

      const next = queue.shift() ?? null;
      lastCall = next;
      return next;
    },
  };
}
