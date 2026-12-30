/**
 * Times in the zone of the person's own device, with the short name of that zone,
 * "Dec 21, 2026, 4:00 AM CST". The zone is always said, so a time that is read out to somebody else, or
 * the hour that comes twice when the clocks go back, cannot be misread. The server keeps instants: a
 * typed time becomes one only through `instantOfLocal`. A place's own zone (a visit at a home) is passed
 * as `zone`. Shared by the staff applications (through `@fixora/staff-shell`) and the technician one.
 */
const LOCALE = 'en-US';

export interface WhenOptions {
  /** An IANA zone; the device's own when absent. */
  readonly zone?: string | undefined;
  readonly seconds?: boolean | undefined;
}

/** Whether this browser can write times in the zone. */
export function usableZone(id: string): boolean {
  try {
    new Intl.DateTimeFormat(LOCALE, { timeZone: id });
    return true;
  } catch {
    return false;
  }
}

/** A browser that cannot tell its zone answers `Etc/Unknown`, or nothing at all. */
function statedZone(): string | undefined {
  const id = new Intl.DateTimeFormat().resolvedOptions().timeZone as string | undefined;
  return id === undefined || id === '' || id === 'Etc/Unknown' || !usableZone(id) ? undefined : id;
}

/**
 * The name of the zone the device is set to, such as "America/New_York": times are shown in it and a
 * typed time is read in it. Where the browser cannot tell, all of that is UTC, under the name UTC.
 */
export const ownZone = (): string => statedZone() ?? 'UTC';

/** Some engines put a narrow no-break space before AM and PM. */
const plain = (text: string): string => text.replace(/[\u202f\u00a0]/g, ' ');

function format(iso: string, options: Intl.DateTimeFormatOptions, zone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return plain(
    new Intl.DateTimeFormat(LOCALE, { ...options, timeZone: zone ?? ownZone() }).format(date),
  );
}

const DAY = { year: 'numeric', month: 'short', day: 'numeric' } as const;
const clock = (seconds = false): Intl.DateTimeFormatOptions => ({
  hour: 'numeric',
  minute: '2-digit',
  ...(seconds ? { second: '2-digit' } : {}),
  timeZoneName: 'short',
});

/** "Dec 21, 2026, 4:00 AM CST". */
export const whenText = (iso: string, { zone, seconds }: WhenOptions = {}): string =>
  format(iso, { ...DAY, ...clock(seconds) }, zone);

/** "Dec 21, 2026": the day it was at that time. A date without a time is that date everywhere. */
export const dayText = (iso: string, zone?: string): string =>
  format(iso, DAY, /^\d{4}-\d{2}-\d{2}$/.test(iso) ? 'UTC' : zone);

/** "4:00:05 AM CST", under a heading that names the day. */
export const clockText = (iso: string, { zone, seconds }: WhenOptions = {}): string =>
  format(iso, clock(seconds), zone);

export const utcText = (iso: string): string => whenText(iso, { zone: 'UTC', seconds: true });

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** The typed date and time as they stand, whatever the zone; `undefined` when no calendar has them. */
function realMinute(value: string): readonly number[] | undefined {
  const match = LOCAL.exec(value);
  if (match === null) return undefined;
  const parts = match.slice(1).map((part: string | undefined) => Number(part ?? 0));
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = parts;
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  at.setUTCHours(hour, minute, second);
  return at.toISOString() === `${value.length === 16 ? `${value}:00` : value}.000Z`
    ? parts
    : undefined;
}

const isAt = (at: Date, [year, month, day, hour, minute]: readonly number[]): boolean =>
  at.getFullYear() === year &&
  at.getMonth() + 1 === month &&
  at.getDate() === day &&
  at.getHours() === hour &&
  at.getMinutes() === minute;

/**
 * The instant of a typed `datetime-local` value in the device's own zone; `undefined` when it names no
 * real minute: a day that does not exist, or the hour the clocks jump over in spring. Of the hour that
 * comes twice in autumn it is the first. The one rule for every field a time is typed in.
 */
export function instantOfLocal(value: string): string | undefined {
  const parts = realMinute(value);
  if (parts === undefined) return undefined;
  if (statedZone() === undefined) {
    const utc = new Date(value.length === 16 ? `${value}:00Z` : `${value}Z`);
    return utc.toISOString();
  }
  const at = new Date(value);
  return isAt(at, parts) ? at.toISOString() : undefined;
}

/**
 * An instant as the `datetime-local` text of its minute in the device's own zone; empty when it does not
 * parse. Not the reverse of `instantOfLocal` for an instant with seconds or in the second of two equal
 * hours: a form keeps the instant it was given and sends that while the text is untouched.
 */
export function localInputOf(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  if (statedZone() === undefined) return at.toISOString().slice(0, 16);
  const two = (part: number): string => String(part).padStart(2, '0');
  const day = `${String(at.getFullYear()).padStart(4, '0')}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return `${day}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

export const SKIPPED_TIME = 'This time does not exist: the clocks go forward.';

/** Why a typed time names no instant: the hour that is jumped over, or else the field's own text. */
export const localTimeProblem = (value: string, otherwise: string): string =>
  realMinute(value) !== undefined && instantOfLocal(value) === undefined ? SKIPPED_TIME : otherwise;

/** Said at a field while its time is one that comes twice; `undefined` for every other time. */
export function twiceText(value: string): string | undefined {
  const parts = realMinute(value);
  const first = instantOfLocal(value);
  if (parts === undefined || first === undefined || statedZone() === undefined) return undefined;
  const at = new Date(first);
  // the clocks go back once within the next hours, or this time comes only once
  const later = new Date(at.getTime() + 3 * 3_600_000);
  const back = (later.getTimezoneOffset() - at.getTimezoneOffset()) * 60_000;
  return back > 0 && isAt(new Date(at.getTime() + back), parts)
    ? `This time comes twice, because the clocks go back. The first one is taken: ${whenText(first)}.`
    : undefined;
}
