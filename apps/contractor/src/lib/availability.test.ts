import { describe, expect, it } from 'vitest';

import { inStartOrder, windowText } from './availability';

describe('availability text (FIX-CON-008)', () => {
  it('writes a same-day window once and a multi-day window in full, in UTC', () => {
    expect(windowText('2026-11-10T08:00:00.000Z', '2026-11-10T17:30:00.000Z')).toBe(
      '2026-11-10, 08:00 to 17:30 UTC',
    );
    expect(windowText('2026-11-10T20:00:00.000Z', '2026-11-11T04:00:00.000Z')).toBe(
      '2026-11-10 20:00 to 2026-11-11 04:00 UTC',
    );
  });

  it('refuses text that is not an instant rather than guessing', () => {
    expect(windowText('tomorrow', '2026-11-10T17:00:00.000Z')).toBeUndefined();
    expect(windowText('2026-11-10T08:00:00.000Z', '')).toBeUndefined();
  });

  it('converts an offset time to UTC instead of relabelling it, and refuses impossible values', () => {
    expect(windowText('2026-11-10T08:00:00-05:00', '2026-11-10T12:00:00-05:00')).toBe(
      '2026-11-10, 13:00 to 17:00 UTC',
    );
    expect(windowText('2026-13-45T99:99:00Z', '2026-11-10T17:00:00Z')).toBeUndefined();
    expect(windowText('2026-11-10T08:00', '2026-11-10T17:00Z')).toBeUndefined();
  });

  it('orders by instant, not by text, across offsets', () => {
    const ordered = inStartOrder([
      { starts_at: '2026-11-10T08:00:00-05:00' },
      { starts_at: '2026-11-10T10:00:00Z' },
    ]);
    expect(ordered.map((w) => w.starts_at)).toEqual([
      '2026-11-10T10:00:00Z',
      '2026-11-10T08:00:00-05:00',
    ]);
  });

  it('orders windows by start without changing the input', () => {
    const input = [
      { starts_at: '2026-11-12T08:00:00.000Z' },
      { starts_at: '2026-11-10T08:00:00.000Z' },
    ];
    expect(inStartOrder(input).map((w) => w.starts_at)).toEqual([
      '2026-11-10T08:00:00.000Z',
      '2026-11-12T08:00:00.000Z',
    ]);
    expect(input[0]?.starts_at).toBe('2026-11-12T08:00:00.000Z');
  });
});
