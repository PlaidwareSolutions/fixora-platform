import { describe, expect, test } from 'vitest';

import {
  MINIMUM_GROUP_SIZE,
  WITHHELD_REASONS,
  displayedValue,
  isMinimumGroupSize,
} from './suppression.js';

/**
 * FIX-INT-002 plan D-6 (OD-W9-15; founder round 27: no count, rate or density is shown at any level
 * until the owner names the minimum). The rule at its boundary, with a composed N.
 */
describe('FIX-INT-002 D-6: small-group suppression', () => {
  test('OD-W9-15: no minimum is named on main, so every value is withheld, a large count included', () => {
    expect(MINIMUM_GROUP_SIZE).toBeNull();
    for (const counts of [
      { numerator: 0, denominator: null },
      { numerator: 1_000_000, denominator: null },
      { numerator: 900, denominator: 1000 },
    ]) {
      expect(displayedValue(counts, MINIMUM_GROUP_SIZE)).toEqual({
        status: 'WITHHELD',
        reason: 'MINIMUM_GROUP_SIZE_UNDECIDED',
      });
    }
  });

  test('a count at the named minimum is shown; one below it is withheld (the boundary)', () => {
    const n = 5;
    expect(displayedValue({ numerator: n, denominator: null }, n)).toEqual({
      status: 'SHOWN',
      numerator: n,
      denominator: null,
    });
    expect(displayedValue({ numerator: n - 1, denominator: null }, n)).toEqual({
      status: 'WITHHELD',
      reason: 'BELOW_MINIMUM_GROUP_SIZE',
    });
    expect(displayedValue({ numerator: 0, denominator: null }, n).status).toBe('WITHHELD');
  });

  test('a rate is shown only when its numerator and its denominator both reach the minimum', () => {
    const n = 5;
    expect(displayedValue({ numerator: n, denominator: n }, n).status).toBe('SHOWN');
    expect(displayedValue({ numerator: n - 1, denominator: 100 }, n)).toEqual({
      status: 'WITHHELD',
      reason: 'BELOW_MINIMUM_GROUP_SIZE',
    });
    expect(displayedValue({ numerator: n, denominator: n - 1 }, n)).toEqual({
      status: 'WITHHELD',
      reason: 'BELOW_MINIMUM_GROUP_SIZE',
    });
  });

  test('a withheld value carries no count at all', () => {
    const value = displayedValue({ numerator: 3, denominator: 40 }, 5);
    expect(Object.keys(value).sort()).toEqual(['reason', 'status']);
    expect(JSON.stringify(value)).not.toMatch(/3|40/);
  });

  test('the minimum and the counts are checked', () => {
    expect(isMinimumGroupSize(null)).toBe(true);
    expect(isMinimumGroupSize(1)).toBe(true);
    for (const bad of [0, -1, 2.5, '5', undefined, Number.NaN]) {
      expect(isMinimumGroupSize(bad), String(bad)).toBe(false);
      expect(() => displayedValue({ numerator: 1, denominator: null }, bad as number)).toThrow(
        TypeError,
      );
    }
    expect(() => displayedValue({ numerator: -1, denominator: null }, 5)).toThrow(TypeError);
    expect(WITHHELD_REASONS).toEqual([
      'MINIMUM_GROUP_SIZE_UNDECIDED',
      'BELOW_MINIMUM_GROUP_SIZE',
      'PROJECTION_NOT_CURRENT',
    ]);
  });
});
