import { describe, expect, it } from 'vitest';

import { parseUtcInput, toUtcInput, whenUtc } from './time';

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
