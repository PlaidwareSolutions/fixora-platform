import { describe, expect, it } from 'vitest';

import { dayText, minuteText, timeText } from './dates';

const at = (iso: string): number => Date.parse(iso);

describe('dates as a person writes them, always in UTC', () => {
  it('writes the day of the instant in UTC, whatever offset it was sent in', () => {
    expect(dayText(at('2026-11-01T23:59:00Z'))).toBe('Nov 1, 2026');
    expect(dayText(at('2026-12-31T20:00:00-05:00'))).toBe('Jan 1, 2027');
  });

  it('writes midnight and noon the way a clock shows them', () => {
    expect(timeText(at('2026-11-01T00:00:00Z'))).toBe('12:00 AM');
    expect(timeText(at('2026-11-01T11:59:00Z'))).toBe('11:59 AM');
    expect(timeText(at('2026-11-01T12:00:00Z'))).toBe('12:00 PM');
    expect(timeText(at('2026-11-01T17:05:00Z'))).toBe('5:05 PM');
  });

  it('names the zone wherever a time is shown with its day', () => {
    expect(minuteText(at('2026-11-27T14:05:09.123Z'))).toBe('Nov 27, 2026, 2:05 PM UTC');
  });
});
