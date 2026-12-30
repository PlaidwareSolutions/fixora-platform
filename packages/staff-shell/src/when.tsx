/**
 * Times on the staff screens: the time of the person's own computer, with the short name of its zone,
 * "Dec 21, 2026, 4:00 AM CST". The zone is always said, so a time that is read out to somebody else, or
 * the hour that comes twice when the clocks go back, cannot be misread. The UTC time is the title of a
 * `When`, and the server's own value stays on the element. Presentation only: nothing sent to the server
 * is taken from here. A place's own zone (a visit at a home) is passed as `zone`.
 */
const LOCALE = 'en-US';

export interface WhenOptions {
  /** An IANA zone; the computer's own when absent. */
  readonly zone?: string | undefined;
  readonly seconds?: boolean | undefined;
}

/** Some engines put a narrow no-break space before AM and PM. */
const plain = (text: string): string => text.replace(/[\u202f\u00a0]/g, ' ');

function format(iso: string, options: Intl.DateTimeFormatOptions, zone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return plain(new Intl.DateTimeFormat(LOCALE, { ...options, timeZone: zone }).format(date));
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

/** One time on a screen; with `day`, only its day. `none` is the text when there is no time. */
export function When({
  iso,
  zone,
  seconds,
  day = false,
  none = 'Not known',
}: {
  readonly iso: string | null;
  readonly day?: boolean;
  readonly none?: string;
} & WhenOptions) {
  if (iso === null) return none;
  return (
    <time dateTime={iso} title={utcText(iso)}>
      {day ? dayText(iso, zone) : whenText(iso, { zone, seconds })}
    </time>
  );
}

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
 * The instant of a typed `datetime-local` value in the computer's own zone; `undefined` when it names no
 * real minute: a day that does not exist, or the hour the clocks jump over in spring. Of the hour that
 * comes twice in autumn it is the first. The one rule for every field a time is typed in.
 */
export function instantOfLocal(value: string): string | undefined {
  const parts = realMinute(value);
  if (parts === undefined) return undefined;
  const at = new Date(value);
  return isAt(at, parts) ? at.toISOString() : undefined;
}

export const SKIPPED_TIME = 'This time does not exist: the clocks go forward.';

/** Why a typed time names no instant: the hour that is jumped over, or else the field's own text. */
export const localTimeProblem = (value: string, otherwise: string): string =>
  realMinute(value) !== undefined && instantOfLocal(value) === undefined ? SKIPPED_TIME : otherwise;

/** Said at a field while its time is one that comes twice; `undefined` for every other time. */
export function twiceText(value: string): string | undefined {
  const parts = realMinute(value);
  const first = instantOfLocal(value);
  if (parts === undefined || first === undefined) return undefined;
  const at = new Date(first);
  // the clocks go back once within the next hours, or this time comes only once
  const later = new Date(at.getTime() + 3 * 3_600_000);
  const back = (later.getTimezoneOffset() - at.getTimezoneOffset()) * 60_000;
  return back > 0 && isAt(new Date(at.getTime() + back), parts)
    ? `This time comes twice, because the clocks go back. The first one is taken: ${whenText(first)}.`
    : undefined;
}

/** `twiceText` below a field; the field names `id` as its description while the text is there. */
export function TwiceNote({ value, id }: { readonly value: string; readonly id: string }) {
  const text = twiceText(value);
  return text === undefined ? null : (
    <p className="help" id={id}>
      {text}
    </p>
  );
}

/** The name of the zone the computer is set to, such as "America/New_York": a typed time is read in it. */
export const ownZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;
