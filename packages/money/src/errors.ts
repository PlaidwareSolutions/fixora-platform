/**
 * The stable codes of `@fixora/money` (ADR-0018). A `MoneyError` carries one of them; its message
 * is fixed text that never contains the value that was refused, so an amount typed by a person
 * cannot reach a log through an error. The package depends on nothing internal (M-14), so this is
 * a plain `Error`: a server maps the code to its own error taxonomy, a client to a field error.
 */
export const MONEY_ERROR_CODES = Object.freeze([
  /** A currency code that is not in the table of supported currencies (M-2). */
  'MONEY_CURRENCY_UNSUPPORTED',
  /** Arithmetic or comparison across two currencies (M-9). */
  'MONEY_CURRENCY_MISMATCH',
  /** An amount outside ±9,007,199,254,740,991 minor units (M-6). */
  'MONEY_OUT_OF_RANGE',
  /** A count of minor units that is not an integer (M-1). */
  'MONEY_NOT_INTEGER',
  /** Decimal text with more fraction digits than the currency has (M-17); never rounded. */
  'MONEY_TOO_PRECISE',
  /** Decimal text that is not digits with at most one decimal point (M-17). */
  'MONEY_INVALID_TEXT',
  /** A rate that is not an integer number of basis points from 0 to 10,000 (M-10). */
  'MONEY_INVALID_RATE',
  /** A division by zero or by a negative divisor (M-11). */
  'MONEY_INVALID_DIVISOR',
  /** A rounding mode that is not one of the named modes (M-11). */
  'MONEY_INVALID_ROUNDING_MODE',
  /** Allocation weights that are not non-negative integers with a positive sum (M-12). */
  'MONEY_INVALID_WEIGHTS',
  /** A wire object that is not exactly `{ amount_minor: <integer>, currency: <code> }` (M-7, M-8). */
  'MONEY_INVALID_WIRE',
] as const);

export type MoneyErrorCode = (typeof MONEY_ERROR_CODES)[number];

const MESSAGES: Readonly<Record<MoneyErrorCode, string>> = Object.freeze({
  MONEY_CURRENCY_UNSUPPORTED: 'The currency is not supported.',
  MONEY_CURRENCY_MISMATCH: 'The amounts are in different currencies.',
  MONEY_OUT_OF_RANGE: 'The amount is outside the representable range.',
  MONEY_NOT_INTEGER: 'The amount must be a whole number of minor units.',
  MONEY_TOO_PRECISE: 'The amount has more decimal places than the currency allows.',
  MONEY_INVALID_TEXT: 'The amount is not a plain decimal number.',
  MONEY_INVALID_RATE: 'The rate must be a whole number of basis points from 0 to 10000.',
  MONEY_INVALID_DIVISOR: 'The divisor must be a positive whole number.',
  MONEY_INVALID_ROUNDING_MODE: 'The rounding mode is not a named mode.',
  MONEY_INVALID_WEIGHTS: 'The weights must be non-negative whole numbers with a positive sum.',
  MONEY_INVALID_WIRE: 'The value is not a money object.',
});

export class MoneyError extends Error {
  readonly code: MoneyErrorCode;

  constructor(code: MoneyErrorCode) {
    super(MESSAGES[code]);
    this.name = 'MoneyError';
    this.code = code;
  }
}

export const isMoneyError = (value: unknown): value is MoneyError => value instanceof MoneyError;
