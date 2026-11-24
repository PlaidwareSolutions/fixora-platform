import { type CurrencyCode, currencyCode } from './currency.js';
import { MoneyError } from './errors.js';

/**
 * The canonical monetary value of ADR-0018 M-1: an integer count of the currency's minor units, held
 * as a `bigint` so the compiler refuses mixing it with a `number`, and a supported currency code.
 * A `Money` is frozen and is built only by `money()` (or the parsers that call it), which refuses a
 * non-integer, a value outside M-6 and an unsupported currency.
 */
export interface Money {
  readonly amountMinor: bigint;
  readonly currency: CurrencyCode;
}

/**
 * The bound of every amount (M-6): JavaScript's `Number.MAX_SAFE_INTEGER` minor units, about $90
 * trillion for US dollars. A property of the representation so every stored value survives JSON; it
 * is not a business limit.
 */
export const MAX_AMOUNT_MINOR = 9_007_199_254_740_991n;
export const MIN_AMOUNT_MINOR = -MAX_AMOUNT_MINOR;

const BRAND: unique symbol = Symbol('fixora.money');

/** Builds a `Money`. `amountMinor` may be a `bigint` or a safe-integer `number`. */
export function money(amountMinor: bigint | number, currency: string): Money {
  let count: bigint;
  if (typeof amountMinor === 'bigint') {
    count = amountMinor;
  } else if (typeof amountMinor === 'number' && Number.isInteger(amountMinor)) {
    if (!Number.isSafeInteger(amountMinor)) throw new MoneyError('MONEY_OUT_OF_RANGE');
    count = BigInt(amountMinor);
  } else {
    throw new MoneyError('MONEY_NOT_INTEGER');
  }
  if (count > MAX_AMOUNT_MINOR || count < MIN_AMOUNT_MINOR) {
    throw new MoneyError('MONEY_OUT_OF_RANGE');
  }
  const value = { amountMinor: count, currency: currencyCode(currency) };
  Object.defineProperty(value, BRAND, { value: true, enumerable: false });
  return Object.freeze(value);
}

/** True for a value `money()` built (a structurally similar object literal is not a `Money`). */
export const isMoney = (value: unknown): value is Money =>
  typeof value === 'object' &&
  value !== null &&
  (value as { readonly [BRAND]?: unknown })[BRAND] === true;

export const zero = (currency: string): Money => money(0n, currency);

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) throw new MoneyError('MONEY_CURRENCY_MISMATCH');
}

/** M-9: same currency only; the result is checked against M-6. Never rounds (M-11). */
export function add(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(a.amountMinor - b.amountMinor, a.currency);
}

export const negate = (a: Money): Money => money(-a.amountMinor, a.currency);

/** The exact sum of amounts of one currency; an empty sum needs its currency stated (M-9). */
export function sum(currency: string, amounts: readonly Money[]): Money {
  let total = zero(currency);
  for (const amount of amounts) total = add(total, amount);
  return total;
}

/** -1, 0 or 1; amounts of two currencies are never compared (M-9). */
export function compare(a: Money, b: Money): -1 | 0 | 1 {
  sameCurrency(a, b);
  if (a.amountMinor === b.amountMinor) return 0;
  return a.amountMinor < b.amountMinor ? -1 : 1;
}

export const equals = (a: Money, b: Money): boolean => compare(a, b) === 0;
export const isZero = (a: Money): boolean => a.amountMinor === 0n;
export const isPositive = (a: Money): boolean => a.amountMinor > 0n;
export const isNegative = (a: Money): boolean => a.amountMinor < 0n;
