/**
 * Pure window arithmetic for booking (FIX-FUL-002; founder round 12, OD-W4-04 A; lead ruling
 * 2026-11-10). No clock, no database: `now` is an input. Every limit (arrival window length, lead
 * time, horizon) is a versioned scheduling-policy value supplied by the caller; nothing here is one.
 */

export interface TimeWindow {
  readonly startsAt: Date;
  readonly endsAt: Date;
}

/**
 * A structural bound on the windows a request may carry (input hygiene, not a business value: a
 * request needs at least one window, and a page of windows is read whole by the ranking).
 */
export const MAX_WINDOWS_PER_REQUEST = 20;

const MINUTE_MS = 60_000;
/** The bound the scheduling policy's committed context schema puts on its minute counts. */
const CONTEXT_MINUTES_BOUND = 1_000_000;

export const isOrdered = (w: TimeWindow): boolean =>
  w.startsAt instanceof Date &&
  w.endsAt instanceof Date &&
  Number.isFinite(w.startsAt.getTime()) &&
  Number.isFinite(w.endsAt.getTime()) &&
  w.endsAt.getTime() > w.startsAt.getTime();

/** What the scheduling policy is asked about the homeowner's windows (its context numbers). */
export interface WindowStats {
  readonly windowCount: number;
  readonly earliestStartMinutesAhead: number;
  readonly latestStartMinutesAhead: number;
  readonly shortestWindowMinutes: number;
}

/**
 * The policy-context numbers of a set of windows, on a rolling clock from `now`. The earliest start
 * rounds DOWN and the latest start rounds UP, so a window that is a fraction of a minute short of
 * the lead time, or past the horizon, is refused rather than admitted by rounding.
 */
export function windowStats(now: Date, windows: readonly TimeWindow[]): WindowStats {
  if (
    windows.length === 0 ||
    windows.length > MAX_WINDOWS_PER_REQUEST ||
    !windows.every(isOrdered)
  ) {
    throw new TypeError('windowStats: one to a bounded number of ordered windows are required');
  }
  // the scheduling policy's context schema bounds each minute count; a clamp keeps the refusal
  // direction (a start beyond the bound is still too far, one before it still too soon) so an
  // extreme window is refused by the policy, never rejected by the schema as malformed
  const clamp = (value: number): number =>
    Math.max(-CONTEXT_MINUTES_BOUND, Math.min(CONTEXT_MINUTES_BOUND, value));
  const starts = windows.map((w) => (w.startsAt.getTime() - now.getTime()) / MINUTE_MS);
  const lengths = windows.map((w) => (w.endsAt.getTime() - w.startsAt.getTime()) / MINUTE_MS);
  return Object.freeze({
    windowCount: windows.length,
    earliestStartMinutesAhead: clamp(Math.floor(Math.min(...starts))),
    latestStartMinutesAhead: clamp(Math.ceil(Math.max(...starts))),
    shortestWindowMinutes: Math.max(0, clamp(Math.floor(Math.min(...lengths)))),
  });
}

/** The overlap of two windows, or `null`. */
export function intersect(a: TimeWindow, b: TimeWindow): TimeWindow | null {
  const startsAt = a.startsAt.getTime() > b.startsAt.getTime() ? a.startsAt : b.startsAt;
  const endsAt = a.endsAt.getTime() < b.endsAt.getTime() ? a.endsAt : b.endsAt;
  return endsAt.getTime() > startsAt.getTime() ? { startsAt, endsAt } : null;
}

/** The parts of `window` not covered by any `busy` window, in time order. */
export function subtractBusy(window: TimeWindow, busy: readonly TimeWindow[]): TimeWindow[] {
  let free: TimeWindow[] = [window];
  for (const b of [...busy].sort((x, y) => x.startsAt.getTime() - y.startsAt.getTime())) {
    free = free.flatMap((f) => {
      const overlap = intersect(f, b);
      if (overlap === null) return [f];
      const parts: TimeWindow[] = [];
      if (overlap.startsAt.getTime() > f.startsAt.getTime()) {
        parts.push({ startsAt: f.startsAt, endsAt: overlap.startsAt });
      }
      if (overlap.endsAt.getTime() < f.endsAt.getTime()) {
        parts.push({ startsAt: overlap.endsAt, endsAt: f.endsAt });
      }
      return parts;
    });
  }
  return free;
}

/**
 * The earliest instant an arrival window of `arrivalMinutes` can start so that it lies entirely
 * inside one homeowner window AND one technician availability window, does not start before
 * `notBefore`, and overlaps none of the technician's live appointments (`busy`). `null` when none
 * exists. The start is exact (no alignment to the hour: a grain is not a founder value).
 */
