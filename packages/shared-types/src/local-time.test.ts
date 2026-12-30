import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  SKIPPED_TIME,
  clockText,
  dayText,
  instantOfLocal,
  localInputOf,
  localTimeProblem,
  ownZone,
  twiceText,
  utcText,
  whenText,
} from './local-time.js';

const CHICAGO = { zone: 'America/Chicago' };

describe('times in the zone of the device', () => {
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

  it('is the time of the device when no zone is named', () => {
    vi.stubEnv('TZ', 'America/Denver');
    expect(whenText('2026-12-21T10:00:00.000Z')).toBe('Dec 21, 2026, 3:00 AM MST');
    vi.stubEnv('TZ', 'America/Chicago');
    expect(whenText('2026-12-21T10:00:00.000Z')).toBe('Dec 21, 2026, 4:00 AM CST');
    expect(utcText('2026-12-21T10:00:00.000Z')).toBe('Dec 21, 2026, 10:00:00 AM UTC');
  });

  it('reads a typed time in the zone of the computer, and refuses a minute that does not exist', () => {
    vi.stubEnv('TZ', 'America/Chicago');
    expect(instantOfLocal('2026-12-21T04:00')).toBe('2026-12-21T10:00:00.000Z');
    expect(instantOfLocal('2026-11-01T01:30')).toBe('2026-11-01T06:30:00.000Z');
    expect(instantOfLocal('2026-03-08T02:30')).toBeUndefined();
    expect(instantOfLocal('2026-02-30T10:00')).toBeUndefined();
    expect(instantOfLocal('')).toBeUndefined();
    expect(instantOfLocal('2026-12-21T04:00:30')).toBe('2026-12-21T10:00:30.000Z');
    expect(instantOfLocal('2026-12-21T24:00')).toBeUndefined();
    expect(instantOfLocal('0208-01-02T15:00')).toBeDefined();
  });

  it('says why a typed time cannot be used: the hour that is jumped over has its own text', () => {
    vi.stubEnv('TZ', 'America/Chicago');
    expect(localTimeProblem('2026-03-08T02:30', 'Other.')).toBe(SKIPPED_TIME);
    for (const other of ['', '2026-03-08', '2026-02-30T02:30', '2026-12-21T04:00']) {
      expect(localTimeProblem(other, 'Other.'), other).toBe('Other.');
    }
    // where no clock changes, the same time is an ordinary one
    vi.stubEnv('TZ', 'America/Phoenix');
    expect(instantOfLocal('2026-03-08T02:30')).toBe('2026-03-08T09:30:00.000Z');
  });

  it('says which one is taken of a time that comes twice, and nothing for any other', () => {
    vi.stubEnv('TZ', 'America/Chicago');
    const text =
      'This time comes twice, because the clocks go back. The first one is taken: Nov 1, 2026, 1:30 AM CDT.';
    expect(twiceText('2026-11-01T01:30')).toBe(text);
    for (const once of ['2026-11-01T00:59', '2026-11-01T02:00', '2026-03-08T02:30', '', 'x']) {
      expect(twiceText(once), once).toBeUndefined();
    }
  });

  it('is UTC, and says so, where the browser cannot tell its zone', () => {
    vi.stubEnv('TZ', 'America/Chicago');
    const real = new Intl.DateTimeFormat().resolvedOptions();
    for (const unknown of [undefined, '', 'Etc/Unknown', 'Not/AZone']) {
      const spy = vi
        .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
        .mockReturnValue({ ...real, timeZone: unknown as never });
      expect(ownZone(), String(unknown)).toBe('UTC');
      expect(whenText('2026-12-21T10:00:00Z')).toBe('Dec 21, 2026, 10:00 AM UTC');
      expect(clockText('2026-12-21T10:00:00Z')).toBe('10:00 AM UTC');
      expect(dayText('2026-12-21T02:00:00Z')).toBe('Dec 21, 2026');
      // what is typed is read in the zone that is named
      expect(instantOfLocal('2026-12-21T10:00')).toBe('2026-12-21T10:00:00.000Z');
      expect(instantOfLocal('2026-12-21T10:00:30')).toBe('2026-12-21T10:00:30.000Z');
      expect(instantOfLocal('2026-03-08T02:30')).toBe('2026-03-08T02:30:00.000Z');
      expect(localInputOf('2026-12-21T10:00:00Z')).toBe('2026-12-21T10:00');
      expect(twiceText('2026-11-01T01:30')).toBeUndefined();
      spy.mockRestore();
    }
    expect(ownZone()).toBe('America/Chicago');
  });

  it('writes an instant as the text of its minute, the same text for both of two equal hours', () => {
    vi.stubEnv('TZ', 'America/Chicago');
    expect(localInputOf('2026-12-21T10:00:00Z')).toBe('2026-12-21T04:00');
    expect(localInputOf('2026-12-21T04:30:59.250Z')).toBe('2026-12-20T22:30');
    expect(localInputOf('2026-11-01T06:30:00Z')).toBe('2026-11-01T01:30');
    expect(localInputOf('2026-11-01T07:30:00Z')).toBe('2026-11-01T01:30');
    expect(localInputOf('nope')).toBe('');
  });
});
