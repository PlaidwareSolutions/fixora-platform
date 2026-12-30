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

/**
 * The instant of a typed `datetime-local` value in the computer's own zone; `undefined` when it names no
 * real minute: a day that does not exist, or the hour the clocks jump over in spring. Of the hour that
 * comes twice in autumn it is the first.
 */
export function instantOfLocal(value: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (match === null) return undefined;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = match.slice(1).map(Number);
  const at = new Date(value);
  return at.getFullYear() === year &&
    at.getMonth() + 1 === month &&
    at.getDate() === day &&
    at.getHours() === hour &&
    at.getMinutes() === minute
    ? at.toISOString()
    : undefined;
}

/** "America/Winnipeg": the zone a typed time is read in, for the hint at the field. */
export const ownZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;
