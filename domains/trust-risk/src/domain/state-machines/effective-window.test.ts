import { describe, expect, test } from 'vitest';

import { EFFECTIVE_WINDOW_FAULTS, activationWindow, predecessorClose } from './effective-window.js';
import { AT, US_SCOPE, appError, day, versionIn } from './lifecycle-fixtures.test-support.js';

const NONE = { effectiveFrom: null, effectiveTo: null };
const MS = 1;

function windowRefusal(run: () => unknown) {
  const error = appError(run);
  expect(error.code).toBe('POLICY_EFFECTIVE_WINDOW_INVALID');
  expect(error.status).toBe(422);
  return error.details;
}

describe('AC-05 (PE-16): the activation window', () => {
  test('the fault set is closed', () => {
    expect(EFFECTIVE_WINDOW_FAULTS).toEqual(['back-dated', 'end-not-after-start']);
  });

  test('a start one millisecond before the activation time is back-dated; at the activation time it is accepted', () => {
    const before = new Date(AT.getTime() - MS);
    expect(
      windowRefusal(() => activationWindow({ stored: NONE, at: AT, effectiveFrom: before })),
    ).toEqual({
      reason: 'back-dated',
    });
    expect(activationWindow({ stored: NONE, at: AT, effectiveFrom: AT })).toEqual({
      effectiveFrom: AT,
      effectiveTo: null,
    });
  });

  test('an end equal to or before the start is end-not-after-start; one millisecond after is accepted', () => {
    for (const effectiveTo of [day(3), day(2)]) {
      expect(
        windowRefusal(() =>
          activationWindow({ stored: NONE, at: AT, effectiveFrom: day(3), effectiveTo }),
        ),
      ).toEqual({ reason: 'end-not-after-start' });
    }
    const end = new Date(day(3).getTime() + MS);
    expect(
      activationWindow({ stored: NONE, at: AT, effectiveFrom: day(3), effectiveTo: end }),
    ).toEqual({
      effectiveFrom: day(3),
      effectiveTo: end,
    });
  });

  test('back-dated is reported before end-not-after-start', () => {
    expect(
      windowRefusal(() =>
        activationWindow({ stored: NONE, at: AT, effectiveFrom: day(-2), effectiveTo: day(-3) }),
      ),
    ).toEqual({ reason: 'back-dated' });
  });

  test('defaults: no stored window starts at the activation time and stays open', () => {
    const window = activationWindow({ stored: NONE, at: AT });
    expect(window).toEqual({ effectiveFrom: AT, effectiveTo: null });
    expect(Object.isFrozen(window)).toBe(true);
  });

  test('defaults: the stored draft window is used; a requested value replaces it; null opens the end', () => {
    const stored = { effectiveFrom: day(5), effectiveTo: day(9) };
    expect(activationWindow({ stored, at: AT })).toEqual(stored);
    expect(activationWindow({ stored, at: AT, effectiveFrom: day(6) })).toEqual({
      effectiveFrom: day(6),
      effectiveTo: day(9),
    });
    expect(activationWindow({ stored, at: AT, effectiveTo: null })).toEqual({
      effectiveFrom: day(5),
      effectiveTo: null,
    });
    // a stored start that has passed by the activation time is back-dated
    expect(windowRefusal(() => activationWindow({ stored, at: day(6) }))).toEqual({
      reason: 'back-dated',
    });
  });

  test('instants are never echoed and an invalid Date is a TypeError', () => {
    const error = appError(() =>
      activationWindow({ stored: NONE, at: AT, effectiveFrom: day(-1) }),
    );
    expect(JSON.stringify(error)).not.toContain(day(-1).toISOString());
    expect(() => activationWindow({ stored: NONE, at: new Date(Number.NaN) })).toThrow(TypeError);
    expect(() =>
      activationWindow({ stored: NONE, at: AT, effectiveFrom: new Date('not a date') }),
    ).toThrow(TypeError);
  });
});

