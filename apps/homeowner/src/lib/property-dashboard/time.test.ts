import { describe, expect, it } from 'vitest';

import { formatInstant } from './time';

describe('formatInstant (AC-05)', () => {
  const instant = '2026-03-02T01:15:00.000Z';
  it('renders the same instant differently under two fixture zones', () => {
    const a = formatInstant(instant, 'Pacific/Auckland');
    const b = formatInstant(instant, 'Pacific/Honolulu');
    expect(a).not.toBe(b);
    expect(a).toContain('Mar 2');
    expect(b).toContain('Mar 1');
  });

  it('falls back to UTC with a visible suffix for a null, empty or invalid zone', () => {
    for (const zone of [null, undefined, '', 'Not/AZone']) {
      expect(formatInstant(instant, zone)).toMatch(/ UTC$/);
    }
    expect(formatInstant(instant, null)).toContain('1:15');
  });

  it('does not throw on an unreadable instant', () => {
    expect(formatInstant('not a time', 'Pacific/Auckland')).toBe('Unknown time');
  });
});
