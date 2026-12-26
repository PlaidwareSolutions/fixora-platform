/**
 * Dates and times as a person writes them. The instant is always shown in UTC (the zone the screens
 * state), so the same answer reads the same on the server, in every browser and on every device. The
 * words are written here and not by `Intl`, whose spacing differs between engines.
 */
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

/** The UTC day of an instant in milliseconds: `Nov 1, 2026`. */
export function dayText(ms: number): string {
  const at = new Date(ms);
  return `${MONTHS[at.getUTCMonth()] ?? ''} ${String(at.getUTCDate())}, ${String(at.getUTCFullYear())}`;
}

/** The UTC minute of an instant in milliseconds: `2:05 PM`. */
export function timeText(ms: number): string {
  const at = new Date(ms);
  const hour = at.getUTCHours();
  return `${String(hour % 12 === 0 ? 12 : hour % 12)}:${String(at.getUTCMinutes()).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** Both, with the zone: `Nov 27, 2026, 2:05 PM UTC`. */
export function minuteText(ms: number): string {
  return `${dayText(ms)}, ${timeText(ms)} UTC`;
}
