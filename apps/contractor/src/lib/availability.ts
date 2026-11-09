/**
 * Availability as the contractor app shows it (FIX-CON-008). The windows are supply intent that a
 * technician (or the company) has told Fixora about; they are not an assignment, a booking or a
 * promise, and this module derives nothing from them: no "available now", no coverage, no count of
 * hours. It only writes an instant pair as text. The instants are shown in UTC so the same text
 * renders everywhere; the pilot's local zone is not a value this app owns.
 */

/** An ISO 8601 instant with an explicit zone (`Z` or an offset), as a millisecond count, or undefined. */
function instantOf(value: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return undefined;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

/** The UTC date and minute of an instant. */
function utcParts(ms: number): { readonly date: string; readonly time: string } {
  const iso = new Date(ms).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/**
 * One window as text in UTC, or undefined when either end is not a real instant (shown as
 * unreadable). The value is parsed and re-expressed in UTC, so an offset time is converted, never
 * relabelled, and an impossible date is refused.
 */
export function windowText(startsAt: string, endsAt: string): string | undefined {
  const a = instantOf(startsAt);
  const b = instantOf(endsAt);
  if (a === undefined || b === undefined) return undefined;
  const start = utcParts(a);
  const end = utcParts(b);
  return start.date === end.date
    ? `${start.date}, ${start.time} to ${end.time} UTC`
    : `${start.date} ${start.time} to ${end.date} ${end.time} UTC`;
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
