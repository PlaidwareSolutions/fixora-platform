import { describe, expect, test } from 'vitest';

import { DECISION_POOL_SETTINGS, REQUEST_POOL_SETTINGS, assertPoolSettings } from './pools.js';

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
