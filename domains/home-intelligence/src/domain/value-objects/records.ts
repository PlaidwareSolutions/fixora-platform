import { isPlainText, isUuid, isWellFormedText } from './identifiers.js';

/**
 * The value rules of the homeowner's warranty entries and maintenance records (FIX-HOME-009 plan
 * D-2, D-3, D-4; FD-13 option A; OD-W7-05 placeholder), the same as the named checks of migration
 * `home-warranty-maintenance`. Every field is the homeowner's own entry: text is stored and returned
 * exactly as typed, dates exactly as entered. Nothing here computes a state from a date: no coverage,
 * active, expiring, expired or due value exists (FD-13 statement 2; OD-W7-05, OD-W7-10). The text
 * bounds are input hygiene, not business values: the address-text bound (200) for a provider name,
 * the FIX-SVC-004 finding bound (4000) for a description. A violation names the field, never the value.
 */

/** The longest provider name stored (the `home.property_addresses` text bound). */
export const MAX_PROVIDER_NAME_LENGTH = 200;

/** The longest maintenance description stored (the FIX-SVC-004 technician-finding bound). */
export const MAX_MAINTENANCE_DESCRIPTION_LENGTH = 4000;

/** The only source a record has in FIX-HOME-009: the homeowner's own entry (FD-13 statement 1). */
export const RECORD_SOURCE_TYPE = 'USER_PROVIDED';

/** The status of a `USER_PROVIDED` entry when recorded (FIX-HOME-003, OD-HOME-003-02). */
export const RECORD_REPORTED_STATUS = 'REPORTED';

/** A record's status as read: `REPORTED`, or `SUPERSEDED` once a correction names it (D-4, D-5). */
export type RecordStatus = 'REPORTED' | 'SUPERSEDED';

/** What a record is about: the property itself, one of its systems or one equipment item. */
export type RecordSubject =
  | { readonly type: 'property'; readonly id: null }
  | { readonly type: 'system' | 'equipment'; readonly id: string };

const SUBJECT_KEYS = new Set(['type', 'id']);

/** The request's `subject`, or `undefined` when it is not one of the three shapes. */
export function readRecordSubject(value: unknown): RecordSubject | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (Object.keys(candidate).some((key) => !SUBJECT_KEYS.has(key))) return undefined;
  if (candidate.type === 'property') {
    return candidate.id === null || candidate.id === undefined
      ? Object.freeze({ type: 'property', id: null })
      : undefined;
  }
  if ((candidate.type === 'system' || candidate.type === 'equipment') && isUuid(candidate.id)) {
    return Object.freeze({ type: candidate.type, id: candidate.id });
  }
  return undefined;
}

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A calendar date `YYYY-MM-DD` that exists (`2026-02-30` does not), from year 0001. No range is
 * imposed: the date is the homeowner's entry and is stored as entered.
 */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = CALENDAR_DATE.exec(value);
  if (match === null) return false;
  const [, y, m, d] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return day <= days;
}

export function isProviderName(value: unknown): value is string {
  return isPlainText(value, MAX_PROVIDER_NAME_LENGTH);
}

/** A C0 or C1 control character other than a line feed (review m-3: `\r` is refused too). */
const CONTROL_EXCEPT_LINE_FEED = /[^\P{Cc}\n]/u;

/**
 * A description: 1 to 4000 characters, not blank, well formed; line feeds are allowed (review m-3:
 * a homeowner writes several lines), every other control character is refused, `\r` included. The
 * provider name stays single-line plain text.
 */
export function isMaintenanceDescription(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= MAX_MAINTENANCE_DESCRIPTION_LENGTH &&
    /\S/.test(value) &&
    isWellFormedText(value) &&
    !CONTROL_EXCEPT_LINE_FEED.test(value)
  );
}

/**
 * True when both dates are given and the end is before the start: a contradictory entry, refused
 * as such (D-2). It states nothing about coverage; ISO dates compare as strings.
 */
export function datesContradict(startDate: string | null, endDate: string | null): boolean {
  return startDate !== null && endDate !== null && endDate < startDate;
}
