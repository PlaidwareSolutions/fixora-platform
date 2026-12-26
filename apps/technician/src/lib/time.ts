/**
 * Times on the technician schedule screens (FIX-TECH-004 A1). No appointment, offer or availability
 * response carries a time zone (the market zone exists only on the homeowner's property geography),
 * so this app never guesses one: every instant is shown in UTC with the label, and every time the
 * technician types is read as UTC and labelled so.
 */
const WHEN_UTC = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

/** "Sat, Jan 5, 3:00 PM UTC"; an instant that does not parse is "Time unavailable", never a bare unlabeled time. */
export function whenUtc(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? 'Time unavailable' : WHEN_UTC.format(at);
}

const WHEN_HERE = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

/**
 * When something was recorded, on the reader's own clock and named with its zone ("Sat, Jan 5,
 * 9:00 AM CST"). Never for a visit, an arrival window or a homeowner's window: those are in the zone
 * the server states (`zoned-time.ts`).
 */
export function whenHere(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? 'Time unavailable' : WHEN_HERE.format(at);
}

const DAY_UTC = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** A calendar day sent as midnight UTC (an expiry), read back in UTC so it never slips a day. */
export function dayOf(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? 'Date unavailable' : DAY_UTC.format(at);
}

const INPUT_SHAPE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** A `datetime-local` value ("2030-01-05T15:00") read as UTC, as an ISO instant; undefined if it is not a real minute. */
export function parseUtcInput(value: string): string | undefined {
  if (!INPUT_SHAPE.test(value)) return undefined;
  const at = new Date(`${value}:00Z`);
  if (Number.isNaN(at.getTime())) return undefined;
  const iso = at.toISOString();
  // a rolled-over date (e.g. February 30) round-trips to a different text
  return iso.startsWith(value) ? iso : undefined;
}

/** An ISO instant as the `datetime-local` value of its UTC minute; empty text if it does not parse. */
export function toUtcInput(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : at.toISOString().slice(0, 16);
}
