import type { Money } from '@fixora/money';

import { type PriceView, readPrice, readPriceChange } from './money';

/**
 * The prices of a scope change as the change page shows them (FIX-HO-022 D-2, D-3; owner decision
 * 2026-12-02 on gap G-P2a-2). The three money fields of `CustomerApprovalStatusResponse.pending`
 * through an allowlist: the price of the scope approved now, the price of the scope the change
 * proposes, and the signed change between their totals, each exactly as Fixora sent it. The server
 * sends them to the request's creator only (OD-SVC-006-03 option C) and sends null to every other
 * household reader, so this module decides nothing about who sees a price.
 *
 * Fail closed: a price that is present and cannot be read whole, a change that does not agree with
 * the two prices beside it, a change beside a missing price, or two prices with no change, makes the
 * whole read unreadable. The page then shows nothing of the change and offers no answer.
 */
export type ChangePrice =
  | { readonly kind: 'unreadable' }
  /** No change is waiting for an answer. */
  | { readonly kind: 'none' }
  | {
      readonly kind: 'prices';
      /** The change these prices belong to (`scope_change_id`), matched to the page's change. */
      readonly changeId: string;
      /** Null when Fixora sent no price of the scope approved now to this reader. */
      readonly base: PriceView | null;
      /** Null when Fixora sent no price of the proposed scope to this reader. */
      readonly proposed: PriceView | null;
      /** Null unless both prices are present. */
      readonly change: Money | null;
    };

/** The prices of one waiting change. */
export type ChangePrices = Extract<ChangePrice, { readonly kind: 'prices' }>;

const UNREADABLE: ChangePrice = Object.freeze({ kind: 'unreadable' });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(from, key) ? from[key] : undefined;

export function readChangePrice(raw: unknown): ChangePrice {
  if (!isRecord(raw)) return UNREADABLE;
  const pending = own(raw, 'pending');
  if (pending === null) return Object.freeze({ kind: 'none' });
  if (!isRecord(pending)) return UNREADABLE;
  const changeId = own(pending, 'scope_change_id');
  if (typeof changeId !== 'string' || changeId.length === 0) return UNREADABLE;
  const rawBase = own(pending, 'base_price');
  const rawProposed = own(pending, 'proposed_price');
  const rawChange = own(pending, 'price_change');
  // the contract requires all three keys; a body without one is not a body this app reads
  if (rawBase === undefined || rawProposed === undefined || rawChange === undefined) {
    return UNREADABLE;
  }
  let base: PriceView | null = null;
  if (rawBase !== null) {
    const read = readPrice(rawBase);
    if (read === undefined) return UNREADABLE;
    base = read;
  }
  let proposed: PriceView | null = null;
  if (rawProposed !== null) {
    const read = readPrice(rawProposed);
    if (read === undefined) return UNREADABLE;
    proposed = read;
  }
  let change: Money | null = null;
  if (base !== null && proposed !== null) {
    const read = rawChange === null ? undefined : readPriceChange(rawChange, base, proposed);
    if (read === undefined) return UNREADABLE;
    change = read;
  } else if (rawChange !== null) {
    return UNREADABLE;
  }
  return Object.freeze({ kind: 'prices', changeId, base, proposed, change });
}

/**
 * The prices of the change the page shows (`changeId`, or null while none waits), from the same
 * body: null while no change waits, and `undefined` when the body cannot be read whole or speaks of
 * another change than the page's.
 */
export function changePricesOf(
  raw: unknown,
  changeId: string | null,
): ChangePrices | null | undefined {
  const read = readChangePrice(raw);
  if (changeId === null) return read.kind === 'none' ? null : undefined;
  if (read.kind !== 'prices') return undefined;
  return read.changeId.toLowerCase() === changeId.toLowerCase() ? read : undefined;
}