export function earliestArrival(input: {
  readonly homeowner: readonly TimeWindow[];
  readonly technician: readonly TimeWindow[];
  readonly busy: readonly TimeWindow[];
  readonly notBefore: Date;
  readonly arrivalMinutes: number;
}): Date | null {
  const length = input.arrivalMinutes * MINUTE_MS;
  let best: Date | null = null;
  for (const h of input.homeowner) {
    for (const t of input.technician) {
      const both = intersect(h, t);
      if (both === null) continue;
      const startsAt = new Date(Math.max(both.startsAt.getTime(), input.notBefore.getTime()));
      if (startsAt.getTime() >= both.endsAt.getTime()) continue;
      for (const free of subtractBusy({ startsAt, endsAt: both.endsAt }, input.busy)) {
        if (free.endsAt.getTime() - free.startsAt.getTime() >= length) {
          if (best === null || free.startsAt.getTime() < best.getTime()) best = free.startsAt;
          break;
        }
      }
    }
  }
  return best;
}

/**
 * The last instant at which an arrival window of `arrivalMinutes` can start and still lie inside one of
 * the homeowner's own times; `null` when it fits into none. The rule of `earliestArrival`, asked before
 * any technician is looked at.
 */
export function lastArrivalStart(
  homeowner: readonly TimeWindow[],
  arrivalMinutes: number,
): Date | null {
  const starts = homeowner
    .map((w) => ({
      first: w.startsAt.getTime(),
      last: w.endsAt.getTime() - arrivalMinutes * MINUTE_MS,
    }))
    .filter(({ first, last }) => last >= first)
    .map(({ last }) => last);
  return starts.length === 0 ? null : new Date(Math.max(...starts));
}

/** `false`: every time booked is over, or too little of the last one is left for an arrival window. */
export function hasTimeLeft(
  homeowner: readonly TimeWindow[],
  now: Date,
  arrivalMinutes: number,
): boolean {
  const last = lastArrivalStart(homeowner, arrivalMinutes);
  return last !== null && now.getTime() <= last.getTime();
}

/**
 * When an offer made `now` ends: after the decided time, or earlier when no visit can be planned any
 * more. An offer is over AT its expiry, so that is the first instant after the last one that fits: the
 * same instant from which acceptance refuses. Only the homeowner's times count, because the technician
 * can still change their own.
 */
export function offerExpiry(input: {
  readonly now: Date;
  readonly expiryMinutes: number;
  readonly lastStart: Date;
}): Date {
  const decided = input.now.getTime() + input.expiryMinutes * MINUTE_MS;
  return new Date(Math.min(decided, input.lastStart.getTime() + 1));
}

/** Why a proposed arrival window cannot be booked (a closed list; mapped to a stable error by the command). */
export type AppointmentWindowRefusal =
  'LENGTH' | 'IN_THE_PAST' | 'OUTSIDE_HOMEOWNER_WINDOWS' | 'OUTSIDE_TECHNICIAN_AVAILABILITY';

const within = (inner: TimeWindow, outer: readonly TimeWindow[]): boolean =>
  outer.some(
    (w) =>
      w.startsAt.getTime() <= inner.startsAt.getTime() &&
      inner.endsAt.getTime() <= w.endsAt.getTime(),
  );

/**
 * Whether `window` is a bookable arrival window (founder round 12, OD-W4-04 A; lead ruling 7): exactly
 * the policy's arrival length, not in the past, entirely inside one homeowner window when the
 * homeowner's windows bind it (the technician picks inside them), and entirely inside one window the
 * technician declared. `null` is bookable. Pure; every number is an argument.
 */
export function refuseAppointmentWindow(input: {
  readonly window: TimeWindow;
  readonly arrivalMinutes: number;
  readonly now: Date;
  /** `null` when the homeowner proposes the window themself (their own windows do not bind it). */
  readonly homeowner: readonly TimeWindow[] | null;
  readonly technician: readonly TimeWindow[];
}): AppointmentWindowRefusal | null {
  const { window } = input;
  if (!isOrdered(window)) return 'LENGTH';
  if (window.endsAt.getTime() - window.startsAt.getTime() !== input.arrivalMinutes * MINUTE_MS) {
    return 'LENGTH';
  }
  if (window.startsAt.getTime() < input.now.getTime()) return 'IN_THE_PAST';
  if (input.homeowner !== null && !within(window, input.homeowner)) {
    return 'OUTSIDE_HOMEOWNER_WINDOWS';
  }
  if (!within(window, input.technician)) return 'OUTSIDE_TECHNICIAN_AVAILABILITY';
  return null;
}

/** Whether two half-open windows overlap (windows that touch at an instant do not). */
export const overlaps = (a: TimeWindow, b: TimeWindow): boolean =>
  a.startsAt.getTime() < b.endsAt.getTime() && b.startsAt.getTime() < a.endsAt.getTime();
