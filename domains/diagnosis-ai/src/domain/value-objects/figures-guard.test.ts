import { describe, expect, test } from 'vitest';

import { findFigure, holdsNoFigures, recommendationCodeViolation } from './figures-guard.js';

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

  test('FIX-DIAG-007 review B1: the bypasses are refused (keys, other digits, money and informal amounts)', () => {
    // a key is text too
    expect(findFigure({ $500: true })).toBe('currency-text');
    expect(findFigure({ '500': true })).toBe('digit-text');
    expect(findFigure({ 'five hundred': true })).toBe('number-word');
    // full-width and Arabic-Indic digits, and the full-width dollar sign
    expect(findFigure({ note: 'about $５００' })).toBe('currency-text');
    expect(findFigure({ note: '٥٠٠ dollars' })).toBe('currency-text');
    expect(findFigure({ note: '５００' })).toBe('digit-text');
    expect(findFigure({ note: 'a few ＄' })).toBe('currency-text');
    // plurals of number words, informal amounts and money words in values
    expect(findFigure({ note: 'several hundreds of dollars' })).toBe('number-word');
    expect(findFigure({ note: 'a few thousands' })).toBe('number-word');
    expect(findFigure({ note: 'a few grand' })).toBe('money-text');
    expect(findFigure({ note: 'a couple of bucks' })).toBe('money-text');
    expect(findFigure({ note: 'the price is steep' })).toBe('money-text');
    expect(findFigure({ note: 'in dollars' })).toBe('money-text');
    // prose with no figure still passes (a best-effort filter: it also refuses some innocent prose)
    expect(holdsNoFigures({ note: 'inspect the part, then decide' })).toBe(true);
    expect(holdsNoFigures({ note: 'tenant', other: 'bones and stones' })).toBe(true);
  });

  test('a recommendation code: figures and do-it-yourself outcomes are refused, an ordinary code passes', () => {
    for (const code of [
      'PRICE_LOW',
      'FIVEHUNDRED_DOLLARS',
      'REPLACE_PART_450',
      'ABOUT_ONE_FAN',
      'TWO_HUNDREDS',
    ]) {
      expect(recommendationCodeViolation(code), code).toBe('figure');
    }
    for (const code of [
      'DIY_RESOLVED',
      'DO_IT_YOURSELF',
      'DOITYOURSELF',
      'FIX_IT_YOURSELF',
      'DIY',
    ]) {
      expect(recommendationCodeViolation(code), code).toBe('diy');
    }
    for (const code of ['CHECK_PART', 'TEST_INSPECT_BLOWER', 'SCHEDULE_TECHNICIAN', 'DIYAN_PART']) {
      expect(recommendationCodeViolation(code), code).toBeUndefined();
    }
  });
});
