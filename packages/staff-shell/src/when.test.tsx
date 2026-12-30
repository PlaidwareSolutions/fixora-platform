import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { When, clockText, dayText, instantOfLocal, utcText, whenText } from './when.js';

const CHICAGO = { zone: 'America/Chicago' };

describe('times on the staff screens', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('writes a plain date, the time and the short name of the zone', () => {
    expect(whenText('2026-12-21T10:00:00.000Z', CHICAGO)).toBe('Dec 21, 2026, 4:00 AM CST');
    expect(whenText('2026-07-01T03:04:05.000Z', { ...CHICAGO, seconds: true })).toBe(
      'Jun 30, 2026, 10:04:05 PM CDT',
    );
    expect(whenText('2026-12-31T20:30:00-05:00', { zone: 'UTC' })).toBe('Jan 1, 2027, 1:30 AM UTC');
    expect(clockText('2026-12-21T10:00:05.000Z', { ...CHICAGO, seconds: true })).toBe(
      '4:00:05 AM CST',
    );
    expect(whenText('soon')).toBe('Unknown');
  });

  it('tells the two hours apart when the clocks go back, and skips none when they go forward', () => {
    expect(whenText('2026-11-01T06:30:00.000Z', CHICAGO)).toBe('Nov 1, 2026, 1:30 AM CDT');
    expect(whenText('2026-11-01T07:30:00.000Z', CHICAGO)).toBe('Nov 1, 2026, 1:30 AM CST');
    expect(whenText('2026-03-08T07:59:00.000Z', CHICAGO)).toBe('Mar 8, 2026, 1:59 AM CST');
    expect(whenText('2026-03-08T08:00:00.000Z', CHICAGO)).toBe('Mar 8, 2026, 3:00 AM CDT');
  });

  it('gives the day it was there, and leaves a date without a time as it is', () => {
    expect(dayText('2026-12-01T00:00:00.000Z', CHICAGO.zone)).toBe('Nov 30, 2026');
    expect(dayText('2026-12-01T00:00:00.000Z', 'UTC')).toBe('Dec 1, 2026');
    expect(dayText('2026-12-01', CHICAGO.zone)).toBe('Dec 1, 2026');
    expect(dayText('2026-13-01')).toBe('Unknown');
  });

  it('is the time of the computer when no zone is named, with UTC as the title', () => {
    vi.stubEnv('TZ', 'America/Denver');
    expect(whenText('2026-12-21T10:00:00.000Z')).toBe('Dec 21, 2026, 3:00 AM MST');
    vi.stubEnv('TZ', 'America/Chicago');
    expect(renderToStaticMarkup(<When iso="2026-12-21T10:00:00.000Z" />)).toBe(
      '<time dateTime="2026-12-21T10:00:00.000Z" title="Dec 21, 2026, 10:00:00 AM UTC">Dec 21, 2026, 4:00 AM CST</time>',
    );
    expect(utcText('2026-12-21T10:00:00.000Z')).toBe('Dec 21, 2026, 10:00:00 AM UTC');
  });

  it('reads a typed time in the zone of the computer, and refuses a minute that does not exist', () => {
    vi.stubEnv('TZ', 'America/Chicago');
    expect(instantOfLocal('2026-12-21T04:00')).toBe('2026-12-21T10:00:00.000Z');
    expect(instantOfLocal('2026-11-01T01:30')).toBe('2026-11-01T06:30:00.000Z');
    expect(instantOfLocal('2026-03-08T02:30')).toBeUndefined();
    expect(instantOfLocal('2026-02-30T10:00')).toBeUndefined();
    expect(instantOfLocal('')).toBeUndefined();
  });
});
