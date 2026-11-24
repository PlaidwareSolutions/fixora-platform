import { CURRENCY_CODE_PATTERN } from './currency.js';
import { MoneyError } from './errors.js';
import { type Money, money } from './money.js';

/**
 * The wire shape of ADR-0018 M-7: `{ "amount_minor": <integer>, "currency": "<code>" }`, both keys
 * required, nothing else. `amount_minor` is a JSON integer within ±9,007,199,254,740,991 (M-6), so
 * it is a safe JavaScript `number`; the API serializer, the event writer and the generated client
 * convert only through `toWire` and `fromWire` (M-8).
 */
/**
 * The JSON integer of M-7, named so that a wire amount is never a bare `number` annotation
 * (`ARCH_MONEY_NUMBER_FIELD`, M-15): a field typed `WireInteger` is the wire boundary M-8 converts.
 * Only this package and generated contract code hold one.
 */
export type WireInteger = number;

export interface MoneyWire {
  readonly amount_minor: WireInteger;
  readonly currency: string;
}

export function toWire(amount: Money): MoneyWire {
  // in range by construction of Money (M-6), so the conversion is exact
  return Object.freeze({ amount_minor: Number(amount.amountMinor), currency: amount.currency });
}

/**
 * Reads a wire object. Refuses anything but a plain object with exactly the two keys, a safe-integer
 * `amount_minor` and a three-letter upper-case `currency` (`MONEY_INVALID_WIRE`), and a well-formed
 * code that is not supported (`MONEY_CURRENCY_UNSUPPORTED`, M-7: the pattern is not an enum).
 */
export function fromWire(value: unknown): Money {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MoneyError('MONEY_INVALID_WIRE');
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new MoneyError('MONEY_INVALID_WIRE');
  }
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== 'amount_minor' || keys[1] !== 'currency') {
    throw new MoneyError('MONEY_INVALID_WIRE');
  }
  const { amount_minor: amountMinor, currency } = value as Record<string, unknown>;
  if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor)) {
    throw new MoneyError('MONEY_INVALID_WIRE');
  }
  if (typeof currency !== 'string' || !CURRENCY_CODE_PATTERN.test(currency)) {
    throw new MoneyError('MONEY_INVALID_WIRE');
  }
  // -0 is an integer to JSON and to Number.isSafeInteger; it is the amount zero
  return money(amountMinor === 0 ? 0n : BigInt(amountMinor), currency);
}
