import {
  CURRENCIES,
  type Money,
  type MoneyWire,
  fromWire,
  isMoney,
  isPositive,
  money,
  subtract,
  sum,
  toWire,
} from '@fixora/money';

import { PRICE_LINE_KINDS, type PriceLineKind, isPriceLineKind } from './vocabulary.js';

/**
 * The technician-confirmed price of a scope version (FIX-SVC-006 D-2, D-3; founder round 18,
 * OD-W6-04 option A; ADR-0018). A price is one or more lines, at most one per kind, each a positive
 * `Money`; every line is in one currency; the total is the exact sum of the lines (`sum`, which
 * never rounds, M-11). No minimum, maximum, default, tax, rounding or fee exists here (FD-12,
 * OD-W6-05, OD-W6-10): Service Execution holds the price only. A `ScopePrice` is frozen and is built
 * only by `scopePrice` or `scopePriceFromWire`, so `isScopePrice` proves a value passed these rules.
 */
export interface ScopePriceLine {
  readonly kind: PriceLineKind;
  readonly amount: Money;
}

export interface ScopePrice {
  readonly total: Money;
  readonly lines: readonly ScopePriceLine[];
}

/** The wire shape of a price (ADR-0018 M-7 for each amount). */
export interface ScopePriceWire {
  readonly total: MoneyWire;
  readonly lines: readonly { readonly kind: PriceLineKind; readonly amount: MoneyWire }[];
}

export type ScopePriceOutcome =
  | { readonly ok: true; readonly price: ScopePrice }
  | { readonly ok: false; readonly fields: readonly string[] };

const BUILT = new WeakSet<object>();

export const isScopePrice = (value: unknown): value is ScopePrice =>
  typeof value === 'object' && value !== null && BUILT.has(value);

const kindOrder = (kind: PriceLineKind): number => PRICE_LINE_KINDS.indexOf(kind);

function freezePrice(total: Money, lines: readonly ScopePriceLine[]): ScopePrice {
  const ordered = [...lines].sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind));
  const price = Object.freeze({
    total,
    lines: Object.freeze(ordered.map((line) => Object.freeze({ ...line }))),
  });
  BUILT.add(price);
  return price;
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null);

const hasExactly = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value).sort();
  return own.length === keys.length && [...keys].sort().every((k, i) => own[i] === k);
};

function wireMoney(value: unknown): Money | undefined {
  try {
    return fromWire(value);
  } catch {
    return undefined;
  }
}

/**
 * Checks lines and the total the technician confirmed against the rules of D-3. The `field` is the
 * request path the refusals name (`price`, `price.lines`, `price.lines[0].amount`, `price.total`).
 */
function check(
  lines: readonly { readonly kind: unknown; readonly amount: Money | undefined }[],
  total: Money | undefined,
  field: string,
): ScopePriceOutcome {
  const fields: string[] = [];
  if (lines.length < 1 || lines.length > PRICE_LINE_KINDS.length) {
    return { ok: false, fields: [`${field}.lines`] };
  }
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    if (!isPriceLineKind(line.kind) || seen.has(line.kind)) {
      fields.push(`${field}.lines[${String(index)}].kind`);
    } else seen.add(line.kind);
    if (line.amount === undefined || !isPositive(line.amount)) {
      fields.push(`${field}.lines[${String(index)}].amount`);
    }
  });
  const currency = lines[0]?.amount?.currency;
  lines.forEach((line, index) => {
    if (line.amount !== undefined && currency !== undefined && line.amount.currency !== currency) {
      fields.push(`${field}.lines[${String(index)}].amount`);
    }
  });
  if (total === undefined || (currency !== undefined && total.currency !== currency)) {
    fields.push(`${field}.total`);
  }
  if (fields.length > 0 || total === undefined || currency === undefined) {
    return { ok: false, fields: [...new Set(fields)].sort() };
  }
  const entries: ScopePriceLine[] = [];
  for (const line of lines) {
    if (line.amount === undefined || !isPriceLineKind(line.kind)) {
      return { ok: false, fields: [`${field}.lines`] };
    }
    entries.push({ kind: line.kind, amount: line.amount });
  }
  let exact: Money;
  try {
    exact = sum(
      currency,
      entries.map((line) => line.amount),
    );
  } catch {
    // the exact sum leaves the representable range (ADR-0018 M-6)
    return { ok: false, fields: [`${field}.total`] };
  }
  if (exact.amountMinor !== total.amountMinor) return { ok: false, fields: [`${field}.total`] };
  return { ok: true, price: freezePrice(total, entries) };
}

