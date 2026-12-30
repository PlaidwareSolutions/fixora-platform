import { ownZone } from '@fixora/shared-types';

/**
 * Times in a named zone (FIX-TECH-020 lead ruling; gap G-TECH-020-1). For a job or a visit the zone comes
 * from the SERVER (`time_zone` on the job and on the technician's appointment read, the IANA zone of the
 * region's market). Where the server states none, or one this browser does not know, and for the
 * technician's own times, it is the zone of this device, and the screen names it (dated note of
 * 2026-12-30). This is the only module that reads the device's zone; instants on the wire stay UTC.
 *
 * DST: the choices the visit-time form offers are built from INSTANTS stepped through the offered
 * ranges and only then given a local label, so a local time that does not exist (the hour skipped
 * when clocks go forward) can never be offered, and a local time that happens twice (the hour
 * repeated when clocks go back) is offered twice, each labelled with its own zone abbreviation (for
 * example "1:30 AM CDT" and "1:30 AM CST"). A time that is typed (availability, a new arrival window)
 * is read by the one shared rule, `instantOfLocal`.
 */

export interface Zone {
  /** The IANA name used for formatting. */
  readonly id: string;
  /** True when the server stated it for the job's area; false for the zone of this device. */
  readonly local: boolean;
  /** How the zone is named to the person, for example "Mountain Time (America/Denver)". */
  readonly label: string;
}

function usable(id: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: id });
    return true;
  } catch {
    return false;
  }
}

function named(id: string, local: boolean): Zone {
  if (id === 'UTC' || id === 'Etc/UTC') return Object.freeze({ id: 'UTC', local, label: 'UTC' });
  let generic: string | undefined;
  try {
    generic = new Intl.DateTimeFormat('en-US', { timeZone: id, timeZoneName: 'longGeneric' })
      .formatToParts(new Date(0))
      .find((p) => p.type === 'timeZoneName')?.value;
  } catch {
    generic = undefined;
  }
  const label = generic === undefined || generic === id ? id : `${generic} (${id})`;
  return Object.freeze({ id, local, label });
}

let device: Zone | undefined;
/** The zone this device is set to, named. Asked each time: a phone changes it on the way. */
export function deviceZone(): Zone {
  const id = ownZone();
  if (device?.id !== id) device = named(id, false);
  return device;
}

/** The zone the server stated, named; the device's own when none was stated or it is not usable here. */
export function zoneOf(stated: string | null | undefined): Zone {
  return typeof stated !== 'string' || stated === '' || stated.length > 64 || !usable(stated)
    ? deviceZone()
    : named(stated, true);
}

/** The sentence that names the zone of a job's times. */
export const zoneSentence = (zone: Zone): string =>
  zone.local
    ? `Times are in ${zone.label}, the time zone of this job's area.`
    : `Fixora did not state this area's time zone. Times are in ${zone.label}, the time zone of this device.`;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: Zone, kind: 'when' | 'day' | 'clock'): Intl.DateTimeFormat {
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
              timeZoneName: 'short',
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
