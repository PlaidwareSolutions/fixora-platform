import { afterEach, describe, expect, it, vi } from 'vitest';

import { clockHere, whenHere } from './time';
import { offerStarts } from './visit-time';
import {
  clockIn,
  dayIn,
  deviceZone,
  localDateKey,
  rangeIn,
  whenIn,
  zoneOf,
  zoneSentence,
} from './zoned-time';

const CHICAGO = zoneOf('America/Chicago');

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the zone the server states (FIX-TECH-020, gap G-TECH-020-1)', () => {
  it('is named with its generic name and its IANA id; the zone of the device when none, unusable or hostile', () => {
    expect(CHICAGO).toEqual({
      id: 'America/Chicago',
      local: true,
      label: 'Central Time (America/Chicago)',
    });
    for (const none of [null, undefined, '', 'Not/AZone', 'x'.repeat(65)]) {
      expect(zoneOf(none)).toBe(deviceZone());
    }
    expect(deviceZone().local).toBe(false);
    expect(zoneOf('Etc/UTC')).toEqual({ id: 'UTC', local: true, label: 'UTC' });
  });

  it('names the zone of the device, again after it changes, and says whose zone it is', () => {
    vi.stubEnv('TZ', 'America/Denver');
    expect(deviceZone()).toEqual({
      id: 'America/Denver',
      local: false,
      label: 'Mountain Time (America/Denver)',
    });
    expect(zoneSentence(deviceZone())).toBe(
      "Fixora did not state this area's time zone. Times are in Mountain Time (America/Denver), the time zone of this device.",
    );
    vi.stubEnv('TZ', 'UTC');
    expect(deviceZone()).toEqual({ id: 'UTC', local: false, label: 'UTC' });
    expect(zoneSentence(CHICAGO)).toBe(
      "Times are in Central Time (America/Chicago), the time zone of this job's area.",
    );
  });

  it('is UTC, named so, where the browser cannot tell the zone of the device; no screen fails', () => {
    const real = new Intl.DateTimeFormat().resolvedOptions();
    for (const unknown of [undefined, 'Etc/Unknown']) {
      const spy = vi
        .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
        .mockReturnValue({ ...real, timeZone: unknown as never });
      expect(deviceZone(), String(unknown)).toEqual({ id: 'UTC', local: false, label: 'UTC' });
      expect(whenHere('2030-01-05T15:00:00Z')).toBe('Sat, Jan 5, 3:00 PM UTC');
      expect(clockHere(0)).toBe('12:00 AM UTC');
      spy.mockRestore();
    }
  });

  it('formats an instant in that zone with its abbreviation, never in the device zone', () => {
    vi.stubEnv('TZ', 'Asia/Tokyo');
    // 15:00 UTC in January is 9:00 AM Central Standard Time
    expect(whenIn('2030-01-05T15:00:00Z', CHICAGO)).toBe('Sat, Jan 5, 9:00 AM CST');
    expect(whenIn('2030-01-05T15:00:00Z', zoneOf('UTC'))).toBe('Sat, Jan 5, 3:00 PM UTC');
    expect(whenIn('not a time', CHICAGO)).toBe('Time unavailable');
    // the local date can differ from the UTC date
    expect(dayIn('2030-01-06T03:00:00Z', CHICAGO)).toBe('Sat, Jan 5');
    expect(localDateKey(Date.parse('2030-01-06T03:00:00Z'), CHICAGO.id)).toBe('2030-01-05');
  });
});

