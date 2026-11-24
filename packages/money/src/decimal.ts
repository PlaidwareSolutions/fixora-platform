import { currencyExponent } from './currency.js';
import { MoneyError } from './errors.js';
import { MAX_AMOUNT_MINOR, type Money, money } from './money.js';

/**
 * The only conversions between minor units and decimal text (ADR-0018 M-14, M-16, M-17, M-8).
 */

/** At least one ASCII digit, then optionally one point and at least one ASCII digit. */
const DECIMAL = /^([0-9]+)(?:\.([0-9]+))?$/;
/** A signed integer as PostgreSQL prints `bigint::text`. */
const INTEGER_TEXT = /^-?[0-9]+$/;
/** More digits than any in-range amount has: refused before `BigInt` sees an arbitrarily long string. */
const MAX_DIGITS = String(MAX_AMOUNT_MINOR).length;

function boundedBigInt(digits: string): bigint {
  const significant = digits.replace(/^0+(?=[0-9])/, '');
  if (significant.length > MAX_DIGITS) throw new MoneyError('MONEY_OUT_OF_RANGE');
  return BigInt(significant);
}

/**
 * M-17: the exact reading of an entered price. Digits, at most one decimal point, at most as many
 * fraction digits as the currency's exponent; no sign (an entered price is a magnitude), no
 * exponent notation, no grouping separator, no whitespace, ASCII digits only. Text with more
 * precision than the currency has (`10.505` for USD) is `MONEY_TOO_PRECISE` and is never rounded;
 * any other malformed text is `MONEY_INVALID_TEXT`. A client may remove its locale's grouping
 * separators first and must show the user what was understood.
 */
export function parseDecimal(text: string, currency: string): Money {
  const exponent = currencyExponent(currency);
  if (typeof text !== 'string') throw new MoneyError('MONEY_INVALID_TEXT');
  const match = DECIMAL.exec(text);
  if (match === null) throw new MoneyError('MONEY_INVALID_TEXT');
  const whole = match[1] ?? '';
  const fraction = match[2] ?? '';
  if (fraction.length > exponent) throw new MoneyError('MONEY_TOO_PRECISE');
  const minor = boundedBigInt(whole + fraction.padEnd(exponent, '0'));
  return money(minor, currency);
}

/**
 * M-16: the locale-neutral exact decimal text of an amount, with exactly the currency's exponent of
 * fraction digits (`"125.50"`, `"-0.05"`). A client formats for display with its locale tools; this
 * is not a display string.
 */
export function toDecimalString(amount: Money): string {
  const exponent = currencyExponent(amount.currency);
  const negative = amount.amountMinor < 0n;
  const digits = (negative ? -amount.amountMinor : amount.amountMinor)
    .toString()
    .padStart(exponent + 1, '0');
  const whole = digits.slice(0, digits.length - exponent);
  const fraction = digits.slice(digits.length - exponent);
  return `${negative ? '-' : ''}${whole}${exponent > 0 ? `.${fraction}` : ''}`;
}

/**
 * M-8: a stored amount read from the database as text (`amount_minor::text`, the household
 * repository precedent) and built with `BigInt`, never through a driver-wide type parser.
 */
export function moneyFromMinorText(text: string, currency: string): Money {
  if (typeof text !== 'string' || !INTEGER_TEXT.test(text)) {
    throw new MoneyError('MONEY_NOT_INTEGER');
  }
  const negative = text.startsWith('-');
  const magnitude = boundedBigInt(negative ? text.slice(1) : text);
  return money(negative ? -magnitude : magnitude, currency);
}
