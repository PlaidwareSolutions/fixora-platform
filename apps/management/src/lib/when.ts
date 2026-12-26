/**
 * Dates as a person writes them, always in UTC and always saying so when a time is shown. Read from
 * the server's own text (an RFC 3339 instant in UTC), so no local time zone or locale changes them.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "20 Nov 2026" of `2026-11-20...`; the text itself when it is not a date. */
export function dayText(at: string): string {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})/.exec(at) ?? [];
  const name = MONTHS[Number(month) - 1];
  return year === undefined || day === undefined || name === undefined
    ? at
    : `${String(Number(day))} ${name} ${year}`;
}

/** "20 Nov 2026, 10:00 UTC"; `none` when there is no instant. */
export function whenText(at: string | null, none = 'not set'): string {
  if (at === null) return none;
  const time = at.slice(11, 16);
  return /^\d{2}:\d{2}$/.test(time) ? `${dayText(at)}, ${time} UTC` : dayText(at);
}
