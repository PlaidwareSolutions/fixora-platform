import {
  CURRENCIES,
  currencyExponent,
  type Money,
  type MoneyWire,
  fromWire,
  isMoneyError,
  isPositive,
  parseDecimal,
  sum,
  toDecimalString,
  toWire,
} from '@fixora/money';

/**
 * The technician's price on a scope version (FIX-TECH-021; founder round 18, OD-W6-04 option A;
 * ADR-0018). The ONLY module of this app that parses, adds or formats an amount (source scan):
 * typed text is read by `@fixora/money` `parseDecimal` only (M-17: never rounded, more decimals
 * than the currency has is refused), the total is the exact `sum` of the lines, and a price read
 * from Fixora is accepted only when every amount passes `fromWire` and the lines sum exactly to the
 * total. No bound, minimum, fee, tax, rounding or currency list is decided here (FD-12, OD-W6-05,
 * OD-W6-10): the only limits are ADR-0018's representable range and the contract's positive
 * amounts. The price wording is a draft (OD-W6-12): each price card ends with "(Placeholder)".
 */

/**
 * OD-W6-12: counsel has not answered on the price wording, so it stays closed for release (the
 * release gate check finds this line). What a person sees is the quiet end of each price card.
 */
export const PRICE_NOT_FOR_RELEASE = '(Placeholder)';

/** The two line kinds of the server's price (FIX-SVC-006 D-2), in the order they are sent and shown. */
export const PRICE_LINE_KINDS = Object.freeze(['LABOR', 'MATERIALS'] as const);
export type PriceLineKind = (typeof PRICE_LINE_KINDS)[number];

/** What each line is called on the screen (placeholder wording, OD-W6-12). */
export const LINE_WORDS: Readonly<Record<PriceLineKind, string>> = Object.freeze({
  LABOR: 'Labor',
  MATERIALS: 'Materials',
});

/** The price as the request body carries it (`ScopePriceRequest`; each amount the M-7 wire object). */
export interface PriceWire {
  readonly lines: readonly { readonly kind: PriceLineKind; readonly amount: MoneyWire }[];
  readonly total: MoneyWire;
}

/** A price as the screen shows it: each line and the total, exact. */
export interface PriceView {
  readonly lines: readonly { readonly kind: PriceLineKind; readonly amount: Money }[];
  readonly total: Money;
}

/** What the person typed, as typed. In memory only until the confirmation is sent. */
export interface PriceDraft {
  readonly labor: string;
  readonly materials: string;
}
export const EMPTY_PRICE_DRAFT: PriceDraft = Object.freeze({ labor: '', materials: '' });

/** Why a typed amount was not understood. */
export type AmountProblem = 'format' | 'too_precise' | 'too_large' | 'zero';

export type PriceEntry =
  /** G-TECH-021-1: the currency table does not hold exactly one row; no price can be entered. */
  | { readonly kind: 'unavailable' }
  /** Nothing typed in either field: at least one line is needed. */
  | { readonly kind: 'empty' }
  | {
      readonly kind: 'invalid';
      readonly labor?: AmountProblem;
      readonly materials?: AmountProblem;
      /** The exact sum leaves the representable range (ADR-0018 M-6). */
      readonly total?: 'too_large';
    }
  /** Understood exactly: what will be sent, and what the screen shows. */
  | { readonly kind: 'ready'; readonly price: PriceWire; readonly view: PriceView };

/**
 * D-5 (ADR-0018 M-2: "for the pilot that is always USD"): the one currency of the table. With any
 * other number of rows nothing states which currency a job is priced in, so none is chosen.
 */
export function priceCurrency(): string | undefined {
  return CURRENCIES.length === 1 ? CURRENCIES[0]?.code : undefined;
}

const DRAFT_FIELDS: Readonly<Record<PriceLineKind, keyof PriceDraft>> = Object.freeze({
  LABOR: 'labor',
  MATERIALS: 'materials',
});

