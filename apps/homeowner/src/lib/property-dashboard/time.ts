/**
 * Instants (FIX-HO-003 D5): rendered in the time zone the server names for the property being
 * shown. No zone literal exists in the client. With no zone, or one the runtime does not accept,
 * the instant is shown in UTC with a visible suffix: UTC is the wire format's own zone, not a
 * market.
 */
const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatterFor(timeZone: string): Intl.DateTimeFormat | null {
  const cached = formatters.get(timeZone);
  if (cached !== undefined) return cached;
  let made: Intl.DateTimeFormat | null;
  try {
    made = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
  } catch {
    made = null;
  }
  formatters.set(timeZone, made);
  return made;
}

export function formatInstant(iso: string, timeZone: string | null | undefined): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown time';
  if (timeZone !== null && timeZone !== undefined && timeZone.length > 0) {
    const formatter = formatterFor(timeZone);
    if (formatter !== null) return formatter.format(date);
  }
  const utc = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${utc.format(date)} UTC`;
}