describe('DST in America/Chicago: the offered starts are instants, labelled locally', () => {
  const open = [{ startsAt: '2026-01-01T00:00:00Z', endsAt: '2027-01-01T00:00:00Z' }];
  const now = Date.parse('2026-01-01T00:00:00Z');
  const labels = (homeStart: string, homeEnd: string, arrival: number): string[] => {
    const offer = offerStarts([{ startsAt: homeStart, endsAt: homeEnd }], open, arrival, now);
    if (offer.kind !== 'starts') throw new Error(offer.kind);
    return offer.starts.map((s) => clockIn(new Date(s).toISOString(), CHICAGO));
  };

  it('spring forward (Sun Mar 8 2026, 2:00 AM CST becomes 3:00 AM CDT): no start in the missing hour is ever offered', () => {
    // homeowner window 1:00 AM CST (07:00Z) to 5:00 AM CDT (10:00Z): three real hours
    const shown = labels('2026-03-08T07:00:00Z', '2026-03-08T10:00:00Z', 60);
    expect(shown).toEqual([
      '1:00 AM CST',
      '1:30 AM CST',
      '3:00 AM CDT',
      '3:30 AM CDT',
      '4:00 AM CDT',
    ]);
    expect(shown.some((label) => label.startsWith('2:'))).toBe(false);
  });

  it('fall back (Sun Nov 1 2026, 2:00 AM CDT becomes 1:00 AM CST): the repeated hour is offered twice, each told apart by its abbreviation', () => {
    // homeowner window 12:30 AM CDT (05:30Z) to 2:30 AM CST (08:30Z)
    const shown = labels('2026-11-01T05:30:00Z', '2026-11-01T08:30:00Z', 60);
    expect(shown).toEqual([
      '12:30 AM CDT',
      '1:00 AM CDT',
      '1:30 AM CDT',
      '1:00 AM CST',
      '1:30 AM CST',
    ]);
    // the two 1:00 AM starts are different instants, an hour apart
    const offer = offerStarts(
      [{ startsAt: '2026-11-01T05:30:00Z', endsAt: '2026-11-01T08:30:00Z' }],
      open,
      60,
      now,
    );
    if (offer.kind !== 'starts') throw new Error(offer.kind);
    const ones = offer.starts.filter((s) =>
      clockIn(new Date(s).toISOString(), CHICAGO).startsWith('1:00'),
    );
    expect(ones.map((s) => new Date(s).toISOString())).toEqual([
      '2026-11-01T06:00:00.000Z',
      '2026-11-01T07:00:00.000Z',
    ]);
  });

  it('a busy visit on the day of a change leaves the real hours around it: nothing is lost or doubled', () => {
    // 12:30 AM CST to 5:10 AM CDT is three hours and forty minutes; a visit holds 1:20 to 3:10 AM
    const spring = offerStarts(
      [{ startsAt: '2026-03-08T06:30:00Z', endsAt: '2026-03-08T10:10:00Z' }],
      open,
      50,
      now,
      [{ startsAt: '2026-03-08T07:20:00Z', endsAt: '2026-03-08T08:10:00Z' }],
    );
    if (spring.kind !== 'starts') throw new Error(spring.kind);
    expect(spring.starts.map((s) => clockIn(new Date(s).toISOString(), CHICAGO))).toEqual([
      '12:30 AM CST',
      '3:10 AM CDT',
      '3:30 AM CDT',
      '4:00 AM CDT',
      '4:20 AM CDT',
    ]);
    // the repeated hour: a visit in the first 1 AM hour leaves the second one free
    const fall = offerStarts(
      [{ startsAt: '2026-11-01T06:00:00Z', endsAt: '2026-11-01T08:00:00Z' }],
      open,
      60,
      now,
      [{ startsAt: '2026-11-01T06:00:00Z', endsAt: '2026-11-01T07:00:00Z' }],
    );
    if (fall.kind !== 'starts') throw new Error(fall.kind);
    expect(fall.starts.map((s) => clockIn(new Date(s).toISOString(), CHICAGO))).toEqual([
      '1:00 AM CST',
    ]);
  });

  it('a window that spans the change is stated with both abbreviations (a 120-minute window from 1:30 AM CDT ends at 2:30 AM CST)', () => {
    expect(clockIn('2026-11-01T06:30:00Z', CHICAGO)).toBe('1:30 AM CDT');
    expect(clockIn('2026-11-01T08:30:00Z', CHICAGO)).toBe('2:30 AM CST');
  });

  it('a window names its day once only when both ends are on it, under one zone name', () => {
    const range = (from: string, to: string) => rangeIn(from, to, CHICAGO).join(' to ');
    expect(range('2030-01-05T15:00:00Z', '2030-01-05T17:00:00Z')).toBe(
      'Sat, Jan 5, 9:00 AM to 11:00 AM CST',
    );
    // over local midnight, though on one UTC day: both days
    expect(range('2030-01-06T05:00:00Z', '2030-01-06T07:00:00Z')).toBe(
      'Sat, Jan 5, 11:00 PM CST to Sun, Jan 6, 1:00 AM CST',
    );
    // over the clock change: both zone names
    expect(range('2026-11-01T06:30:00Z', '2026-11-01T08:30:00Z')).toBe(
      'Sun, Nov 1, 1:30 AM CDT to Sun, Nov 1, 2:30 AM CST',
    );
    expect(range('nonsense', '2030-01-05T17:00:00Z')).toBe(
      'Time unavailable to Sat, Jan 5, 11:00 AM CST',
    );
  });
});
