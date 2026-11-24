import { describe, expect, test } from 'vitest';

import { moneyFromMinorText, parseDecimal, toDecimalString } from './decimal.js';
import { MAX_AMOUNT_MINOR, MIN_AMOUNT_MINOR, money } from './money.js';
import { codeOf, randomBigInt, seededRandom } from './support.test-support.js';

describe('the exact parser of an entered price (ADR-0018 M-17)', () => {
  test('accepts 125, 125.5 and 125.50 as the same exact amount', () => {
    for (const text of ['125', '125.5', '125.50', '0125.50']) {
      expect(parseDecimal(text, 'USD'), text).toEqual(
        money(12_500n + (text === '125' ? 0n : 50n), 'USD'),
      );
    }
    expect(parseDecimal('0', 'USD')).toEqual(money(0n, 'USD'));
    expect(parseDecimal('0.01', 'USD')).toEqual(money(1n, 'USD'));
    expect(parseDecimal('90071992547409.91', 'USD')).toEqual(money(MAX_AMOUNT_MINOR, 'USD'));
  });

  test('more precision than the currency has is MONEY_TOO_PRECISE, never rounded', () => {
    for (const text of ['125.505', '10.505', '0.001', '1.000']) {
      expect(
        codeOf(() => parseDecimal(text, 'USD')),
        text,
      ).toBe('MONEY_TOO_PRECISE');
    }
  });

  test('a sign, an exponent, grouping, whitespace, a bare point and non-ASCII digits are MONEY_INVALID_TEXT', () => {
    for (const text of [
      '-1',
      '+1',
      '1e3',
      '1E3',
      '1,250.00',
      '1 250',
      ' 125',
      '125 ',
      '.',
      '.5',
      '125.',
      '',
      '١٢٥',
      '１２５',
      '12.5.0',
      'NaN',
      'Infinity',
      '0x10',
    ]) {
      expect(
        codeOf(() => parseDecimal(text, 'USD')),
        JSON.stringify(text),
      ).toBe('MONEY_INVALID_TEXT');
    }
    expect(codeOf(() => parseDecimal(12 as never, 'USD'))).toBe('MONEY_INVALID_TEXT');
  });

  test('a value beyond M-6 is MONEY_OUT_OF_RANGE, however many digits it has', () => {
    expect(codeOf(() => parseDecimal('90071992547409.92', 'USD'))).toBe('MONEY_OUT_OF_RANGE');
    expect(codeOf(() => parseDecimal('9'.repeat(5000), 'USD'))).toBe('MONEY_OUT_OF_RANGE');
  });

  test('an unsupported currency is refused before the text is read', () => {
    expect(codeOf(() => parseDecimal('1', 'EUR'))).toBe('MONEY_CURRENCY_UNSUPPORTED');
  });
});

describe('the locale-neutral decimal text (M-16)', () => {
  test('always the exponent of fraction digits', () => {
    expect(toDecimalString(money(12_550n, 'USD'))).toBe('125.50');
    expect(toDecimalString(money(12_500n, 'USD'))).toBe('125.00');
    expect(toDecimalString(money(5n, 'USD'))).toBe('0.05');
    expect(toDecimalString(money(0n, 'USD'))).toBe('0.00');
    expect(toDecimalString(money(-5n, 'USD'))).toBe('-0.05');
    expect(toDecimalString(money(MIN_AMOUNT_MINOR, 'USD'))).toBe('-90071992547409.91');
  });

  test('parse and format are inverse for every non-negative amount tried', () => {
    const next = seededRandom(17);
    for (let i = 0; i < 2000; i += 1) {
      const amount = money(randomBigInt(next, MAX_AMOUNT_MINOR), 'USD');
      expect(parseDecimal(toDecimalString(amount), 'USD')).toEqual(amount);
    }
  });
});

describe('the database read of a bigint as text (M-8)', () => {
  test('signed integer text within M-6', () => {
    expect(moneyFromMinorText('12550', 'USD')).toEqual(money(12_550n, 'USD'));
    expect(moneyFromMinorText('-7', 'USD')).toEqual(money(-7n, 'USD'));
    expect(moneyFromMinorText('9007199254740991', 'USD')).toEqual(money(MAX_AMOUNT_MINOR, 'USD'));
    expect(moneyFromMinorText('-9007199254740991', 'USD')).toEqual(money(MIN_AMOUNT_MINOR, 'USD'));
  });

  test('anything else is refused', () => {
    for (const text of ['1.5', '', '-', '1e3', ' 1', '+1']) {
      expect(
        codeOf(() => moneyFromMinorText(text, 'USD')),
        text,
      ).toBe('MONEY_NOT_INTEGER');
    }
    expect(codeOf(() => moneyFromMinorText('9007199254740992', 'USD'))).toBe('MONEY_OUT_OF_RANGE');
    expect(codeOf(() => moneyFromMinorText('1', 'XXX'))).toBe('MONEY_CURRENCY_UNSUPPORTED');
  });
});