function amountOf(text: string, currency: string): Money | AmountProblem {
  let amount: Money;
  try {
    // M-17: the text as typed, only surrounding spaces removed; nothing else is changed or dropped
    amount = parseDecimal(text.trim(), currency);
  } catch (failure) {
    if (isMoneyError(failure) && failure.code === 'MONEY_TOO_PRECISE') return 'too_precise';
    if (isMoneyError(failure) && failure.code === 'MONEY_OUT_OF_RANGE') return 'too_large';
    return 'format';
  }
  // the contract's PositiveMoney: an entered line is at least one minor unit
  return isPositive(amount) ? amount : 'zero';
}

/**
 * D-6: the typed fields as the server will receive them. An empty field is no line; at least one
 * line is needed; every filled field must be understood exactly; the total is the exact sum.
 */
export function readPriceEntry(draft: PriceDraft): PriceEntry {
  const currency = priceCurrency();
  if (currency === undefined) return { kind: 'unavailable' };
  const problems: { labor?: AmountProblem; materials?: AmountProblem } = {};
  const lines: { kind: PriceLineKind; amount: Money }[] = [];
  for (const kind of PRICE_LINE_KINDS) {
    const field = DRAFT_FIELDS[kind];
    const text = draft[field];
    if (text.trim() === '') continue;
    const read = amountOf(text, currency);
    if (typeof read === 'string') problems[field] = read;
    else lines.push({ kind, amount: read });
  }
  if (problems.labor !== undefined || problems.materials !== undefined) {
    return { kind: 'invalid', ...problems };
  }
  if (lines.length === 0) return { kind: 'empty' };
  let total: Money;
  try {
    total = sum(
      currency,
      lines.map((line) => line.amount),
    );
  } catch {
    return { kind: 'invalid', total: 'too_large' };
  }
  const view: PriceView = Object.freeze({
    lines: Object.freeze(lines.map((line) => Object.freeze({ ...line }))),
    total,
  });
  return { kind: 'ready', price: priceToWire(view), view };
}

/** The body's price: the lines in the fixed order and the total, each through `toWire` (M-8). */
export function priceToWire(view: PriceView): PriceWire {
  return Object.freeze({
    lines: Object.freeze(
      view.lines.map((line) => Object.freeze({ kind: line.kind, amount: toWire(line.amount) })),
    ),
    total: toWire(view.total),
  });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasExactly = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value).sort();
  return own.length === keys.length && [...keys].sort().every((k, i) => own[i] === k);
};
const isLineKind = (value: unknown): value is PriceLineKind =>
  typeof value === 'string' && (PRICE_LINE_KINDS as readonly string[]).includes(value);

/**
 * A price as Fixora sent it (a scope version's `price`) or as this device stored it (an unresolved
 * send): exactly `{ total, lines: [{ kind, amount }] }`, one or two lines of distinct known kinds,
 * every amount a positive wire object of one currency, the lines summing exactly to the total.
 * Anything else is `undefined`: the caller treats the whole answer as unreadable.
 */
export function readPrice(value: unknown): PriceView | undefined {
  if (!isRecord(value) || !hasExactly(value, ['lines', 'total'])) return undefined;
  const rows = value.lines;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > PRICE_LINE_KINDS.length) {
    return undefined;
  }
  try {
    const total = fromWire(value.total);
    const lines: { kind: PriceLineKind; amount: Money }[] = [];
    for (const row of rows as unknown[]) {
      if (!isRecord(row) || !hasExactly(row, ['amount', 'kind']) || !isLineKind(row.kind)) {
        return undefined;
      }
      const kind = row.kind;
      if (lines.some((line) => line.kind === kind)) return undefined;
      const amount = fromWire(row.amount);
      if (!isPositive(amount) || amount.currency !== total.currency) return undefined;
      lines.push({ kind, amount });
    }
    const exact = sum(
      total.currency,
      lines.map((line) => line.amount),
    );
    if (exact.amountMinor !== total.amountMinor) return undefined;
    lines.sort((a, b) => PRICE_LINE_KINDS.indexOf(a.kind) - PRICE_LINE_KINDS.indexOf(b.kind));
    return Object.freeze({
      lines: Object.freeze(lines.map((line) => Object.freeze(line))),
      total,
    });
  } catch {
    return undefined;
  }
}

