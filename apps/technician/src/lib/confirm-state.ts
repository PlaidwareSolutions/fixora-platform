import {
  type PriceDraft,
  type PriceEntry,
  type PriceView,
  type PriceWire,
  readPriceEntry,
} from './price-entry';
import { type TextProblem, textProblem } from './text-bound';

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

/**
 * Re-review option: the review as a pure step. It checks the words by the server's own count and
 * the typed price exactly, and returns either the confirm state to open or the problems to show.
 * It never returns a request body: only `confirmedBody` of a confirm state, at "Yes", makes one.
 */
export type Review =
  | {
      readonly kind: 'problem';
      readonly text: TextProblem | undefined;
      readonly price: PriceEntry;
    }
  | { readonly kind: 'confirm'; readonly confirming: Confirming };

export function reviewDraft(
  now: Pick<ReadNow, 'workOrderId' | 'version'>,
  draft: { readonly text: string; readonly price: PriceDraft },
  maxWords: number,
): Review {
  const text = textProblem(draft.text, maxWords);
  const price = readPriceEntry(draft.price);
  if (text !== undefined || price.kind !== 'ready') return { kind: 'problem', text, price };
  return {
    kind: 'confirm',
    confirming: Object.freeze({
      workOrderId: now.workOrderId,
      version: now.version,
      words: draft.text,
      price: price.price,
      view: price.view,
    }),
  };
}
