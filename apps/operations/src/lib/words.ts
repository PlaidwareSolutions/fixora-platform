/**
 * Plain words for what the server sends as data (Client Standard section 24): times and closed codes.
 * Presentation only; what is sent back to the server is never taken from here.
 */

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const two = (value: number): string => String(value).padStart(2, '0');

/** "28 Nov 2026, 12:00 UTC": the same in every browser, and the zone is always said. */
export function whenText(iso: string, seconds = false): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  const time = `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
  return `${String(date.getUTCDate())} ${MONTHS[date.getUTCMonth()] ?? ''} ${String(date.getUTCFullYear())}, ${time}${seconds ? `:${two(date.getUTCSeconds())}` : ''} UTC`;
}

/**
 * A closed code as words: `NO_ELIGIBLE_TECHNICIAN` reads "No eligible technician". A short single
 * word is an abbreviation (`HVAC`) and stays as it is; so does anything that is no code.
 */
export function readableCode(code: string): string {
  if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(code)) return code;
  if (!code.includes('_') && code.length <= 4) return code;
  return readableStatus(code);
}

/** The same for a record's status, which is never an abbreviation: `OPEN` reads "Open". */
export function readableStatus(code: string): string {
  if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(code)) return code;
  const words = code.toLowerCase().split('_').join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