/**
 * M-16: the amount for display, with the platform's locale formatting at the currency's exponent,
 * from the exact decimal text (never through a binary number, so the largest amount shows exactly).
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

/** The exact decimal text beside the formatted amount ("what was understood", M-17). */
export const exactAmount = (amount: Money): string =>
  `${toDecimalString(amount)} ${amount.currency}`;

/** Why a typed amount was refused, in words (placeholder wording, OD-W6-12). */
export function amountProblemWords(problem: AmountProblem): string {
  switch (problem) {
    case 'format':
      return 'Type the amount as digits with at most one decimal point, for example 125.50, with no commas or symbols.';
    case 'too_precise': {
      const currency = priceCurrency();
      const places = currency === undefined ? undefined : currencyExponent(currency);
      return `This amount has more decimal places than the currency has, and it is not rounded.${
        places === undefined ? '' : ` Type it with at most ${String(places)} decimal places.`
      }`;
    }
    case 'too_large':
      return 'This amount is larger than Fixora can record.';
    case 'zero':
      return 'An amount must be more than zero. Leave the field empty if there is no such line.';
  }
}

/**
 * Review NOTE (plan D-10): the amounts of a sent price as typed text again, so a refusal of a send
 * found on this device restores them to the form exactly (the exact decimal text, never rounded).
 */
export function draftFromPrice(price: PriceWire): PriceDraft {
  const view = readPrice(price);
  if (view === undefined) return EMPTY_PRICE_DRAFT;
  const text = (kind: PriceLineKind): string => {
    const line = view.lines.find((l) => l.kind === kind);
    return line === undefined ? '' : toDecimalString(line.amount);
  };
  return Object.freeze({ labor: text('LABOR'), materials: text('MATERIALS') });
}

export const isEmptyPriceDraft = (draft: PriceDraft): boolean =>
  draft.labor.trim() === '' && draft.materials.trim() === '';

/**
 * G-SVC-006-1: the lowest total Fixora accepts, as a refusal named it (`details.minimum` and
 * `details.placeholder` of `SERVICE_PRICE_BELOW_MINIMUM`). The amount is the server's, never this
 * app's; one it cannot read is `null` and is not shown.
 */
export interface MinimumPriceRefusal {
  readonly minimum: Money | null;
  /** The amount in force is only a sample. */
  readonly placeholder: boolean;
}

export function readMinimumRefusal(details: unknown): MinimumPriceRefusal {
  if (!isRecord(details)) return { minimum: null, placeholder: false };
  let minimum: Money | null = null;
  try {
    const read = fromWire(details.minimum);
    if (isPositive(read)) minimum = read;
  } catch {
    // an amount this app cannot read is not shown; the refusal itself still is
  }
  return Object.freeze({ minimum, placeholder: details.placeholder === true });
}

/** What the person reads under a price that is too low. Nothing was saved; the amounts are kept. */
export function belowMinimumWords({ minimum, placeholder }: MinimumPriceRefusal): string {
  const lowest =
    minimum === null
      ? 'It is below the lowest total Fixora accepts for a job.'
      : `The lowest total Fixora accepts for a job is ${formatAmount(minimum)}.`;
  return `${lowest} Nothing was saved. Your words and amounts are kept below; change the price and send it again.${
    placeholder ? ' (Placeholder)' : ''
  }`;
}

/** Review MINOR-4 (plan D-10): whether a refusal named the price, and its title. */
export const PRICE_REFUSED_TITLE = 'Fixora did not accept this price';
