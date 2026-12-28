import { describe, expect, it } from 'vitest';

import { dayText, whenText } from './when';

describe('dates as a person writes them', () => {
  it('shows the day and the time in UTC, and says the zone', () => {
    expect(whenText('2026-11-20T10:00:00.000Z')).toBe('20 Nov 2026, 10:00 UTC');
    expect(whenText('2027-01-01T09:05:59.000Z')).toBe('1 Jan 2027, 09:05 UTC');
    expect(dayText('2026-12-01T00:00:00.000Z')).toBe('1 Dec 2026');
  });

  it('says so when there is none, and never invents a date', () => {
    expect(whenText(null)).toBe('not set');
    expect(whenText(null, 'no end')).toBe('no end');
    expect(whenText('soon')).toBe('soon');
    expect(dayText('2026-13-01')).toBe('2026-13-01');
  });
});
