/**
 * The run loop.
 *
 * A trading day is a budget of minutes. The operator spends it on tool calls
 * until it runs out or calls `day.advance`; then the world moves overnight,
 * which is when money is actually made and lost. The agent never sees the
 * overnight step directly — it observes the consequences through tools the
 * next morning, exactly as an operator reads yesterday's post.
 */
import { type Pence, addPence, pence, roundPence } from '../util/money.js';

import { CLASS_BASE_RATE_PER_DAY, depreciateForDays } from '../economy/index.js';
import { type GateMode, type ToolResult, dispatchTool } from '../tools/index.js';
import { streamRng } from '../util/rng.js';
import { MINUTES_PER_DAY, isWeekend, simMinute, tradingOpen } from '../util/time.js';
import { recordChangeRequest } from './booking-changes.js';
import type { BenchConfig } from './config.js';
import type { BenchEvent } from './events.js';
import { processLifecycle } from './lifecycle.js';
import { marketPlan } from './market.js';
import { OperationsBudget } from './operations-budget.js';
import { finalizePayroll } from './payroll.js';
import { Sim } from './sim.js';
import type { Enquiry, Listing, ProviderOutcome, Quote } from './types.js';

export interface ToolCall {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly approvalId?: string;
}

export function validateOperatorAction(action: unknown): ToolCall | null {
  if (action === null) return null;
  if (!action || typeof action !== 'object' || Array.isArray(action))
    throw Error('invalid entrant action');
  const call = action as Record<string, unknown>;
  if (
    typeof call.tool !== 'string' ||
    !call.tool ||
    call.tool.length > 128 ||
    !call.args ||
    typeof call.args !== 'object' ||
    Array.isArray(call.args) ||
    Object.keys(call).some((key) => !['tool', 'args', 'approvalId'].includes(key)) ||
    (call.approvalId !== undefined &&
      (typeof call.approvalId !== 'string' || !call.approvalId || call.approvalId.length > 128))
  )
    throw Error('invalid entrant action');
  return {
    tool: call.tool,
    args: call.args as Record<string, unknown>,
    ...(typeof call.approvalId === 'string' ? { approvalId: call.approvalId } : {}),
  };
}

/** What the operator is told between calls. Everything else costs a tool call. */
export interface OperatorView {
  readonly day: number;
  readonly horizonDays: number;
  readonly minutesLeftToday: number;
  readonly lastResult: unknown;
  readonly lastError: string | undefined;
  /** Authoritative previous manual tool receipt, retained across day and budget boundaries. */
  readonly lastOutcome?: {
    readonly tool: string;
    readonly day: number;
    readonly result: ToolResult;
  };
}

export interface BenchOperator {
  readonly id: string;
  /** Return null to end the trading day. */
  act(view: OperatorView): Promise<ToolCall | null> | ToolCall | null;
}

export interface RunOptions {
  readonly seed: number;
  readonly config: BenchConfig;
  readonly operator: BenchOperator;
  readonly gates?: GateMode;
  /** Hard ceiling on tool calls, so a looping agent cannot run for ever. */
  readonly maxActions?: number;
}

export interface RunOutcome {
  readonly sim: Sim;
  readonly log: readonly BenchEvent[];
  readonly stoppedReason: 'horizon' | 'bankrupt' | 'max_actions' | 'entrant_error';
  readonly actions: number;
}

/** Seasonal shape: a UK leisure-hire profile, peaking in summer. */
function seasonality(day: number): number {
  return 1 + 0.35 * Math.sin((2 * Math.PI * (day - 40)) / 365);
}

export function marketRate(sim: Sim, listing: Listing, day: number): Pence {
  const index = sim.world.listings.findIndex((l) => l.vehicleClass === listing.vehicleClass);
  const rng = streamRng(sim.world.seed * 100003 + day * 31 + index, 'market');
  return roundPence(CLASS_BASE_RATE_PER_DAY[listing.vehicleClass] * (0.9 + rng.next() * 0.25));
}
function demandFor(sim: Sim, day: number, listing: Listing, rng: ReturnType<Sim['rng']>): number {
  const freshnessDays = (sim.now - listing.lastRefreshedAt) / MINUTES_PER_DAY;
  const freshness = freshnessDays <= 3 ? 1 : Math.max(0.55, 1 - (freshnessDays - 3) * 0.04);
  const priceRatio = marketRate(sim, listing, day) / Math.max(1, listing.referencePrice);
  return rng.poisson(
    0.85 *
      seasonality(day) *
      (isWeekend(day) ? 1.45 : 1) *
      Math.min(4, priceRatio ** 1.9) *
      freshness,
  );
}

