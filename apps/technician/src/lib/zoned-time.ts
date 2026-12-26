/**
 * Times in the service region's own zone (FIX-TECH-020 lead ruling; gap G-TECH-020-1). The zone comes
 * from the SERVER (`time_zone` on the job and on the technician's appointment read, the IANA zone of
 * the region's market); the device's zone is never used. Every instant on the wire stays UTC; this
 * module only names and formats them. A zone the browser does not know, or none, falls back to UTC
 * with the label (FIX-TECH-004 A1).
 *
 * DST: the choices the visit-time form offers are built from INSTANTS stepped through the offered
 * ranges and only then given a local label, so a local time that does not exist (the hour skipped
 * when clocks go forward) can never be offered, and a local time that happens twice (the hour
 * repeated when clocks go back) is offered twice, each labelled with its own zone abbreviation (for
 * example "1:30 AM CDT" and "1:30 AM CST"). No typed local time is ever converted: the person picks
 * from instants, so no wall time has to be resolved to an instant on the device.
 */

export interface Zone {
  /** The IANA name used for formatting; `UTC` when the server stated none or the browser lacks it. */
  readonly id: string;
  /** True when the server stated a zone this browser can use. */
  readonly local: boolean;
  /** How the zone is named to the person, for example "Mountain Time (America/Denver)". */
  readonly label: string;
}

export const UTC_ZONE: Zone = Object.freeze({ id: 'UTC', local: false, label: 'UTC' });

function usable(id: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: id });
    return true;
  } catch {
    return false;
  }
}

/** The zone the server stated, named; UTC (labelled) when none was stated or it is not usable here. */
export function zoneOf(stated: string | null | undefined): Zone {
  if (typeof stated !== 'string' || stated === '' || stated.length > 64 || !usable(stated)) {
    return UTC_ZONE;
  }
  if (stated === 'UTC' || stated === 'Etc/UTC') return UTC_ZONE;
  let generic: string | undefined;
  try {
    generic = new Intl.DateTimeFormat('en-US', { timeZone: stated, timeZoneName: 'longGeneric' })
      .formatToParts(new Date(0))
      .find((p) => p.type === 'timeZoneName')?.value;
  } catch {
    generic = undefined;
  }
  const label = generic === undefined || generic === stated ? stated : `${generic} (${stated})`;
  return Object.freeze({ id: stated, local: true, label });
}

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: Zone, kind: 'when' | 'day' | 'clock' | 'plain'): Intl.DateTimeFormat {
  const key = `${zone.id}|${kind}`;
  let found = formats.get(key);
  if (found === undefined) {
    const options: Intl.DateTimeFormatOptions =
      kind === 'day'
        ? { weekday: 'short', month: 'short', day: 'numeric', timeZone: zone.id }
        : kind === 'clock'
          ? { hour: 'numeric', minute: '2-digit', timeZone: zone.id, timeZoneName: 'short' }
          : {
              weekday: 'short',
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
              timeZone: zone.id,
              ...(kind === 'plain' ? {} : { timeZoneName: 'short' as const }),
            };
    found = new Intl.DateTimeFormat('en-US', options);
    formats.set(key, found);
  }
  return found;
}

const parse = (iso: string): Date | undefined => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? undefined : at;
};

/** "Sat, Jan 5, 9:00 AM CST"; an instant that does not parse is "Time unavailable". */
export function whenIn(iso: string, zone: Zone): string {
  const at = parse(iso);
  return at === undefined ? 'Time unavailable' : format(zone, 'when').format(at);
}

/** The local calendar day of an instant, "Sat, Jan 5". */
export function dayIn(iso: string, zone: Zone): string {
  const at = parse(iso);
  return at === undefined ? 'Time unavailable' : format(zone, 'day').format(at);
}

/** The local clock time with the zone's abbreviation, "9:00 AM CST". */
export function clockIn(iso: string, zone: Zone): string {
  const at = parse(iso);
  return at === undefined ? 'Time unavailable' : format(zone, 'clock').format(at);
}

/**
 * A window in words: "Sat, Jan 5, 9:00 AM" and "11:00 AM CST" when both ends are on one local day and
 * under one zone abbreviation; else each end in full, so a window over midnight or a clock change
 * still reads truthfully.
 */
export function rangeIn(startsAt: string, endsAt: string, zone: Zone): readonly [string, string] {
  const from = parse(startsAt);
  const to = parse(endsAt);
  const short = (at: Date): string | undefined =>
    format(zone, 'clock')
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value;
  if (
    from !== undefined &&
    to !== undefined &&
    localDateKey(from.getTime(), zone.id) === localDateKey(to.getTime(), zone.id) &&
    short(from) === short(to)
  ) {
    return [format(zone, 'plain').format(from), clockIn(endsAt, zone)];
  }
  return [whenIn(startsAt, zone), whenIn(endsAt, zone)];
}

/** The same window without its day, for a page that already names it: "9:00 AM to 11:00 AM CST". */
export function clockRangeIn(startsAt: string, endsAt: string, zone: Zone): string {
  const [from, to] = rangeIn(startsAt, endsAt, zone);
  const day = `${dayIn(startsAt, zone)}, `;
  return `${from.startsWith(day) ? from.slice(day.length) : from} to ${to}`;
}

export interface LocalTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

const numeric = new Map<string, Intl.DateTimeFormat>();
/** The local wall-clock fields of an instant in a zone. */
export function localOf(ms: number, zoneId: string): LocalTime {
  let f = numeric.get(zoneId);
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zoneId,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
    numeric.set(zoneId, f);
  }
  const parts = Object.fromEntries(
    f.formatToParts(new Date(ms)).map((p) => [p.type, p.value] as const),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** The local calendar date of an instant in a zone, `YYYY-MM-DD` (a grouping key, never sent). */
export function localDateKey(ms: number, zoneId: string): string {
  const l = localOf(ms, zoneId);
  return `${String(l.year)}-${String(l.month).padStart(2, '0')}-${String(l.day).padStart(2, '0')}`;
}
