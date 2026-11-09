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
