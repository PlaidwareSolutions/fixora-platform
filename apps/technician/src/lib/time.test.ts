import { afterEach, describe, expect, it, vi } from 'vitest';

import { dayOf, parseUtcInput, toUtcInput, whenHere, whenUtc } from './time';

describe('times are UTC and say so (FIX-TECH-004 A1)', () => {
  it('formats an instant in UTC with the label, whatever the device zone', () => {
    expect(whenUtc('2030-01-05T15:00:00Z')).toBe('Sat, Jan 5, 3:00 PM UTC');
    expect(whenUtc('2030-01-05T15:00:00-06:00')).toBe('Sat, Jan 5, 9:00 PM UTC');
  });
  it('an unparseable instant is a neutral "time unavailable", never a bare unlabeled time', () => {
    expect(whenUtc('soon')).toBe('Time unavailable');
    expect(whenUtc('')).toBe('Time unavailable');
    expect(whenUtc('2030-13-45T99:00:00Z')).not.toMatch(/2030|13|99/);
  });
  it('reads a typed minute as UTC and rejects anything that is not a real minute', () => {
    expect(parseUtcInput('2030-01-05T15:00')).toBe('2030-01-05T15:00:00.000Z');
    for (const bad of [
      '',
      '2030-02-30T10:00',
      '2030-01-05',
      '2030-01-05T25:00',
      '2030-01-05T15:00:00Z',
      'x',
    ]) {
      expect(parseUtcInput(bad), bad).toBeUndefined();
    }
  });
  it('round-trips an instant to its input text', () => {
    expect(toUtcInput('2030-01-05T15:00:00Z')).toBe('2030-01-05T15:00');
    expect(toUtcInput('nope')).toBe('');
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
