import { describe, expect, test } from 'vitest';

import {
  AFTER_OUTSIDE,
  DECISION_POOL_SETTINGS,
  LOCK_WAIT_MS,
  REQUEST_POOL_SETTINGS,
  assertLockWait,
  assertPoolSettings,
} from './pools.js';

describe('pool settings (FIX-HOME-006 D7; ADR-0011 P1 to P3)', () => {
  test('the request pool is the driver default made explicit, with no acquire bound', () => {
    expect(REQUEST_POOL_SETTINGS).toEqual({ max: 10 });
    expect(Object.isFrozen(REQUEST_POOL_SETTINGS)).toBe(true);
  });

  test('the decision pool is bounded, and its acquire bound is below the 10 s request deadline', () => {
    expect(DECISION_POOL_SETTINGS).toEqual({ max: 5, acquireTimeoutMs: 2000 });
    expect(Object.isFrozen(DECISION_POOL_SETTINGS)).toBe(true);
    expect(DECISION_POOL_SETTINGS.acquireTimeoutMs).toBeLessThan(10_000);
    expect(DECISION_POOL_SETTINGS.max).toBeLessThan(REQUEST_POOL_SETTINGS.max);
  });

  test('settings are checked and copied', () => {
    expect(assertPoolSettings({ max: 1, acquireTimeoutMs: 50 })).toEqual({
      max: 1,
      acquireTimeoutMs: 50,
    });
    expect(assertPoolSettings({ max: 3 })).toEqual({ max: 3 });
    for (const bad of [
      null,
      'pool',
      { max: 0 },
      { max: 1.5 },
      { max: 101 },
      { max: 2, acquireTimeoutMs: 0 },
      { max: 2, acquireTimeoutMs: '5' },
    ]) {
      expect(() => assertPoolSettings(bad)).toThrow(TypeError);
    }
  });
});

describe('the wait for a lock (G-COM-005-62)', () => {
  test('3 seconds in the API and on every decision pool, 30 for the jobs and after something outside', () => {
    expect(LOCK_WAIT_MS).toEqual({ API: 3000, JOB: 30_000, DECISION: 3000, OUTSIDE: 30_000 });
    expect(AFTER_OUTSIDE).toEqual({ lockWaitMs: 30_000 });
    expect(Object.isFrozen(LOCK_WAIT_MS) && Object.isFrozen(AFTER_OUTSIDE)).toBe(true);
  });

  test('a limit is a whole number of milliseconds up to 30 seconds, or none in words', () => {
    for (const good of [1, 3000, 30_000, 'none'] as const) {
      expect(assertLockWait(good, 'x')).toBe(good);
    }
    // 0 would switch the limit off in PostgreSQL
    for (const bad of [0, -1, 1.5, 30_001, Number.NaN, '3000', '1; SELECT 1', undefined, null]) {
      expect(() => assertLockWait(bad, 'x')).toThrow(TypeError);
    }
  });
});
