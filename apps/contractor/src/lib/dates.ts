/**
 * Dates and times as a person writes them. A time is shown in the viewer's own zone with its short
 * name; the instant itself stays in the page's `<time>` where there is one. A date that was entered as
 * a date (an expiry) is a calendar day, sent as midnight UTC, so it is read back in UTC and never
 * slips to the day before. The words are written here and not by `Intl`, whose spacing differs
 * between engines; only the zone's name comes from `Intl`.
 */
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

const day = (year: number, month: number, date: number): string =>
  `${MONTHS[month] ?? ''} ${String(date)}, ${String(year)}`;

/** A calendar day sent as midnight UTC: `Nov 1, 2026`, the same everywhere. */
export function dayText(ms: number): string {
  const at = new Date(ms);
  return day(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
}

/** The viewer's day of an instant: `Nov 1, 2026`. */
export function localDayText(ms: number): string {
  const at = new Date(ms);
  return day(at.getFullYear(), at.getMonth(), at.getDate());
}

/** The viewer's minute of an instant: `2:05 PM`. */
export function timeText(ms: number): string {
  const at = new Date(ms);
  const hour = at.getHours();
  return `${String(hour % 12 === 0 ? 12 : hour % 12)}:${String(at.getMinutes()).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** The short name of the viewer's zone at that instant: `CST`, `GMT+1`, `UTC`. */
export function zoneText(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(ms);
  return parts.find((part) => part.type === 'timeZoneName')?.value ?? '';
}

/** Day, time and zone: `Nov 27, 2026, 8:05 AM CST`. */
export function minuteText(ms: number): string {
  return `${localDayText(ms)}, ${timeText(ms)} ${zoneText(ms)}`.trimEnd();
}
