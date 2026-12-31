import {
  type Money,
  type MoneyWire,
  compare,
  equals,
  fromWire,
  isPositive,
  isZero,
  parseDecimal,
  sum,
  toDecimalString,
  toWire,
} from '@fixora/money';

/** For a component that hands an amount on; what is done with one stays in this module. */
export type { Money };

/**
 * The payment screens' money (FIX-OPSW-008 D-7; ADR-0018 M-14, M-16, M-17). The only module of this
 * app that reads a money wire object, reads a typed amount or formats one: always through
 * `@fixora/money`, from exact integers and decimal text, never through a binary number. No total, fee
 * or remaining balance is computed here: every amount shown is one the server sent or the person
 * typed.
 */

/** The amount the server sent, or undefined when it cannot be read (shown as unreadable). */
export function readAmount(value: unknown): Money | undefined {
  try {
    return fromWire(value);
  } catch {
    return undefined;
  }
}

/** An amount for display, from its exact decimal text at the currency's exponent. */
export function formatAmount(amount: Money): string {
  const decimal = toDecimalString(amount);
  const fraction = decimal.split('.')[1]?.length ?? 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: amount.currency,
    minimumFractionDigits: fraction,
    maximumFractionDigits: fraction,
  }).format(decimal as Intl.StringNumericLiteral);
}

export const UNREADABLE_AMOUNT = 'An amount this screen cannot read';

/** The server's amount as text; never a guess when it cannot be read. */
export function amountText(value: unknown): string {
  const amount = readAmount(value);
  return amount === undefined ? UNREADABLE_AMOUNT : formatAmount(amount);
}

/** True for a readable amount of exactly zero (an item that records no difference). */
export function isNoAmount(value: unknown): boolean {
  const amount = readAmount(value);
  return amount !== undefined && isZero(amount);
}

/** True for two readable amounts of the same currency that are exactly equal. */
export function isSameAmount(a: unknown, b: unknown): boolean {
  const one = readAmount(a);
  const other = readAmount(b);
  return one !== undefined && one.currency === other?.currency && equals(one, other);
}

/** True for two readable amounts of the same currency of which the first is lower. */
export function isLessThan(a: unknown, b: unknown): boolean {
  const one = readAmount(a);
  const other = readAmount(b);
  if (one === undefined || one.currency !== other?.currency) return false;
  return compare(one, other) < 0;
}

/**
 * Whether these amounts leave anything of a charge: compared, and never shown. One that cannot be read counts as
 * something left, so that the server decides.
 */
export function isSomeLeft(charged: unknown, taken: readonly unknown[]): boolean {
  const all = readAmount(charged);
  const parts = taken.map(readAmount);
  if (all === undefined || !parts.every((part) => part?.currency === all.currency)) return true;
  const known = parts.filter((part): part is Money => part !== undefined);
  return compare(sum(all.currency, known), all) < 0;
}

/** Whether this amount is no more than the limit the server sent; one that cannot be read is left to the server. */
export function isWithin(amount: Money, limit: unknown): boolean {
  const most = readAmount(limit);
  return most?.currency !== amount.currency || compare(amount, most) <= 0;
}

/** A typed refund amount: exact, positive and in the payment's currency, or undefined. */
export function readTypedAmount(text: string, currency: string): Money | undefined {
  try {
    const amount = parseDecimal(text.trim(), currency);
    return isPositive(amount) ? amount : undefined;
  } catch {
    return undefined;
  }
}

export const amountToSend = (amount: Money): MoneyWire => toWire(amount);