/** A price from `Money` values (the repository's read, tests); refusals as for the wire. */
export function scopePrice(
  lines: readonly { readonly kind: unknown; readonly amount: unknown }[],
  total: unknown,
): ScopePriceOutcome {
  if (!Array.isArray(lines)) return { ok: false, fields: ['price.lines'] };
  return check(
    lines.map((line) => ({
      kind: isPlainRecord(line) ? line.kind : undefined,
      amount: isPlainRecord(line) && isMoney(line.amount) ? line.amount : undefined,
    })),
    isMoney(total) ? total : undefined,
    'price',
  );
}

/**
 * A price from the request body (ADR-0018 M-8: the wire integer is re-validated by `fromWire`):
 * exactly `{ lines: [{ kind, amount }], total }`, each amount the M-7 object.
 */
export function scopePriceFromWire(value: unknown, field = 'price'): ScopePriceOutcome {
  if (!isPlainRecord(value) || !hasExactly(value, ['lines', 'total'])) {
    return { ok: false, fields: [field] };
  }
  if (!Array.isArray(value.lines)) return { ok: false, fields: [`${field}.lines`] };
  const malformed: string[] = [];
  const lines = (value.lines as unknown[]).map((line, index) => {
    if (!isPlainRecord(line) || !hasExactly(line, ['amount', 'kind'])) {
      malformed.push(`${field}.lines[${String(index)}]`);
      return { kind: undefined, amount: undefined };
    }
    return { kind: line.kind, amount: wireMoney(line.amount) };
  });
  const outcome = check(lines, wireMoney(value.total), field);
  if (malformed.length === 0) return outcome;
  const fields = outcome.ok ? [] : outcome.fields;
  return { ok: false, fields: [...new Set([...malformed, ...fields])].sort() };
}

export function scopePriceToWire(price: ScopePrice): ScopePriceWire {
  return Object.freeze({
    total: toWire(price.total),
    lines: Object.freeze(
      price.lines.map((line) => Object.freeze({ kind: line.kind, amount: toWire(line.amount) })),
    ),
  });
}

/**
 * The change the homeowner approves (D-7): the proposed total minus the base total, a signed
 * difference (ADR-0018 M-6); `null` unless both versions are priced in one currency.
 */
export function priceChange(base: ScopePrice | null, proposed: ScopePrice | null): Money | null {
  if (base === null || proposed === null) return null;
  if (base.total.currency !== proposed.total.currency) return null;
  return subtract(proposed.total, base.total);
}

/**
 * FIX-TECH-021 D-4: the price the would-be version of `scopeCommandOptions` and
 * `scopeChangeOptions` carries, so the commands' own steps run as they would for a priced request.
 * One `LABOR` line of one minor unit in the first currency of the `@fixora/money` table: the steps
 * check only that a valid price is present, never its amount. Never written, returned or shown.
 */
export function wouldBeScopePrice(): ScopePrice {
  const one = money(1n, CURRENCIES[0]?.code ?? '');
  const outcome = scopePrice([{ kind: 'LABOR', amount: one }], one);
  if (!outcome.ok) throw new Error('wouldBeScopePrice: not a valid price');
  return outcome.price;
}