describe('AC-06 (PE-16): the predecessor close', () => {
  const target = versionIn('APPROVED', { versionNumber: 4 });
  const open = (from: Date, versionNumber = 2) =>
    versionIn('ACTIVE', { versionNumber, effectiveFrom: from, effectiveTo: null });
  const bounded = (from: Date, to: Date, versionNumber = 3) =>
    versionIn('ACTIVE', { versionNumber, effectiveFrom: from, effectiveTo: to });

  function conflict(run: () => unknown) {
    const error = appError(run);
    expect(error.code).toBe('POLICY_SCOPE_CONFLICT');
    expect(error.status).toBe(409);
    return error.details;
  }

  test('an open-ended predecessor at the same exact scope starting earlier is closed at the new start', () => {
    const predecessor = open(day(-30));
    const close = predecessorClose(target, { effectiveFrom: day(2), effectiveTo: null }, [
      predecessor,
    ]);
    expect(close).toEqual({ predecessor, effectiveTo: day(2) });
    expect(Object.isFrozen(close)).toBe(true);
  });

  test('a predecessor starting at the same instant is closed to an empty window', () => {
    const predecessor = open(day(2));
    expect(
      predecessorClose(target, { effectiveFrom: day(2), effectiveTo: null }, [predecessor]),
    ).toEqual({
      predecessor,
      effectiveTo: day(2),
    });
  });

  test('an open-ended predecessor starting later that overlaps is predecessor-starts-later', () => {
    const later = open(day(5));
    expect(
      conflict(() =>
        predecessorClose(target, { effectiveFrom: day(2), effectiveTo: null }, [later]),
      ),
    ).toEqual({ rule: 'predecessor-starts-later', versions: ['v2', 'v4'] });
    expect(
      conflict(() =>
        predecessorClose(target, { effectiveFrom: day(2), effectiveTo: day(6) }, [later]),
      ),
    ).toEqual({ rule: 'predecessor-starts-later', versions: ['v2', 'v4'] });
  });

  test('a bounded window that ends before a later open-ended version starts does not conflict', () => {
    expect(
      predecessorClose(target, { effectiveFrom: day(2), effectiveTo: day(5) }, [open(day(5))]),
    ).toBeUndefined();
  });

  test('a bounded version overlapping the new window is exclusive-scope; adjacent windows are accepted', () => {
    expect(
      conflict(() =>
        predecessorClose(target, { effectiveFrom: day(2), effectiveTo: null }, [
          bounded(day(-5), day(3)),
        ]),
      ),
    ).toEqual({ rule: 'exclusive-scope', versions: ['v3', 'v4'] });
    expect(
      predecessorClose(target, { effectiveFrom: day(3), effectiveTo: null }, [
        bounded(day(-5), day(3)),
      ]),
    ).toBeUndefined();
    expect(
      predecessorClose(target, { effectiveFrom: day(1), effectiveTo: day(3) }, [
        bounded(day(3), day(8)),
      ]),
    ).toBeUndefined();
  });

  test('two open-ended versions to close are exclusive-scope (they already overlap)', () => {
    expect(
      conflict(() =>
        predecessorClose(target, { effectiveFrom: day(2), effectiveTo: null }, [
          open(day(-9), 1),
          open(day(-3), 2),
        ]),
      ),
    ).toEqual({ rule: 'exclusive-scope', versions: ['v2', 'v4'] });
  });

  test('versions at another scope and the target itself are not predecessors', () => {
    const elsewhere = versionIn('ACTIVE', {
      versionNumber: 2,
      scope: US_SCOPE,
      effectiveFrom: day(-30),
      effectiveTo: null,
    });
    const self = { ...target, state: 'ACTIVE' as const, effectiveFrom: day(-30) };
    expect(
      predecessorClose(target, { effectiveFrom: day(2), effectiveTo: null }, [elsewhere, self]),
    ).toBeUndefined();
  });
});
