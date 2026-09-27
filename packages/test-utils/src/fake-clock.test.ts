import { describe, expect, test } from 'vitest';

import { FakeClock } from './fake-clock.js';

describe('FakeClock', () => {
  test('starts at a fixed instant and does not move on its own', () => {
    const clock = new FakeClock();
    expect(clock.nowIso()).toBe('2026-01-01T00:00:00.000Z');
    expect(clock.nowIso()).toBe('2026-01-01T00:00:00.000Z');
  });

  test('advances by an exact duration', () => {
    const clock = new FakeClock('2026-01-01T00:00:00.000Z');
    clock.advance(90_000);
    expect(clock.nowIso()).toBe('2026-01-01T00:01:30.000Z');
    expect(clock.epochMillis()).toBe(Date.parse('2026-01-01T00:01:30.000Z'));
  });

  test('accepts Date, ISO string and epoch milliseconds', () => {
    const iso = '2026-06-15T12:34:56.789Z';
    expect(new FakeClock(new Date(iso)).nowIso()).toBe(iso);
    expect(new FakeClock(iso).nowIso()).toBe(iso);
    expect(new FakeClock(Date.parse(iso)).nowIso()).toBe(iso);
  });

  test('returns independent Date instances', () => {
    const clock = new FakeClock();
    const first = clock.now();
    first.setFullYear(1999);
    expect(clock.now().getUTCFullYear()).toBe(2026);
  });

  test('rejects invalid instants and negative or non-finite advances', () => {
    expect(() => new FakeClock('not a date')).toThrow(RangeError);
    const clock = new FakeClock();
    expect(() => {
      clock.advance(-1);
    }).toThrow(RangeError);
    expect(() => {
      clock.advance(Number.NaN);
    }).toThrow(RangeError);
    expect(() => {
      clock.set('still not a date');
    }).toThrow(RangeError);
  });
});
