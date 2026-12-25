import { describe, expect, it } from 'vitest';

import {
  type Window,
  availabilityOffered,
  pastOf,
  planWindows,
  readWindowChanges,
  switchWindow,
  utcMinute,
  windowOf,
} from './availability';

/** The staff fallback for a technician's times (FIX-OPSW-007 AC-1): the rules the screen itself holds. */
const day = (n: number, seconds = '00'): Window => ({
  starts_at: `2026-12-${String(n)}T15:00:${seconds}.000Z`,
  ends_at: `2026-12-${String(n)}T23:00:00.000Z`,
});
const none = readWindowChanges('');

describe('a typed time', () => {
  it('is read as UTC, and only when it is a real minute', () => {
    expect(utcMinute('2026-12-28T15:00')).toBe('2026-12-28T15:00:00.000Z');
    for (const bad of ['', '2026-12-28', '2026-02-30T10:00', '2026-12-28T25:00', 'x']) {
      expect(utcMinute(bad), bad).toBeUndefined();
    }
  });

  it('must end after it starts', () => {
    expect(windowOf('2026-12-28T15:00', '2026-12-28T23:00')).toEqual(day(28));
    expect(windowOf('2026-12-28T15:00', '2026-12-28T15:00')).toBeUndefined();
    expect(windowOf('2026-12-28T15:00', '2026-12-27T23:00')).toBeUndefined();
    expect(windowOf('2026-12-28T15:00', '')).toBeUndefined();
  });
});

describe('a time that is past', () => {
  it('is over from its last minute on, and has started before it is over', () => {
    const at = (iso: string) => pastOf(day(28), Date.parse(iso));
    expect(at('2026-12-28T15:00:00Z')).toBeUndefined();
    expect(at('2026-12-28T15:00:01Z')).toBe('started');
    expect(at('2026-12-28T22:59:59Z')).toBe('started');
    expect(at('2026-12-28T23:00:00Z')).toBe('over');
  });
});

describe('the changes over the list the server holds', () => {
  it('the complete list is planned, by start; a kept time goes back exactly as it came', () => {
    const odd = day(29, '30');
    const text = switchWindow(none, [odd], day(28), true);
    const plan = planWindows([odd], readWindowChanges(text));
    expect(plan).toEqual({ next: [day(28), odd], added: [day(28)], removed: [] });
    expect(plan.next[1]).toBe(odd);
  });

  it('a time is taken away, and put back', () => {
    const held = [day(28), day(29)];
    const text = switchWindow(none, held, day(28), false);
    expect(planWindows(held, readWindowChanges(text))).toEqual({
      next: [day(29)],
      added: [],
      removed: [day(28)],
    });
    expect(switchWindow(readWindowChanges(text), held, day(28), true)).toBe('');
  });

  it('what the technician changed meanwhile is kept, and a change the list already shows is dropped', () => {
    const text = switchWindow(
      readWindowChanges(switchWindow(none, [day(28)], day(28), false)),
      [day(28)],
      day(30),
      true,
    );
    // meanwhile the technician took the 28th away and added the 29th and the 30th
    expect(planWindows([day(29), day(30)], readWindowChanges(text))).toEqual({
      next: [day(29), day(30)],
      added: [],
      removed: [],
    });
  });

  it('the same time written in two ways is one time', () => {
    const offset = { starts_at: '2026-12-28T16:00:00+01:00', ends_at: '2026-12-29T00:00:00+01:00' };
    expect(planWindows([offset], readWindowChanges(switchWindow(none, [], day(28), true)))).toEqual(
      {
        next: [offset],
        added: [],
        removed: [],
      },
    );
  });

  it('a kept text that is damaged changes nothing', () => {
    for (const text of ['+x/y', '+2026-12-28T15:00:00.000Z', '2026/2027', '+a/b/c', '-']) {
      expect(readWindowChanges(text), text).toEqual({ add: [], remove: [] });
    }
  });
});

it('is offered in every status but the two final ones', () => {
  expect(availabilityOffered('IDENTITY_PENDING')).toBe(true);
  expect(availabilityOffered('SUSPENDED')).toBe(true);
  expect(availabilityOffered('REJECTED')).toBe(false);
  expect(availabilityOffered('INACTIVE')).toBe(false);
});
