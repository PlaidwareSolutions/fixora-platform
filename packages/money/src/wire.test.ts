import { describe, expect, test } from 'vitest';

import { MAX_AMOUNT_MINOR, MIN_AMOUNT_MINOR, money } from './money.js';
import { codeOf } from './support.test-support.js';
import { fromWire, toWire } from './wire.js';

describe('the wire shape {amount_minor, currency} (ADR-0018 M-7, M-8)', () => {
  test('toWire writes a JSON integer and the code; JSON survives the round trip', () => {
    const wire = toWire(money(12_550n, 'USD'));
    expect(wire).toEqual({ amount_minor: 12_550, currency: 'USD' });
    expect(JSON.stringify(wire)).toBe('{"amount_minor":12550,"currency":"USD"}');
    expect(fromWire(JSON.parse(JSON.stringify(wire)))).toEqual(money(12_550n, 'USD'));
  });

  test('fromWire(toWire(m)) equals m at the bounds and at zero', () => {
    for (const minor of [MAX_AMOUNT_MINOR, MIN_AMOUNT_MINOR, 0n, 1n, -1n]) {
      const value = money(minor, 'USD');
      expect(fromWire(toWire(value))).toEqual(value);
      expect(fromWire(JSON.parse(JSON.stringify(toWire(value))))).toEqual(value);
    }
    expect(fromWire({ amount_minor: -0, currency: 'USD' }).amountMinor).toBe(0n);
  });

  test('a non-integer, an unsafe integer, a string amount, a missing or extra key or a non-object is MONEY_INVALID_WIRE', () => {
    for (const value of [
      { amount_minor: 1.5, currency: 'USD' },
      { amount_minor: Number.MAX_SAFE_INTEGER + 1, currency: 'USD' },
      { amount_minor: '12550', currency: 'USD' },
      { amount_minor: 1 },
      { currency: 'USD' },
      { amount_minor: 1, currency: 'USD', display: '$0.01' },
      { amount_minor: 1, currency: 'usd' },
      { amount_minor: 1, currency: 'US' },
      { amount_minor: Number.NaN, currency: 'USD' },
      [1, 'USD'],
      null,
      12_550,
      'USD',
      new Date(0),
    ]) {
      expect(
        codeOf(() => fromWire(value)),
        JSON.stringify(value),
      ).toBe('MONEY_INVALID_WIRE');
    }
  });

  test('a well-formed code outside the table is MONEY_CURRENCY_UNSUPPORTED (the pattern is not an enum)', () => {
    expect(codeOf(() => fromWire({ amount_minor: 1, currency: 'EUR' }))).toBe(
      'MONEY_CURRENCY_UNSUPPORTED',
    );
  });
});
