import { localDayText, timeText, zoneText } from './dates';

/**
 * Availability as the contractor app shows it (FIX-CON-008). The windows are supply intent that a
 * technician (or the company) has told Fixora about; they are not an assignment, a booking or a
 * promise, and this module derives nothing from them: no "available now", no coverage, no count of
 * hours. It only writes an instant pair as text, in the viewer's own zone, which is always named.
 */

/** An ISO 8601 instant with an explicit zone (`Z` or an offset), as a millisecond count, or undefined. */
function instantOf(value: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return undefined;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * One window as its start and its end, or undefined when either is not a real instant (shown as
 * unreadable). Each value is parsed and written in the viewer's own zone, so an offset time is
 * converted, never relabelled, and an impossible date is refused. A window inside one day names the
 * day once; the zone is named once, unless the clocks change inside the window.
 */
export function windowParts(
  startsAt: string,
  endsAt: string,
): { readonly start: string; readonly end: string } | undefined {
  const a = instantOf(startsAt);
  const b = instantOf(endsAt);
  if (a === undefined || b === undefined) return undefined;
  const zone = zoneText(b);
  const day = localDayText(a) === localDayText(b) ? '' : `${localDayText(b)}, `;
  return {
    start: `${localDayText(a)}, ${timeText(a)}${zoneText(a) === zone ? '' : ` ${zoneText(a)}`}`,
    end: `to ${day}${timeText(b)} ${zone}`.trimEnd(),
  };
}

/** The windows in start order by instant (presentation only); unreadable values sort last. */
export function inStartOrder<T extends { readonly starts_at: string }>(
  windows: readonly T[],
): readonly T[] {
  const key = (w: T): number => instantOf(w.starts_at) ?? Number.POSITIVE_INFINITY;
  return [...windows].sort((x, y) => {
    const a = key(x);
    const b = key(y);
    return a === b ? 0 : a < b ? -1 : 1;
  });
}
