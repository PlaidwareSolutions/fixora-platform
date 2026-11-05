import { describe, expect, test } from 'vitest';

import { findFigure, holdsNoFigures } from './figures-guard.js';

describe('the OD-W2-06 no-figures guard', () => {
  test('accepts strings, booleans, null and nesting of those', () => {
    expect(
      holdsNoFigures({ summary: 'inspect the part', steps: ['look', { done: false }], n: null }),
    ).toBe(true);
  });
  test('refuses a number leaf anywhere', () => {
    expect(findFigure({ steps: [1] })).toBe('number');
    expect(findFigure({ a: { b: 12 } })).toBe('number');
  });
  test('refuses keys that name a money term, in any case style', () => {
    for (const key of ['price', 'totalCost', 'estimate_amount', 'low-high', 'USD']) {
      expect(findFigure({ [key]: 'x' }), key).toBe('money-key');
    }
  });
  test('refuses a currency amount in text', () => {
    expect(findFigure({ note: 'about $500' })).toBe('currency-text');
    expect(findFigure({ note: '500 dollars' })).toBe('currency-text');
    expect(findFigure({ note: 'USD 40' })).toBe('currency-text');
  });
  test('refuses digits and number words in any string leaf (F9, L1)', () => {
    expect(findFigure({ note: 'replace after 2 years' })).toBe('digit-text');
    expect(findFigure({ note: 'about five hundred' })).toBe('number-word');
    expect(findFigure({ note: 'a Dozen parts' })).toBe('number-word');
    expect(findFigure({ note: 'tenant' })).toBeUndefined();
    expect(holdsNoFigures({ note: 'inspect the part, then decide' })).toBe(true);
  });
  test('refuses a non-object and an oversize tree', () => {
    expect(findFigure('x')).toBe('not-object');
    expect(findFigure([])).toBe('not-object');
    expect(findFigure({ a: Array.from({ length: 3000 }, () => 'x') })).toBe('too-large');
  });
});
