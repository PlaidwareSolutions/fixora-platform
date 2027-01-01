import { afterEach, describe, expect, it, vi } from 'vitest';

import { clockHere, dayOf, whenHere } from './time';

describe("the technician's own times are in the zone of the device, and say which", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('formats an instant with the short name of the zone, whatever offset it came with', () => {
    expect(whenHere('2030-01-05T15:00:00Z')).toBe('Sat, Jan 5, 9:00 AM CST');
    expect(whenHere('2030-07-05T15:00:00-06:00')).toBe('Fri, Jul 5, 4:00 PM CDT');
    expect(clockHere(Date.parse('2030-01-05T15:00:00Z'))).toBe('9:00 AM CST');
  });
  it('follows the device when it changes its zone', () => {
    vi.stubEnv('TZ', 'America/Denver');
    expect(whenHere('2030-01-05T15:00:00Z')).toBe('Sat, Jan 5, 8:00 AM MST');
    vi.stubEnv('TZ', 'UTC');
    expect(whenHere('2030-01-05T15:00:00Z')).toBe('Sat, Jan 5, 3:00 PM UTC');
  });
  it('an unparseable instant is a neutral "time unavailable", never a bare unlabeled time', () => {
    expect(whenHere('soon')).toBe('Time unavailable');
    expect(whenHere('')).toBe('Time unavailable');
    expect(whenHere('2030-13-45T99:00:00Z')).not.toMatch(/2030|13|99/);
  });
});

describe('when something was recorded, and a day that is a day', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  it('names the zone of the clock it uses', async () => {
    for (const [zone, text] of [
      ['America/Chicago', 'Sat, Jan 5, 9:00 AM CST'],
      ['UTC', 'Sat, Jan 5, 3:00 PM UTC'],
    ] as const) {
      vi.stubEnv('TZ', zone);
      vi.resetModules();
      const time = await import('./time');
      expect(time.whenHere('2030-01-05T15:00:00Z')).toBe(text);
    }
    expect(whenHere('soon')).toBe('Time unavailable');
  });
  it('an expiry day never slips to the day before', async () => {
    vi.stubEnv('TZ', 'America/Chicago');
    vi.resetModules();
    const time = await import('./time');
    expect(time.dayOf('2030-01-05T00:00:00Z')).toBe('Jan 5, 2030');
    expect(dayOf('')).toBe('Date unavailable');
  });
});
