import type { StaffPaymentResponse } from '@fixora/api-client';

import type { ItemKindText } from './labels';
import { type PaymentItem, requestsOf } from './offer';

/**
 * The items about a new hold that took, or should have taken, the place of an earlier one (ADR-0023 RH-11 to
 * RH-14; G-HO-013-H5-1). The kind alone says only that a request was declined or not taken.
 */
export const NEW_HOLD_ITEM: ItemKindText = Object.freeze({
  label: 'A new card hold was not made',
  before:
    'The customer asked to hold the approved total, because it is higher than the hold on the card or because that hold ran out. The new hold was not made, so the approved total is not covered and cannot be charged. An earlier hold that still stands was not changed, and nothing was charged. The customer can ask again on their payment page, also with another card: tell them so. Close this once the new hold stands, or once it is settled with the customer.',
  dispute: false,
});

export const REPLACED_HOLD_ITEM: ItemKindText = Object.freeze({
  label: 'An earlier card hold was not freed',
  before:
    'A newer hold took its place, and the provider did not free the earlier one. Look at the earlier hold at the provider: it may be gone already, it may still be on the card until it runs out, or it may have been charged. The newer hold is not changed by this. While something says that the earlier hold was charged, the newer one cannot be charged. If it was charged, tell the commerce lead.',
  dispute: false,
});

/** The request ended without what was asked; one whose outcome nobody knows keeps the words of its kind. */
const NOT_DONE: ReadonlySet<string> = new Set([
  'PROVIDER_DECLINED',
  'PROVIDER_NOT_APPLIED',
  'PROVIDER_CALL_NOT_SENT',
  'WORK_ORDER_NOT_CHARGEABLE',
]);

export function newHoldItem(
  payment: StaffPaymentResponse,
  item: PaymentItem,
): ItemKindText | undefined {
  if (!NOT_DONE.has(item.kind)) return undefined;
  const request = requestsOf(payment).find((r) => r.reconciliation_item_id === item.id);
  if (request?.replaces_hold === true) return NEW_HOLD_ITEM;
  return request?.command === 'ReleaseReplacedHold' ? REPLACED_HOLD_ITEM : undefined;
}
