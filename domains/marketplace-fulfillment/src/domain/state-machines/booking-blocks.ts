import type { TimeWindow } from './windows.js';

/**
 * The homeowner's booking blocks in the local time of the property's service region (FIX-FUL-006
 * plan D-2, D-3; founder round 20, OD-W4-17: a morning and an afternoon block per day). Pure: no
 * clock, no database. Every hour and day is a value of the `fulfillment.booking-blocks` policy
 * version passed in; nothing here is one. The IANA zone is an input (the property's market zone,
 * read by the route): instants are converted to the zone's wall clock with `Intl`, so a block on a
 * date of a daylight-saving change is still the wall-clock block of that date.
 */

export const WEEKDAYS = Object.freeze(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const);
export type Weekday = (typeof WEEKDAYS)[number];

/** The two parts of a day the decided shape names (OD-W4-17). Structural words, not values. */
export const DAY_PARTS = Object.freeze(['MORNING', 'AFTERNOON'] as const);
export type DayPart = (typeof DAY_PARTS)[number];

/** A calendar date in a zone (month 1 to 12). */
export interface LocalDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** The block values of a decided version, read and checked (`readBlockValues`). */
export interface BlockValues {
  readonly morningStartMinute: number;
  readonly morningEndMinute: number;
  readonly afternoonStartMinute: number;
  readonly afternoonEndMinute: number;
  readonly offeredWeekdays: readonly string[];
}

/** One window as the booking-blocks policy sees it (its context item). */
export interface LocalWindowFacts {
  readonly weekday: Weekday;
  /** Wall-clock minutes after the start's local midnight, 0 to 1439. */
  readonly startMinute: number;
  /** Wall-clock minutes of the end, counted from the START's local midnight (a next-day end is above 1440). */
  readonly endMinute: number;
  /** Both ends lie on a whole wall-clock minute that maps back to exactly this instant (no skipped or repeated hour). */
  readonly wallClockExact: boolean;
}

/** The bound the booking-blocks context schema puts on `endMinute`; a clamp keeps a long window refusable. */
export const END_MINUTE_BOUND = 1_000_000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Whether `Intl` knows the IANA zone (an unknown or empty zone is no zone: fail closed). */
export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length === 0 || zone.length > 64) return false;
  try {
    formatterOf(zone);
    return true;
  } catch {
    return false;
  }
}

function formatterOf(zone: string): Intl.DateTimeFormat {
  let found = formatters.get(zone);
  if (found === undefined) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    formatters.set(zone, found);
  }
  return found;
}

interface WallClock extends LocalDate {
  readonly weekday: Weekday;
  readonly minute: number;
  readonly second: number;
}

const WEEKDAY_OF: Readonly<Record<string, Weekday>> = {
  Mon: 'MON',
  Tue: 'TUE',
  Wed: 'WED',
  Thu: 'THU',
  Fri: 'FRI',
  Sat: 'SAT',
  Sun: 'SUN',
};

/** The wall clock of an instant in a zone (seconds truncated; milliseconds are not part of it). */
export function wallClockOf(instant: Date, zone: string): WallClock {
  const parts: Record<string, string> = {};
  for (const part of formatterOf(zone).formatToParts(instant)) parts[part.type] = part.value;
  const weekday = WEEKDAY_OF[parts.weekday ?? ''];
  if (weekday === undefined) throw new TypeError('wallClockOf: no weekday');
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday,
    minute: Number(parts.hour) * 60 + Number(parts.minute),
    second: Number(parts.second),
  };
}

/** Days from `a` to `b` (calendar arithmetic in UTC, so no zone or daylight change enters). */
function daysBetween(a: LocalDate, b: LocalDate): number {
  return Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS,
  );
}

/** The date `days` after `date`. */
export function addDays(date: LocalDate, days: number): LocalDate {
  const moved = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() };
}

/** The local date of an instant in a zone. */
export function localDateOf(instant: Date, zone: string): LocalDate {
  const wall = wallClockOf(instant, zone);
  return { year: wall.year, month: wall.month, day: wall.day };
}

/**
 * The ONE instant whose wall clock in `zone` is `date` at `minuteOfDay` (0 to 1439), or `null` when
 * that wall time does not exist (skipped by a spring-forward change) or exists twice (repeated by a
 * fall-back change). Exact: candidates are the naive UTC time shifted by the zone's offsets around
 * it, and only those whose wall clock reads back exactly are kept.
 */
