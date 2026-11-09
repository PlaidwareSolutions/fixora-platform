/**
 * Availability as the contractor app shows it (FIX-CON-008). The windows are supply intent that a
 * technician (or the company) has told Fixora about; they are not an assignment, a booking or a
 * promise, and this module derives nothing from them: no "available now", no coverage, no count of
 * hours. It only writes an instant pair as text. The instants are shown in UTC so the same text
 * renders everywhere; the pilot's local zone is not a value this app owns.
 */

/** The calendar date and the minute of an ISO instant in UTC, or undefined when it is not one. */
function parts(instant: string): { readonly date: string; readonly time: string } | undefined {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(instant);
  const date = match?.[1];
  const time = match?.[2];
  return date === undefined || time === undefined ? undefined : { date, time };
}

/** One window as text, or undefined when either end is not an instant (shown as unreadable). */
export function windowText(startsAt: string, endsAt: string): string | undefined {
  const start = parts(startsAt);
  const end = parts(endsAt);
  if (start === undefined || end === undefined) return undefined;
  return start.date === end.date
    ? `${start.date}, ${start.time} to ${end.time} UTC`
    : `${start.date} ${start.time} to ${end.date} ${end.time} UTC`;
}

/** The windows in start order (presentation only; the server's order is not relied on). */
export function inStartOrder<T extends { readonly starts_at: string }>(
  windows: readonly T[],
): readonly T[] {
  return [...windows].sort((a, b) =>
    a.starts_at < b.starts_at ? -1 : a.starts_at > b.starts_at ? 1 : 0,
  );
}
