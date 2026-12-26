import { afterEach, describe, expect, it } from 'vitest';

import { windowParts } from './availability';
import { dayText, localDayText, minuteText, timeText, zoneText } from './dates';

/** A window as the screen reads: its start, then its end. */
const windowText = (startsAt: string, endsAt: string): string | undefined => {
  const parts = windowParts(startsAt, endsAt);
  return parts === undefined ? undefined : `${parts.start} ${parts.end}`;
};

const at = (iso: string): number => Date.parse(iso);
const before = process.env.TZ;
const inZone = (zone: string): void => {
  process.env.TZ = zone;
};

describe('dates as a person writes them', () => {
  afterEach(() => {
    process.env.TZ = before;
  });

  it('reads a date that was entered as a date back as that day in every zone', () => {
    for (const zone of ['UTC', 'America/Chicago', 'Asia/Karachi']) {
      inZone(zone);
      expect(dayText(at('2026-11-01T00:00:00Z'))).toBe('Nov 1, 2026');
    }
  });

  it("writes an instant in the viewer's own zone, with the zone's short name", () => {
    inZone('America/Chicago');
    expect(minuteText(at('2026-11-27T14:05:09.123Z'))).toBe('Nov 27, 2026, 8:05 AM CST');
    expect(minuteText(at('2026-07-01T03:00:00Z'))).toBe('Jun 30, 2026, 10:00 PM CDT');
    expect(localDayText(at('2026-11-02T03:00:00Z'))).toBe('Nov 1, 2026');
    inZone('UTC');
    expect(minuteText(at('2026-11-27T14:05:09.123Z'))).toBe('Nov 27, 2026, 2:05 PM UTC');
  });

  it('writes noon, midnight and the minutes in full', () => {
    inZone('UTC');
    expect(timeText(at('2026-11-01T00:00:00Z'))).toBe('12:00 AM');
    expect(timeText(at('2026-11-01T11:59:00Z'))).toBe('11:59 AM');
    expect(timeText(at('2026-11-01T12:00:00Z'))).toBe('12:00 PM');
    expect(timeText(at('2026-11-01T17:05:00Z'))).toBe('5:05 PM');
  });

  it('names the zone at both ends of a window that crosses the clock change', () => {
    inZone('America/Chicago');
    expect(zoneText(at('2026-11-01T05:00:00Z'))).toBe('CDT');
    expect(windowText('2026-11-01T05:00:00Z', '2026-11-01T14:00:00Z')).toBe(
      'Nov 1, 2026, 12:00 AM CDT to 8:00 AM CST',
    );
    expect(windowText('2026-11-10T14:00:00Z', '2026-11-10T23:00:00Z')).toBe(
      'Nov 10, 2026, 8:00 AM to 5:00 PM CST',
    );
  });
});
