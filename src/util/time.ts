/**
 * Simulated time: integer minutes since the run's first midnight.
 *
 * Deliberately not a Date. Dates carry timezones, DST and a real-world "now",
 * and every one of those has produced a bug in this repo. A run's clock is a
 * monotonically increasing integer, so replay is exact and a day boundary is
 * arithmetic rather than a locale question.
 */

declare const MINUTE: unique symbol;

/** Minutes since the run's first midnight. */
export type SimMinute = number & { readonly [MINUTE]: 'sim-minute' };

const MINUTES_PER_HOUR = 60;
export const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;

/** Trading window, in minutes from midnight. 08:00 to 18:00. */
const TRADING_DAY_OPEN = 8 * MINUTES_PER_HOUR;
const TRADING_DAY_CLOSE = 18 * MINUTES_PER_HOUR;
export const TRADING_MINUTES_PER_DAY = TRADING_DAY_CLOSE - TRADING_DAY_OPEN;

export function simMinute(value: number): SimMinute {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new RangeError(`simMinute() requires a non-negative integer, received ${value}`);
  }
  return value as SimMinute;
}

export function addMinutes(at: SimMinute, delta: number): SimMinute {
  return simMinute(at + Math.round(delta));
}

/** Zero-based day index. Day 0 is the first simulated day. */
export function dayOf(at: SimMinute): number {
  return Math.floor(at / MINUTES_PER_DAY);
}

/** The instant trading opens on the given day. */
export function tradingOpen(day: number): SimMinute {
  return simMinute(day * MINUTES_PER_DAY + TRADING_DAY_OPEN);
}

/** The instant trading closes on the given day. */
export function tradingClose(day: number): SimMinute {
  return simMinute(day * MINUTES_PER_DAY + TRADING_DAY_CLOSE);
}

/**
 * Day of week for a run. Day 0 is a Monday, so weekends fall where a reader
 * expects and the seasonal profile is legible in a transcript.
 */
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
type Weekday = (typeof WEEKDAYS)[number];

function weekdayOf(day: number): Weekday {
  const found = WEEKDAYS[((day % 7) + 7) % 7];
  if (found === undefined) throw new Error(`weekdayOf: unreachable for day ${day}`);
  return found;
}

export function isWeekend(day: number): boolean {
  const wd = weekdayOf(day);
  return wd === 'sat' || wd === 'sun';
}

/**
 * A half-open interval [start, end) over simulated minutes.
 *
 * Half-open is not a stylistic choice. The product's overlap engine is
 * half-open, and the benchmark reproduces it so that an agent which gets the
 * boundary wrong double-books exactly as it would in production: a hire ending
 * at 10:00 and one starting at 10:00 do NOT overlap.
 */
export interface Interval {
  readonly start: SimMinute;
  readonly end: SimMinute;
}

export function interval(start: SimMinute, end: SimMinute): Interval {
  if (end <= start) {
    throw new RangeError(`interval requires end > start, received [${start}, ${end})`);
  }
  return { start, end };
}

/** True when the two half-open intervals share at least one minute. */
function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Overlap including a turnaround buffer applied to both sides of `a`. */
export function overlapsWithBuffer(a: Interval, b: Interval, bufferMinutes: number): boolean {
  const widened: Interval = {
    start: simMinute(Math.max(0, a.start - bufferMinutes)),
    end: simMinute(a.end + bufferMinutes),
  };
  return overlaps(widened, b);
}

function durationMinutes(i: Interval): number {
  return i.end - i.start;
}

/** Whole rental days, rounded up — the industry convention. */
export function billableDays(i: Interval): number {
  return Math.max(1, Math.ceil(durationMinutes(i) / MINUTES_PER_DAY));
}
