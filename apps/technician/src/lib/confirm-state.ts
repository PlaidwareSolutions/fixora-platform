import type { PriceView, PriceWire } from './price-entry';

/**
 * FIX-TECH-021 D-7 (review MINOR-2): the in-place confirmation both scope screens share, as plain
 * rules so they are tested without a DOM. A confirm state names one version of one work order, the
 * words and the price understood at the review; it is offered, and its "Yes" sends, only while a read
 * of the same work order at the same version still offers the priced command. The body sent is
 * exactly what it names.
 */
export interface Confirming {
  readonly workOrderId: string;
  readonly version: number;
  readonly words: string;
  readonly price: PriceWire;
  readonly view: PriceView;
}

/** What the latest read says, reduced to what a confirm state names. */
export interface ReadNow {
  readonly workOrderId: string;
  readonly version: number;
  /** The server's priced statement (`can_confirm_scope_with_price` / `can_request_scope_change_with_price`). */
  readonly offered: boolean;
}

/** True while the confirm state still names what Fixora holds and offers now. */
export function stillNamed(named: Confirming, now: ReadNow): boolean {
  return now.offered && now.version === named.version && now.workOrderId === named.workOrderId;
}

/** The body of the one confirmed send: the reviewed version, words and price, nothing else. */
export function confirmedBody(named: Confirming): {
  readonly expected_version: number;
  readonly work_description: string;
  readonly price: PriceWire;
} {
  return Object.freeze({
    expected_version: named.version,
    work_description: named.words,
    price: named.price,
  });
}
