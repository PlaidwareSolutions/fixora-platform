/**
 * Calendar days as plain keys, `YYYY-MM-DD`, for the week calendar. Pure: it knows no visit, no
 * screen and no time zone. Which day an instant belongs to is decided by `localDateKey`
 * (`zoned-time.ts`), in the zone the server states; from there on a day is only a name on a grid.
 */
const DAY_MS = 86_400_000;
const KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Midnight UTC of a day key, used only to step and to name days. */
function at(key: string): number {
  return KEY.test(key) ? Date.parse(`${key}T00:00:00Z`) : Number.NaN;
}

const keyOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The day `days` after `key` (before it when negative). */
export const addDays = (key: string, days: number): string => keyOf(at(key) + days * DAY_MS);

/** The seven days of the week that holds `key`, Monday first. */
export function weekOf(key: string): readonly string[] {
  const back = (new Date(at(key)).getUTCDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, i) => addDays(key, i - back));
}

/** The whole weeks that show the month of `key`, Monday first (so with days of its neighbours). */
export function monthOf(key: string): readonly string[] {
  const month = key.slice(0, 7);
  const days: string[] = [];
  let week = weekOf(`${month}-01`);
  while (week.some((day) => day.startsWith(month))) {
    days.push(...week);
    week = weekOf(addDays(week[0] ?? key, 7));
  }
  return days;
}

/** The same day of the month before or after; the last day where that month is shorter. */
export function addMonths(key: string, months: number): string {
  const [year = 0, month = 1, day = 1] = key.split('-').map(Number);
  const last = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return keyOf(Date.UTC(year, month - 1 + months, Math.min(day, last)));
}

const named = (options: Intl.DateTimeFormatOptions): ((key: string) => string) => {
  const format = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
  return (key) => format.format(at(key));
};
/** "December 2026" */
export const monthTitle = named({ month: 'long', year: 'numeric' });
/** "Sat, Dec 26" */
export const dayTitle = named({ weekday: 'short', month: 'short', day: 'numeric' });
/** "Sat" */
export const weekdayName = named({ weekday: 'short' });
/** "26", without the zero of "05" */
export const dayNumber = (key: string): string => String(new Date(at(key)).getUTCDate());

/** The first of `days` after `key`, or on it when `inclusive`; undefined when there is none. */
export function nextDay(
  days: Iterable<string>,
  key: string,
  inclusive = false,
): string | undefined {
  // keys of one length sort as days
  return [...days].filter((d) => d > key || (inclusive && d === key)).sort()[0];
}
