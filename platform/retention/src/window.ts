import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { RetentionWindow } from './registry.js';

/** The upper bounds a window may have: far beyond any decided window, inside PostgreSQL's int. */
export const MAX_WINDOW_DAYS = 36_500;
export const MAX_WINDOW_YEARS = 100;

/** The bind parameters of a window: exactly one of the two is positive. */
export interface WindowParams {
  readonly years: number;
  readonly days: number;
}

const wholeIn = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max;

/** Whether `value` is a window of the closed set: `{ days: n }` or `{ years: n }`, n a whole number from 1. */
export function isRetentionWindow(value: unknown): value is RetentionWindow {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  const record = value as Record<string, unknown>;
  if (keys[0] === 'days') return wholeIn(record.days, MAX_WINDOW_DAYS);
  if (keys[0] === 'years') return wholeIn(record.years, MAX_WINDOW_YEARS);
  return false;
}

/**
 * The parameters every window statement binds (decision D3), so a window's value exists only in
 * the registry. Statements apply them in UTC as
 * `(t AT TIME ZONE 'UTC' - make_interval(years => $y::int, days => $d::int)) AT TIME ZONE 'UTC'`
 * (or `+` to add the window): 30 days is exactly 720 hours in every session time zone, and one
 * year is the calendar year in UTC (on 28 February 2025 at 23:59 the cutoff is 28 February 2024 at
 * 23:59; from 1 March 2025 it is 1 March 2024, so a record resolved on 29 February 2024 is kept 366
 * days). A `TypeError` for anything outside the closed set.
 */
export function windowParams(window: RetentionWindow): WindowParams {
  if (!isRetentionWindow(window)) {
    throw new TypeError(
      `windowParams: window must be { days: n } (1 to ${String(MAX_WINDOW_DAYS)}) or { years: n } (1 to ${String(MAX_WINDOW_YEARS)})`,
    );
  }
  return Object.freeze(
    'days' in window ? { years: 0, days: window.days } : { years: window.years, days: 0 },
  );
}

/** Plain text of a window for logs and audit summaries, for example `30 days` or `1 year`. */
export function describeWindow(window: RetentionWindow): string {
  const { years, days } = windowParams(window);
  return years > 0
    ? `${String(years)} year${years === 1 ? '' : 's'}`
    : `${String(days)} day${days === 1 ? '' : 's'}`;
}

/**
 * The reference time and the cutoff of a window, read on the database clock in one statement:
 * `$1` is the reference time, or null for `now()` (the transaction's start, so every statement of
 * that transaction agrees). Internal to the package and its tests.
 */
export const RETENTION_CUTOFF_SQL =
  "SELECT r.as_of, (r.as_of AT TIME ZONE 'UTC' - make_interval(years => $2::int, days => $3::int)) AT TIME ZONE 'UTC' AS cutoff FROM (SELECT COALESCE($1::timestamptz, now()) AS as_of) AS r";

export interface RetentionCutoff {
  /** The reference time: the database clock unless a fixed instant was given. */
  readonly asOf: Date;
  /** `asOf` minus the window, in UTC: rows whose anchor is at or before it are past retention. */
  readonly cutoff: Date;
}

interface CutoffRow extends QueryRow {
  readonly as_of: Date;
  readonly cutoff: Date;
}

/**
 * Reads the cutoff of `window` in the caller's transaction (decision D3): at `asOf` when given (a
 * test's fixed instant), otherwise at the transaction's `now()`.
 */
export async function readRetentionCutoff(
  tx: Transaction,
  window: RetentionWindow,
  asOf?: Date,
): Promise<RetentionCutoff> {
  const { years, days } = windowParams(window);
  if (asOf !== undefined && !(asOf instanceof Date && Number.isFinite(asOf.getTime()))) {
    throw new TypeError('readRetentionCutoff: asOf must be a valid Date when given');
  }
  const result = await tx.query<CutoffRow>(RETENTION_CUTOFF_SQL, [
    asOf === undefined ? null : asOf.toISOString(),
    years,
    days,
  ]);
  const row = result.rows[0];
  if (row === undefined)
    throw new Error('readRetentionCutoff: the cutoff statement returned no row');
  return Object.freeze({ asOf: row.as_of, cutoff: row.cutoff });
}
