import {
  type Money,
  compare,
  fromWire,
  isNegative,
  isPositive,
  isZero,
  negate,
  sum,
  toDecimalString,
} from '@fixora/money';

/**
 * The payment lane's money (FIX-HO-013 D-17; ADR-0018 M-14, M-16). The ONLY module of this app that
 * reads a money wire object or formats an amount: every amount is read by `@fixora/money` `fromWire`
 * and formatted from its exact decimal text at the currency's exponent. Nothing here adds, subtracts
 * or computes an amount the server did not send (the FIX-SVC-006 hand-off: the client "never
 * computes an amount"); `readPrice` only CHECKS that the lines sum exactly to the total the server
 * sent, so a price that does not add up is not shown at all.
 */

/** The two line kinds of the server's price (FIX-SVC-006 D-2), in the order they are shown. */
export const PRICE_LINE_KINDS = Object.freeze(['LABOR', 'MATERIALS'] as const);
export type PriceLineKind = (typeof PRICE_LINE_KINDS)[number];

/** A scope version's price as the page shows it: each line and the total, exact. */
export interface PriceView {
  readonly lines: readonly { readonly kind: PriceLineKind; readonly amount: Money }[];
  readonly total: Money;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasExactly = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value).sort();
  return own.length === keys.length && [...keys].sort().every((k, i) => own[i] === k);
};
const isLineKind = (value: unknown): value is PriceLineKind =>
  typeof value === 'string' && (PRICE_LINE_KINDS as readonly string[]).includes(value);

/** A positive amount in the expected currency, or undefined (the caller makes the read unreadable). */
export function readAmount(value: unknown, currency?: string): Money | undefined {
  try {
    const amount = fromWire(value);
    if (!isPositive(amount)) return undefined;
    if (currency !== undefined && amount.currency !== currency) return undefined;
    return amount;
  } catch {
    return undefined;
  }
}

/** What is owed back, as the server states it: `null` when it says zero, undefined when unreadable. */
export function readOwedBack(value: unknown, currency: string): Money | null | undefined {
  try {
    const amount = fromWire(value);
    if (amount.currency !== currency || isNegative(amount)) return undefined;
    return isZero(amount) ? null : amount;
  } catch {
    return undefined;
  }
}

/** Below, at or above zero as `a` is less than, equal to or more than `b`. */
export const orderOf = (a: Money, b: Money): number => compare(a, b);

/**
 * A scope version's `price` exactly as Fixora sent it: `{ total, lines: [{ kind, amount }] }`, one
 * or two lines of distinct known kinds, every amount positive and of one currency, the lines summing
 * exactly to the total. Anything else is `undefined`.
 */
export function readPrice(value: unknown): PriceView | undefined {
  if (!isRecord(value) || !hasExactly(value, ['lines', 'total'])) return undefined;
  const rows = value.lines;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > PRICE_LINE_KINDS.length) {
    return undefined;
  }
  const total = readAmount(value.total);
  if (total === undefined) return undefined;
  const lines: { kind: PriceLineKind; amount: Money }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row) || !hasExactly(row, ['amount', 'kind']) || !isLineKind(row.kind)) {
      return undefined;
    }
    const kind = row.kind;
    if (lines.some((line) => line.kind === kind)) return undefined;
    const amount = readAmount(row.amount, total.currency);
    if (amount === undefined) return undefined;
    lines.push({ kind, amount });
  }
  try {
    const exact = sum(
      total.currency,
      lines.map((line) => line.amount),
    );
    if (exact.amountMinor !== total.amountMinor) return undefined;
  } catch {
    return undefined;
  }
  lines.sort((a, b) => PRICE_LINE_KINDS.indexOf(a.kind) - PRICE_LINE_KINDS.indexOf(b.kind));
  return Object.freeze({
    lines: Object.freeze(lines.map((line) => Object.freeze(line))),
    total,
  });
}

/**
 * FIX-HO-022 D-3: the signed change between two prices exactly as Fixora sent it (ADR-0018 M-6): an
 * amount of the prices' currency that, with the base total, makes exactly the proposed total. The
 * change is the server's; this only CHECKS it, so a change that does not agree with the two prices
 * beside it is not shown at all.
 */
export function readPriceChange(
  value: unknown,
  base: PriceView,
  proposed: PriceView,
): Money | undefined {
  try {
    const change = fromWire(value);
    if (base.total.currency !== proposed.total.currency) return undefined;
    if (change.currency !== base.total.currency) return undefined;
    const exact = sum(change.currency, [base.total, change]);
    return exact.amountMinor === proposed.total.amountMinor ? change : undefined;
  } catch {
    return undefined;
  }
}

/** Which way a signed change moves the price, and its size as a positive amount for display. */
export type PriceChangeView =
  { readonly direction: 'same' } | { readonly direction: 'higher' | 'lower'; readonly by: string };

export function describePriceChange(change: Money): PriceChangeView {
  if (isZero(change)) return Object.freeze({ direction: 'same' });
  return isNegative(change)
    ? Object.freeze({ direction: 'lower', by: formatAmount(negate(change)) })
    : Object.freeze({ direction: 'higher', by: formatAmount(change) });
}

/**
 * M-16: an amount for display, with the platform's locale formatting at the currency's exponent,
 * from the exact decimal text (never through a binary number).
 */
export function formatAmount(amount: Money): string {
  const decimal = toDecimalString(amount);
  const fraction = decimal.includes('.') ? (decimal.split('.')[1]?.length ?? 0) : 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: amount.currency,
    minimumFractionDigits: fraction,
    maximumFractionDigits: fraction,
  }).format(decimal as Intl.StringNumericLiteral);
}

/** Whether nothing, a part or all of a charge is back with the person: compared, and never shown as a total. */
export function howMuchBack(charged: Money, given: readonly Money[]): 'nothing' | 'part' | 'all' {
  const back = sum(charged.currency, given);
  if (!isPositive(back)) return 'nothing';
  return compare(back, charged) < 0 ? 'part' : 'all';
}
