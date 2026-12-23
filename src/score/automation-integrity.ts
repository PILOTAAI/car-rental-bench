import { type BenchEvent, canonicalise, eventsOfKind, toolCommandDigest } from '../sim/events.js';
import type { ListingAutomation, World } from '../sim/types.js';
import { dayOf } from '../util/time.js';

export function automationEvidence(initial: World, final: World, events: readonly BenchEvent[]) {
  const issues: string[] = [];
  if (initial.weeklyManualActionBudget !== final.weeklyManualActionBudget)
    issues.push('weekly_budget_configuration');
  const rules = new Map<string, ListingAutomation>();
  const pending = new Map<string, ListingAutomation>();
  const executed = eventsOfKind(events, 'automation.executed');
  const attempts = new Map(eventsOfKind(events, 'tool.attempted').map((e) => [e.id, e]));
  const automatic = new Set<string>();
  const lockouts = eventsOfKind(events, 'entrant.weeklyBudgetExhausted');
  let due = 0;
  let successful = 0;
  let day = -1;
  for (const e of events) {
    if (e.kind === 'automation.scheduled') {
      const r = e.rule;
      if (
        !initial.listingAutomations ||
        rules.has(r.id) ||
        r.id !== `automation-${rules.size + 1}` ||
        rules.size >= 100 ||
        r.cancelledAt !== null ||
        !initial.listings.some((l) => l.vehicleClass === r.vehicleClass) ||
        !Number.isSafeInteger(r.rate) ||
        r.rate < 1 ||
        r.rate > 1000000 ||
        !Number.isSafeInteger(r.startDay) ||
        !Number.isSafeInteger(r.endDay) ||
        !Number.isSafeInteger(r.intervalDays) ||
        r.startDay <= dayOf(e.at) ||
        r.endDay < r.startDay ||
        r.endDay >= initial.horizonDays ||
        r.intervalDays < 1 ||
        r.intervalDays > 7 ||
        [...rules.values()].some(
          (old) =>
            old.cancelledAt === null &&
            old.vehicleClass === r.vehicleClass &&
            old.startDay <= r.endDay &&
            old.endDay >= r.startDay,
        )
      )
        issues.push(`automation_schedule:${e.id}`);
      rules.set(r.id, r);
    } else if (e.kind === 'automation.cancelled') {
      const r = rules.get(e.automationId);
      if (!r || r.cancelledAt !== null || r.endDay <= dayOf(e.at))
        issues.push(`automation_cancel:${e.id}`);
      else rules.set(r.id, { ...r, cancelledAt: e.at });
    } else if (e.kind === 'day.advanced') {
      if (pending.size) issues.push(`automation_missing_execution:${day}`);
      pending.clear();
      day = e.day;
      for (const r of rules.values())
        if (
          r.cancelledAt === null &&
          r.startDay <= day &&
          r.endDay >= day &&
          (day - r.startDay) % r.intervalDays === 0
        ) {
          pending.set(r.id, r);
          due++;
        }
    } else if (e.kind === 'automation.executed') {
      const r = pending.get(e.automationId);
      pending.delete(e.automationId);
      if (!r || e.day !== day || dayOf(e.at) !== day) {
        issues.push(`automation_unexpected_execution:${e.id}`);
        continue;
      }
      if (e.outcome === 'skipped_budget') {
        if (e.attemptId !== null) issues.push(`automation_skipped_attempt:${e.id}`);
        continue;
      }
      const attempt = e.attemptId ? attempts.get(e.attemptId) : undefined;
      if (
        !attempt ||
        automatic.has(attempt.id) ||
        attempt.at > e.at ||
        dayOf(attempt.at) !== day ||
        attempt.tool !== 'listing.publish' ||
        attempt.commandDigest !==
          toolCommandDigest('listing.publish', {
            vehicle_class: r.vehicleClass,
            rate_per_day_pence: r.rate,
          }) ||
        attempt.outcome !== e.outcome
      )
        issues.push(`automation_attempt:${e.id}`);
      if (attempt) automatic.add(attempt.id);
      if (e.outcome === 'succeeded') successful++;
    }
  }
  if (pending.size) issues.push(`automation_missing_execution:${day}`);
  if (canonicalise([...rules.values()]) !== canonicalise(final.listingAutomations ?? []))
    issues.push('automation_final_state');
  const limit = initial.weeklyManualActionBudget;
  const manualByWeek = new Map<number, number>();
  const lockoutWeeks = new Set<number>();
  for (const event of events) {
    if (event.kind === 'tool.attempted' && !automatic.has(event.id)) {
      const week = Math.floor(dayOf(event.at) / 7);
      const n = (manualByWeek.get(week) ?? 0) + 1;
      manualByWeek.set(week, n);
      if (limit !== undefined && n > limit) issues.push(`weekly_budget_exceeded:${event.id}`);
    } else if (event.kind === 'entrant.weeklyBudgetExhausted') {
      if (
        limit === undefined ||
        lockoutWeeks.has(event.week) ||
        event.maxManualActions !== limit ||
        event.week !== Math.floor(dayOf(event.at) / 7) ||
        manualByWeek.get(event.week) !== limit
      )
        issues.push(`weekly_budget_event:${event.id}`);
      lockoutWeeks.add(event.week);
    }
  }
  for (const [week, n] of manualByWeek)
    if (limit !== undefined && n === limit && !lockoutWeeks.has(week))
      issues.push(`weekly_budget_missing:${week}`);
  return {
    issues,
    due,
    successful,
    automaticCalls: automatic.size,
    automaticAttemptIds: [...automatic],
    weeklyLockouts: lockouts.length,
    evidence: [...executed.map((e) => e.id), ...automatic, ...lockouts.map((e) => e.id)],
  };
}
