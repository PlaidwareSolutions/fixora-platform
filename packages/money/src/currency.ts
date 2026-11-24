import { MoneyError } from './errors.js';

/**
 * The one table of supported currencies (ADR-0018 M-2): each ISO 4217 alphabetic code with its
 * minor-unit exponent. The pilot's table has exactly one row, US dollars with two fraction digits.
 * Adding a currency is one row here with its tests and one migration widening each
 * `*_currency_supported` CHECK (M-3); no data shape changes.
 */
export interface CurrencyDefinition {
  readonly code: string;
  /** The number of fraction digits of one major unit: 2 for USD (100 cents to the dollar). */
  readonly exponent: number;
}

export const CURRENCIES: readonly CurrencyDefinition[] = Object.freeze([
  Object.freeze({ code: 'USD', exponent: 2 }),
]);

declare const currencyBrand: unique symbol;

/** A code from the table above; only `isSupportedCurrency` and `currencyCode` produce one. */
export type CurrencyCode = string & { readonly [currencyBrand]: true };

/** The shape of any ISO 4217 alphabetic code, supported or not (the wire pattern of M-7). */
export const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

const EXPONENTS: ReadonlyMap<string, number> = new Map(
  CURRENCIES.map((currency) => [currency.code, currency.exponent]),
);

export const isSupportedCurrency = (value: unknown): value is CurrencyCode =>
  typeof value === 'string' && EXPONENTS.has(value);

/** The code as a `CurrencyCode`; `MONEY_CURRENCY_UNSUPPORTED` for anything not in the table. */
export function currencyCode(value: unknown): CurrencyCode {
  if (!isSupportedCurrency(value)) throw new MoneyError('MONEY_CURRENCY_UNSUPPORTED');
  return value;
}

/** The minor-unit exponent of a supported currency (M-16: the fixed number of fraction digits). */
export function currencyExponent(code: string): number {
  const exponent = EXPONENTS.get(code);
  if (exponent === undefined) throw new MoneyError('MONEY_CURRENCY_UNSUPPORTED');
  return exponent;
}