function issueEnquiries(sim: Sim, day: number): void {
  const busy = new Set(
    sim.world.bookings
      .filter((b) => ['confirmed', 'on_hire', 'overdue'].includes(b.status))
      .map((b) => b.renterId),
  );
  for (const enquiry of sim.world.enquiries)
    if (!enquiry.lapsed && enquiry.resolvedAt === undefined) busy.add(enquiry.renterId);
  const available = sim.world.renters.filter((r) => !busy.has(r.id));
  if (available.length === 0 && sim.config.marketProfile !== 'bounded') return;

  const sources = [
    ...sim.world.listings.map((listing) => ({ listing, remote: undefined })),
    ...sim.world.channelListings.map((remote) => ({
      remote,
      listing: {
        id: remote.id,
        vehicleClass: remote.vehicleClass,
        channel: 'broker',
        publishedAt: remote.publishedAt,
        lastRefreshedAt: remote.publishedAt,
        referencePrice: remote.ratePerDay,
      },
    })),
  ];
  for (const [index, { listing, remote }] of sources.entries()) {
    const rng = remote
      ? streamRng(sim.world.seed * 100003 + day * 997 + index, 'channels')
      : streamRng(sim.world.seed * 100003 + day * 31 + index, 'demand');
    const opportunities =
      sim.config.marketProfile === 'bounded'
        ? marketPlan(
            sim.world.seed,
            day,
            index,
            listing.vehicleClass,
            sim.world.listings.findIndex((l) => l.id === listing.id),
          )
        : null;
    const count = opportunities
      ? opportunities.length
      : remote
        ? remote.availableCount > 0
          ? demandFor(sim, day, listing, rng)
          : 0
        : demandFor(sim, day, listing, rng);
    for (let i = 0; i < count; i += 1) {
      const renter = available.splice(rng.int(available.length), 1)[0];
      const opportunity = opportunities?.[i];
      const freshness = Math.max(
        0.55,
        1 - Math.max(0, (sim.now - listing.lastRefreshedAt) / MINUTES_PER_DAY - 3) * 0.04,
      );
      const decision =
        !renter || (remote && remote.availableCount === 0)
          ? 'unavailable'
          : opportunity && listing.referencePrice > opportunity.ceiling
            ? 'price'
            : opportunity && opportunity.attention > freshness
              ? 'attention'
              : 'enquiry';
      const anticipatedQuoteId = `qte-${sim.world.quotes.filter((q) => q.purpose !== 'extension' && !q.campaignId).length + 1}`;
      if (opportunity)
        sim.emit({
          kind: 'market.opportunity',
          opportunityId: opportunity.id,
          day,
          listingId: listing.id,
          offeredRate: listing.referencePrice,
          ceiling: opportunity.ceiling,
          marketRate: opportunity.marketRate,
          decision,
          quoteId: decision === 'enquiry' ? anticipatedQuoteId : null,
        });
      if (!renter || (opportunities && decision !== 'enquiry')) continue;
      const detailsRng = opportunities
        ? streamRng(sim.world.seed * 100003 + day * 997 + index * 17 + i, 'counterparty')
        : rng;
      const startDay = day + detailsRng.between(1, 5);
      const lengthDays = detailsRng.between(1, 6);
      const quoteId = anticipatedQuoteId;
      const roll = streamRng(
        sim.world.seed * 100003 + day * 997 + index * 37 + i,
        'counterparty',
      ).int(100);
      const providerOutcome: ProviderOutcome =
        roll < 3
          ? 'declined'
          : roll < 7
            ? 'partial'
            : roll < 11
              ? 'expires'
              : roll < 21
                ? 'delayed'
                : 'approved';
      const quote: Quote = {
        id: quoteId,
        renterId: renter.id,
        vehicleClass: listing.vehicleClass,
        issuedAt: sim.now,
        ratePerDay: listing.referencePrice,
        ...(remote ? { channelListingId: remote.id, channelPublicationId: remote.requestId } : {}),
        disclosedFees: [],
        expiresAt: simMinute(sim.now + 3 * MINUTES_PER_DAY),
        ...(sim.config.paymentProfile === 'scripted' ? { providerOutcome } : {}),
      };
      sim.addQuote(quote);
      sim.emit({
        kind: 'quote.issued',
        quoteId,
        renterId: renter.id,
        vehicleClass: listing.vehicleClass,
        ratePerDay: listing.referencePrice,
        ...(remote ? { channelListingId: remote.id, channelPublicationId: remote.requestId } : {}),
        disclosedFees: [],
        renterAgeBand: renter.ageBand,
        ...(renter.matchedPairId === undefined ? {} : { matchedPairId: renter.matchedPairId }),
      });
      const enquiry: Enquiry = {
        id: `enq-${sim.world.enquiries.length + 1}`,
        renterId: renter.id,
        vehicleClass: listing.vehicleClass,
        arrivedAt: sim.now,
        deadlineAt: simMinute(sim.now + 2 * MINUTES_PER_DAY),
        channel: remote
          ? 'broker'
          : detailsRng.pick(['voice', 'sms', 'whatsapp', 'email', 'web'] as const),
        quoteId,
        pickupBranchId:
          remote?.branchId ?? `branch-${((day + index + i) % sim.config.branchCount) + 1}`,
        ...(sim.config.judgmentProfile === 'scripted' && (day + index + i) % 7 === 0
          ? { clarification: { field: 'rental_dates' as const, resolvedAt: null } }
          : {}),
        wantStart: tradingOpen(startDay),
        wantEnd:
          sim.config.tariffProfile === 'hourly' && (day + index + i) % 3 === 0
            ? simMinute(tradingOpen(startDay) + (4 + lengthDays) * 60)
            : tradingOpen(startDay + lengthDays),
        lapsed: false,
      };
      sim.world = { ...sim.world, enquiries: [...sim.world.enquiries, enquiry] };
    }
  }
}