export function instantAt(date: LocalDate, minuteOfDay: number, zone: string): Date | null {
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay > 1439) return null;
  const naive = Date.UTC(
    date.year,
    date.month - 1,
    date.day,
    Math.floor(minuteOfDay / 60),
    minuteOfDay % 60,
  );
  const offsets = new Set<number>();
  for (const probe of [naive - DAY_MS, naive, naive + DAY_MS]) {
    const wall = wallClockOf(new Date(probe), zone);
    const asUtc = Date.UTC(
      wall.year,
      wall.month - 1,
      wall.day,
      Math.floor(wall.minute / 60),
      wall.minute % 60,
      wall.second,
    );
    offsets.add(asUtc - Math.floor(probe / 1000) * 1000);
  }
  const matches = new Set<number>();
  for (const offset of offsets) {
    const candidate = naive - offset;
    const wall = wallClockOf(new Date(candidate), zone);
    if (
      wall.year === date.year &&
      wall.month === date.month &&
      wall.day === date.day &&
      wall.minute === minuteOfDay &&
      wall.second === 0
    ) {
      matches.add(candidate);
    }
  }
  if (matches.size !== 1) return null;
  const [only] = [...matches];
  return only === undefined ? null : new Date(only);
}

/**
 * The booking-blocks context facts of each window (plan D-2): the weekday and wall-clock minute of
 * its start, its end in wall-clock minutes from the start's local midnight, and whether both ends
 * are exact wall-clock minutes that map back to the same instants. The ONE context builder of the
 * create command and of the booking offer.
 */
export function blockFactsOf(window: TimeWindow, zone: string): LocalWindowFacts {
  const start = wallClockOf(window.startsAt, zone);
  const end = wallClockOf(window.endsAt, zone);
  const startDate = { year: start.year, month: start.month, day: start.day };
  const endDate = { year: end.year, month: end.month, day: end.day };
  const endMinute = daysBetween(startDate, endDate) * 1440 + end.minute;
  const exact = (instant: Date, wall: WallClock, date: LocalDate): boolean =>
    instant.getTime() % MINUTE_MS === 0 &&
    wall.second === 0 &&
    instantAt(date, wall.minute, zone)?.getTime() === instant.getTime();
  return Object.freeze({
    weekday: start.weekday,
    startMinute: start.minute,
    endMinute: Math.max(0, Math.min(END_MINUTE_BOUND, endMinute)),
    wallClockExact: exact(window.startsAt, start, startDate) && exact(window.endsAt, end, endDate),
  });
}

/** The context of a `fulfillment.booking-blocks` evaluation for a set of windows. */
export function blockContextOf(
  windows: readonly TimeWindow[],
  zone: string,
): { readonly windows: readonly LocalWindowFacts[] } {
  return Object.freeze({ windows: Object.freeze(windows.map((w) => blockFactsOf(w, zone))) });
}

/** A block of one date: its instants and which part of the day it is. */
export interface BlockWindow extends TimeWindow {
  readonly part: DayPart;
}

function blockOn(
  date: LocalDate,
  startMinute: number,
  endMinute: number,
  zone: string,
): TimeWindow | null {
  const startsAt = instantAt(date, startMinute, zone);
  // an end at local midnight (1440) is 00:00 of the next date
  const endsAt =
    endMinute >= 1440
      ? instantAt(addDays(date, Math.floor(endMinute / 1440)), endMinute % 1440, zone)
      : instantAt(date, endMinute, zone);
  if (startsAt === null || endsAt === null || endsAt.getTime() <= startsAt.getTime()) return null;
  return { startsAt, endsAt };
}

/**
 * The candidate blocks of every local date from `from`'s date through `through`'s date, in time
 * order: the morning and the afternoon block of every offered weekday, converted to instants in the
 * zone. A block whose boundary falls in a skipped or repeated hour is left out (OD-FUL-006-01).
 * Candidates only: the offer keeps those the two policies accept (plan D-5).
 */
export function blockWindows(input: {
  readonly from: Date;
  readonly through: Date;
  readonly zone: string;
  readonly values: BlockValues;
}): readonly BlockWindow[] {
  const first = localDateOf(input.from, input.zone);
  const days = daysBetween(first, localDateOf(input.through, input.zone));
  const out: BlockWindow[] = [];
  const parts: readonly [DayPart, number, number][] = [
    ['MORNING', input.values.morningStartMinute, input.values.morningEndMinute],
    ['AFTERNOON', input.values.afternoonStartMinute, input.values.afternoonEndMinute],
  ];
  for (let offset = 0; offset <= days; offset += 1) {
    const date = addDays(first, offset);
    if (!input.values.offeredWeekdays.includes(weekdayOf(date))) continue;
    for (const [part, start, end] of parts) {
      const block = blockOn(date, start, end, input.zone);
      if (block !== null) out.push(Object.freeze({ ...block, part }));
    }
  }
  return Object.freeze(out);
}

/** The weekday of a calendar date (no zone enters: the date is already local). */
export function weekdayOf(date: LocalDate): Weekday {
  const index = (new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay() + 6) % 7;
  const day = WEEKDAYS[index];
  if (day === undefined) throw new TypeError('weekdayOf: no weekday');
  return day;
}
