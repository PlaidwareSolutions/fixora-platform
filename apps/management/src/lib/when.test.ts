import { describe, expect, it } from 'vitest';

import { whenText } from './when';

// the suite runs in the zone of Winnipeg (vitest.config.ts); the format itself is the staff shell's
describe('dates as a person writes them', () => {
  it('shows the time of the computer and the zone, and says so when there is none', () => {
    expect(whenText('2026-11-20T10:00:00.000Z')).toBe('Nov 20, 2026, 4:00 AM CST');
    expect(whenText(null)).toBe('not set');
    expect(whenText(null, 'no end')).toBe('no end');
  });
});
