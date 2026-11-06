import { describe, expect, test } from 'vitest';

import {
  contentIsDiy,
  findFigure,
  holdsNoFigures,
  recommendationCodeViolation,
} from './figures-guard.js';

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

  test('FIX-DIAG-007 review B1, N5: the bypasses are refused (keys, other numerals, money and number words)', () => {
    // a key is text too
    expect(findFigure({ $500: true })).toBe('currency-text');
    expect(findFigure({ '500': true })).toBe('digit-text');
    expect(findFigure({ 'five hundred': true })).toBe('number-word');
    // full-width, Arabic-Indic and other numerals, and the full-width dollar sign
    expect(findFigure({ note: 'about $５００' })).toBe('currency-text');
    expect(findFigure({ note: '٥٠٠ dollars' })).toBe('currency-text');
    expect(findFigure({ note: '５００' })).toBe('digit-text');
    expect(findFigure({ note: 'half ½ the part' })).toBe('digit-text');
    expect(findFigure({ note: 'a few ＄' })).toBe('currency-text');
    // plurals of number words, and the clear money words in values
    expect(findFigure({ note: 'several hundreds of dollars' })).toBe('number-word');
    expect(findFigure({ note: 'a few thousands' })).toBe('number-word');
    expect(findFigure({ note: 'a couple of bucks' })).toBe('money-text');
    expect(findFigure({ note: 'the price is steep' })).toBe('money-text');
    expect(findFigure({ note: 'in dollars' })).toBe('money-text');
    // prose with no figure still passes
    expect(holdsNoFigures({ note: 'inspect the part, then decide' })).toBe(true);
    expect(holdsNoFigures({ note: 'tenant', other: 'bones and stones' })).toBe(true);
  });

  test('FIX-DIAG-007 review N2: trade language is not money; the ambiguous words are read in keys only', () => {
    for (const note of [
      'low water pressure',
      'high voltage hazard',
      'replace the range hood',
      'check the flow rate',
      'high priority',
      'gas range igniter',
      'unit near Grand Parkway',
      'low airflow',
      'total failure of the capacitor',
    ]) {
      expect(findFigure({ note }), note).toBeUndefined();
    }
    // in a key they still name a figure
    for (const key of ['low', 'high', 'min', 'max', 'rate', 'range', 'total', 'price']) {
      expect(findFigure({ [key]: 'x' }), key).toBe('money-key');
    }
    // a clear money word is refused in a value
    for (const note of ['the quote', 'a fee applies', 'cost to fix', 'usd']) {
      expect(findFigure({ note }), note).toBe('money-text');
    }
  });

  test('a recommendation code: figures and do-it-yourself outcomes are refused, trade language passes (N1, N2, N5)', () => {
    for (const code of [
      'PRICE_LOW',
      'FIVEHUNDRED_DOLLARS',
      'REPLACE_PART_450',
      'ABOUT_ONE_FAN',
      'TWO_HUNDREDS',
      'FIVEHUNDRED',
      'TWOTHOUSAND_PLUS',
    ]) {
      expect(recommendationCodeViolation(code), code).toBe('figure');
    }
    for (const code of [
      'DIY_RESOLVED',
      'DO_IT_YOURSELF',
      'DOITYOURSELF',
      'FIX_IT_YOURSELF',
      'DIY',
      'DIYRESOLVED',
      'DIYFIX',
      'D_I_Y',
      'SELF_REPAIR',
      'SELF_FIX',
    ]) {
      expect(recommendationCodeViolation(code), code).toBe('diy');
    }
    for (const code of [
      'CHECK_PART',
      'TEST_INSPECT_BLOWER',
      'SCHEDULE_TECHNICIAN',
      'LOW_WATER_PRESSURE',
      'HIGH_VOLTAGE_HAZARD',
      'REPLACE_RANGE_HOOD',
      'CHECK_FLOW_RATE',
      'HIGH_PRIORITY',
      'STONE_TENANT_ZONE',
    ]) {
      expect(recommendationCodeViolation(code), code).toBeUndefined();
    }
  });

  test('FIX-DIAG-007 review N1: scope prose that tells the homeowner to do the repair is read', () => {
    for (const content of [
      { advice: 'do it yourself' },
      { advice: 'Do-It-Yourself' },
      { advice: 'a DIY job' },
      { advice: 'try self repair first' },
      { advice: 'self-fix it' },
      { advice: 'D I Y' },
      { 'do it yourself': 'yes' },
      { steps: ['look', { note: 'you can fix it yourself' }] },
    ]) {
      expect(contentIsDiy(content), JSON.stringify(content)).toBe(true);
    }
    for (const content of [
      { advice: 'inspect the blower assembly' },
      { advice: 'a technician should check the unit' },
      { advice: 'the diyan part' },
    ]) {
      expect(contentIsDiy(content), JSON.stringify(content)).toBe(false);
    }
  });
});