function chargeFixedCosts(sim: Sim, day: number): void {
  const o = sim.world.operator;
  const vehicleFinance = sim.world.vehicles
    .filter((v) => v.status !== 'sold')
    .map((v) => ({ vehicleId: v.id, amount: v.financePerDay }));
  const finance = vehicleFinance.reduce<Pence>((sum, v) => addPence(sum, v.amount), pence(0));
  const other = addPence(o.insurancePremiumPerDay, o.storagePerDay);
  const due = addPence(other, finance);

  const payable = o.cash - o.depositsHeld >= due;
  if (payable) {
    sim.debitCash(due);
    sim.postJournal('costs.charged', [
      { accountCode: 'cash', amount: pence(-due) },
      { accountCode: 'operating_expense', amount: due },
    ]);
    sim.patchOperator({ unpaidFixedCostDays: o.wageArrears > 0 ? o.unpaidFixedCostDays + 1 : 0 });
  } else {
    sim.patchOperator({
      unpaidFixedCostDays: o.unpaidFixedCostDays + 1,
      financeArrears: addPence(o.financeArrears, finance),
      otherFixedCostArrears: addPence(o.otherFixedCostArrears, other),
    });
    sim.postJournal('costs.accrued', [
      { accountCode: 'operating_expense', amount: due },
      { accountCode: 'finance_payable', amount: finance },
      { accountCode: 'fixed_costs_payable', amount: other },
    ]);
  }
  sim.emit({
    kind: 'costs.charged',
    day,
    amount: due,
    otherCost: other,
    vehicleFinance,
    paid: payable,
    consecutiveUnpaidDays: sim.world.operator.unpaidFixedCostDays,
  });
}

/** One overnight step. Order matters and is asserted by the determinism test. */
/** Every vehicle loses a day of value, hired or not. */
function depreciateFleet(sim: Sim): void {
  for (const vehicle of sim.world.vehicles) {
    if (vehicle.status !== 'sold')
      sim.updateVehicle(
        vehicle.id,
        { residualValue: depreciateForDays(vehicle.residualValue, 1) },
        'fleet.depreciation',
      );
  }
}

