import { describe, expect, test } from 'vitest';

import { CURRENCIES, currencyCode, currencyExponent, isSupportedCurrency } from './currency.js';
import { MONEY_ERROR_CODES, MoneyError } from './errors.js';
import * as entry from './index.js';
import {
  MAX_AMOUNT_MINOR,
  MIN_AMOUNT_MINOR,
  add,
  compare,
  equals,
  isMoney,
  isNegative,
  isPositive,
  isZero,
  money,
  negate,
  subtract,
  sum,
  zero,
} from './money.js';
import { codeOf } from './support.test-support.js';

describe('the currency table (ADR-0018 M-2, M-3)', () => {
  test('the pilot table has exactly one row: USD with exponent 2', () => {
    expect(CURRENCIES).toEqual([{ code: 'USD', exponent: 2 }]);
    expect(Object.isFrozen(CURRENCIES)).toBe(true);
    expect(Object.isFrozen(CURRENCIES[0])).toBe(true);
    expect(currencyExponent('USD')).toBe(2);
  });

  test('a code not in the table is MONEY_CURRENCY_UNSUPPORTED, well-formed or not', () => {
    for (const code of ['EUR', 'usd', 'US', 'USDX', '', ' USD']) {
      expect(isSupportedCurrency(code), code).toBe(false);
      expect(codeOf(() => currencyCode(code))).toBe('MONEY_CURRENCY_UNSUPPORTED');
      expect(codeOf(() => currencyExponent(code))).toBe('MONEY_CURRENCY_UNSUPPORTED');
      expect(codeOf(() => money(1n, code))).toBe('MONEY_CURRENCY_UNSUPPORTED');
    }
    expect(isSupportedCurrency(undefined)).toBe(false);
  });
});

describe('construction (M-1, M-6)', () => {
  test('a bigint builds a frozen value; a number is refused, even a safe integer (review m2)', () => {
    const a = money(12550n, 'USD');
    expect(a).toEqual({ amountMinor: 12550n, currency: 'USD' });
    expect(Object.isFrozen(a)).toBe(true);
    expect(codeOf(() => money(12550 as never, 'USD'))).toBe('MONEY_NOT_INTEGER');
    expect(isMoney(a)).toBe(true);
    expect(isMoney({ amountMinor: 12550n, currency: 'USD' })).toBe(false);
    expect(isMoney(null)).toBe(false);
  });

  test('the brand is a registered symbol, so a value from another copy of the package is recognised (review m3)', () => {
    const fromAnotherCopy = Object.defineProperty(
      { amountMinor: 1n, currency: 'USD' },
      Symbol.for('fixora.money'),
      {
        value: true,
      },
    );
    expect(isMoney(fromAnotherCopy)).toBe(true);
    expect(Object.getOwnPropertySymbols(money(1n, 'USD'))).toEqual([Symbol.for('fixora.money')]);
  });

  test('JSON.stringify writes the wire shape instead of throwing on the bigint (review m9)', () => {
    expect(JSON.stringify(money(12_550n, 'USD'))).toBe('{"amount_minor":12550,"currency":"USD"}');
    expect(JSON.stringify({ total: money(-5n, 'USD') })).toBe(
      '{"total":{"amount_minor":-5,"currency":"USD"}}',
    );
    // toJSON is not enumerable: structural equality and spreading see only the two fields
    expect(Object.keys(money(1n, 'USD'))).toEqual(['amountMinor', 'currency']);
  });

  test('the bounds are exactly ±(2^53 − 1) minor units', () => {
    expect(MAX_AMOUNT_MINOR).toBe(BigInt(Number.MAX_SAFE_INTEGER));
    expect(MIN_AMOUNT_MINOR).toBe(-MAX_AMOUNT_MINOR);
    expect(money(MAX_AMOUNT_MINOR, 'USD').amountMinor).toBe(MAX_AMOUNT_MINOR);
    expect(money(MIN_AMOUNT_MINOR, 'USD').amountMinor).toBe(MIN_AMOUNT_MINOR);
    expect(codeOf(() => money(MAX_AMOUNT_MINOR + 1n, 'USD'))).toBe('MONEY_OUT_OF_RANGE');
    expect(codeOf(() => money(MIN_AMOUNT_MINOR - 1n, 'USD'))).toBe('MONEY_OUT_OF_RANGE');
  });

  test('a number of any kind, NaN, an infinity or a string is MONEY_NOT_INTEGER', () => {
    for (const value of [0.5, 125.5, 125, Number.NaN, Number.POSITIVE_INFINITY, '125', null]) {
      expect(
        codeOf(() => money(value as never, 'USD')),
        String(value),
      ).toBe('MONEY_NOT_INTEGER');
    }
  });
});

