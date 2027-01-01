import { describe, expect, it } from 'vitest';

import {
  UNREADABLE_AMOUNT,
  amountText,
  amountToSend,
  formatAmount,
  isLessThan,
  isNoAmount,
  isWithin,
  readTypedAmount,
} from './money';

describe('the money the payment screens show and send (FIX-OPSW-008 D-7)', () => {
  it('formats the exact amount, also where a binary number would lose a cent', () => {
    expect(amountText({ amount_minor: 30000, currency: 'USD' })).toBe('$300.00');
    expect(amountText({ amount_minor: 5, currency: 'USD' })).toBe('$0.05');
    expect(amountText({ amount_minor: -1250, currency: 'USD' })).toBe('-$12.50');
    // 9007199254740991 / 100 as a double prints ...409.90 or ...410.00
    expect(amountText({ amount_minor: 9007199254740991, currency: 'USD' })).toBe(
      '$90,071,992,547,409.91',
    );
  });

  it.each([
    [undefined],
    [null],
    [{}],
    [{ amount_minor: 1.5, currency: 'USD' }],
    [{ amount_minor: '100', currency: 'USD' }],
    [{ amount_minor: 100, currency: 'XYZ' }],
  ])('says an amount it cannot read is unreadable, never a guess: %j', (value) => {
    expect(amountText(value)).toBe(UNREADABLE_AMOUNT);
    expect(isNoAmount(value)).toBe(false);
  });

  it('knows an amount of zero', () => {
    expect(isNoAmount({ amount_minor: 0, currency: 'USD' })).toBe(true);
    expect(isNoAmount({ amount_minor: 1, currency: 'USD' })).toBe(false);
  });

  it('says one amount is lower only when both can be read and share a currency', () => {
    const lower = { amount_minor: 100, currency: 'USD' };
    const higher = { amount_minor: 101, currency: 'USD' };
    expect(isLessThan(lower, higher)).toBe(true);
    expect(isLessThan(higher, higher)).toBe(false);
    expect(isLessThan({ amount_minor: 100, currency: 'EUR' }, higher)).toBe(false);
    expect(isLessThan(null, higher)).toBe(false);
  });

  it('compares with the limit the server sent; one it cannot read is left to the server', () => {
    const typed = (text: string) => {
      const amount = readTypedAmount(text, 'USD');
      if (amount === undefined) throw new Error(text);
      return amount;
    };
    const limit = { amount_minor: 5000, currency: 'USD' };
    expect(['49.99', '50.00', '50.01'].map((t) => isWithin(typed(t), limit))).toEqual([
      true,
      true,
      false,
    ]);
    expect(isWithin(typed('50.01'), undefined)).toBe(true);
  });

  it('reads a typed amount exactly and sends it in the smallest unit', () => {
    for (const [text, minor] of [
      ['50', 5000],
      ['50.5', 5050],
      [' 50.00 ', 5000],
      ['0.29', 29],
      ['1.15', 115],
    ] as const) {
      const amount = readTypedAmount(text, 'USD');
      expect(amount === undefined ? undefined : amountToSend(amount), text).toEqual({
        amount_minor: minor,
        currency: 'USD',
      });
    }
    const amount = readTypedAmount('1234.50', 'USD');
    expect(amount === undefined ? undefined : formatAmount(amount)).toBe('$1,234.50');
  });

  it.each(['', '0', '0.00', '-5', '10.505', '1,000', '$5', '5e2', 'five', '１０'])(
    'does not read %j as an amount',
    (text) => {
      expect(readTypedAmount(text, 'USD')).toBeUndefined();
    },
  );
});