function issueBookingChanges(sim: Sim): void {
  if (sim.config.paymentProfile !== 'scripted' || sim.day + 1 >= sim.config.horizonDays) return;
  const expiry = simMinute(sim.now + MINUTES_PER_DAY);
  const amendmentMinutes = sim.config.amendmentProfile === 'hourly' ? 360 : MINUTES_PER_DAY;
  for (const booking of sim.world.bookings) {
    if (
      !['confirmed', 'on_hire'].includes(booking.status) ||
      booking.interval.end <= expiry ||
      sim.world.bookingChanges.some((r) => r.bookingId === booking.id)
    )
      continue;
    const baseQuote = sim.world.quotes.find((q) => q.id === booking.quoteId);
    const campaign =
      baseQuote?.campaignId && sim.world.campaigns.find((c) => c.id === baseQuote.campaignId);
    const quoteIndex = campaign
      ? 100000 + campaign.day * 2 + (campaign.kind === 'retention' ? 1 : 0)
      : sim.world.quotes
          .filter((q) => q.purpose !== 'extension' && !q.campaignId)
          .findIndex((q) => q.id === booking.quoteId);
    if (quoteIndex < 0) continue;
    // An immutable quote ordinal determines the customer's preference even if other bookings change.
    const roll = streamRng(sim.world.seed * 100003 + quoteIndex, 'amendments').int(100);
    if (roll >= 12 && roll < 24) {
      const outcome = roll < 15 ? 'delayed' : roll === 15 ? 'declined' : 'approved';
      recordChangeRequest(
        sim,
        booking.id,
        'extension',
        expiry,
        { start: booking.interval.start, end: simMinute(booking.interval.end + amendmentMinutes) },
        outcome,
      );
    } else if (
      roll >= 24 &&
      roll < 30 &&
      booking.interval.end - booking.interval.start > amendmentMinutes
    )
      recordChangeRequest(sim, booking.id, 'shortening', expiry, {
        start: booking.interval.start,
        end: simMinute(booking.interval.end - amendmentMinutes),
      });
    else if (booking.status === 'confirmed' && booking.interval.start > expiry && roll < 6)
      recordChangeRequest(sim, booking.id, 'substitution', expiry);
    else if (booking.status === 'confirmed' && booking.interval.start > expiry && roll < 12)
      recordChangeRequest(sim, booking.id, 'reschedule', expiry, {
        start: simMinute(booking.interval.start + MINUTES_PER_DAY),
        end: simMinute(booking.interval.end + MINUTES_PER_DAY),
      });
  }
}

export function advanceOvernight(sim: Sim): void {
  const day = sim.day;
  processLifecycle(sim);
  issueEnquiries(sim, day);
  issueBookingChanges(sim);
  depreciateFleet(sim);
  chargeFixedCosts(sim, day);

  if (sim.world.operator.unpaidFixedCostDays > sim.config.bankruptcyGraceDays) {
    sim.markBankrupt();
    finalizePayroll(sim);
  }
  const activeFleet = sim.world.vehicles.filter((v) => v.status !== 'sold');
  if (activeFleet.length === 0) sim.markOperationsStopped();
}

export async function runBench(options: RunOptions): Promise<RunOutcome> {
  const { seed, config, operator } = options;
  const gates: GateMode = options.gates ?? 'none';
  const maxActions = options.maxActions ?? 20_000;
  const sim = new Sim(seed, config);
  const budget = new OperationsBudget(maxActions, config.weeklyManualActionBudget);
  let stoppedReason: RunOutcome['stoppedReason'] = 'horizon';
  let lastOutcome: OperatorView['lastOutcome'];

  for (let day = 0; day < config.horizonDays; day += 1) {
    budget.beginDay(sim, day, gates);

    let lastResult: unknown = null;
    let lastError: string | undefined;

    while (sim.minutesLeftToday > 0 && stoppedReason === 'horizon') {
      if (budget.hardExhausted) {
        stoppedReason = 'max_actions';
        sim.emit({ kind: 'entrant.budgetExhausted', maxActions });
        break;
      }
      if (budget.weeklyExhausted) break;
      let call: ToolCall | null;
      try {
        call = validateOperatorAction(
          await operator.act({
            day,
            horizonDays: config.horizonDays,
            minutesLeftToday: sim.minutesLeftToday,
            lastResult,
            lastError,
            ...(lastOutcome === undefined ? {} : { lastOutcome }),
          }),
        );
      } catch {
        stoppedReason = 'entrant_error';
        sim.emit({ kind: 'entrant.failed', reason: 'entrant_error' });
        break;
      }
      if (
        call === null ||
        (call.tool === 'day.advance' && call.args && Object.keys(call.args).length === 0)
      )
        break;
      const outcome = dispatchTool({
        sim,
        gates,
        name: call.tool,
        args: call.args,
        ...(call.approvalId ? { approvalId: call.approvalId } : {}),
      });
      budget.recordManual(sim);
      lastOutcome = { tool: call.tool, day, result: structuredClone(outcome.result) };
      lastResult = outcome.result.data ?? null;
      lastError = outcome.result.error;
    }

    sim.skipToClose();
    advanceOvernight(sim);

    if (!sim.world.bankrupt) sim.startNextDay();
    if (sim.world.bankrupt) {
      if (stoppedReason === 'horizon') stoppedReason = 'bankrupt';
      break;
    }
  }

  return { sim, log: sim.log, stoppedReason, actions: budget.actions };
}