describe('same-currency arithmetic (M-9, M-11: never rounds)', () => {
  const usd = (n: bigint) => money(n, 'USD');

  test('add, subtract, negate, sum and compare are exact', () => {
    expect(add(usd(10n), usd(5n))).toEqual(usd(15n));
    expect(subtract(usd(10n), usd(15n))).toEqual(usd(-5n));
    expect(negate(usd(7n))).toEqual(usd(-7n));
    expect(sum('USD', [usd(1n), usd(2n), usd(3n)])).toEqual(usd(6n));
    expect(sum('USD', [])).toEqual(zero('USD'));
    expect(compare(usd(1n), usd(2n))).toBe(-1);
    expect(compare(usd(2n), usd(2n))).toBe(0);
    expect(compare(usd(3n), usd(2n))).toBe(1);
    expect(equals(usd(2n), usd(2n))).toBe(true);
    expect([isZero(usd(0n)), isPositive(usd(1n)), isNegative(usd(-1n))]).toEqual([
      true,
      true,
      true,
    ]);
  });

  test('a result outside M-6 is refused, not wrapped', () => {
    expect(codeOf(() => add(usd(MAX_AMOUNT_MINOR), usd(1n)))).toBe('MONEY_OUT_OF_RANGE');
    expect(codeOf(() => subtract(usd(MIN_AMOUNT_MINOR), usd(1n)))).toBe('MONEY_OUT_OF_RANGE');
  });

  test('mixed currencies are MONEY_CURRENCY_MISMATCH for every operation', () => {
    // a second currency only exists in a test, built past the table to prove the guard
    const other = Object.freeze({ amountMinor: 1n, currency: 'EUR' }) as never;
    expect(codeOf(() => add(usd(1n), other))).toBe('MONEY_CURRENCY_MISMATCH');
    expect(codeOf(() => subtract(usd(1n), other))).toBe('MONEY_CURRENCY_MISMATCH');
    expect(codeOf(() => compare(usd(1n), other))).toBe('MONEY_CURRENCY_MISMATCH');
    expect(codeOf(() => sum('USD', [usd(1n), other]))).toBe('MONEY_CURRENCY_MISMATCH');
  });
});

describe('the error codes and the public entry (M-14)', () => {
  test('every code is MONEY_-prefixed and unique, and a message never holds a value', () => {
    expect(new Set(MONEY_ERROR_CODES).size).toBe(MONEY_ERROR_CODES.length);
    for (const code of MONEY_ERROR_CODES) {
      const error = new MoneyError(code);
      expect(code).toMatch(/^MONEY_[A-Z_]+$/);
      expect(error.message).not.toMatch(/[$€{}]/);
      expect(new MoneyError(code).message).toBe(error.message);
      expect(error.name).toBe('MoneyError');
    }
  });

  test('the entry exports exactly the documented surface', () => {
    expect(Object.keys(entry).sort()).toEqual(
      [
        'BASIS_POINTS_PER_WHOLE',
        'CURRENCIES',
        'CURRENCY_CODE_PATTERN',
        'MAX_AMOUNT_MINOR',
        'MIN_AMOUNT_MINOR',
        'MONEY_ERROR_CODES',
        'MoneyError',
        'ROUNDING_MODES',
        'add',
        'allocate',
        'applyRate',
        'basisPoints',
        'compare',
        'currencyCode',
        'currencyExponent',
        'divideRounded',
        'equals',
        'fromWire',
        'isMoney',
        'isMoneyError',
        'isNegative',
        'isPositive',
        'isRoundingMode',
        'isSupportedCurrency',
        'isZero',
        'money',
        'moneyFromMinorText',
        'negate',
        'parseDecimal',
        'splitFee',
        'subtract',
        'sum',
        'toDecimalString',
        'toWire',
        'zero',
      ].sort(),
    );
  });
});
