import { describe, expect, it } from 'vitest';

import { inStartOrder, windowParts } from './availability';

/** A window as the screen reads: its start, then its end. */
const windowText = (startsAt: string, endsAt: string): string | undefined => {
  const parts = windowParts(startsAt, endsAt);
  return parts === undefined ? undefined : `${parts.start} ${parts.end}`;
};

describe('availability text (FIX-CON-008)', () => {
  it('writes a same-day window once and a multi-day window in full, in UTC', () => {
    expect(windowText('2026-11-10T08:00:00.000Z', '2026-11-10T17:30:00.000Z')).toBe(
      'Nov 10, 2026, 8:00 AM to 5:30 PM UTC',
    );
    expect(windowText('2026-11-10T20:00:00.000Z', '2026-11-11T04:00:00.000Z')).toBe(
      'Nov 10, 2026, 8:00 PM to Nov 11, 2026, 4:00 AM UTC',
    );
  });

  it('refuses text that is not an instant rather than guessing', () => {
    expect(windowText('tomorrow', '2026-11-10T17:00:00.000Z')).toBeUndefined();
    expect(windowText('2026-11-10T08:00:00.000Z', '')).toBeUndefined();
  });

  it('converts an offset time to UTC instead of relabelling it, and refuses impossible values', () => {
    expect(windowText('2026-11-10T08:00:00-05:00', '2026-11-10T12:00:00-05:00')).toBe(
      'Nov 10, 2026, 1:00 PM to 5:00 PM UTC',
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
