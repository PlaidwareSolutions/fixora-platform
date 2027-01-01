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
    'The customer asked to hold the approved total, because it is higher than the hold on the card or because that hold ran out. The new hold was not made, so that total is not covered and cannot be charged. An earlier hold that still stands was not changed, and nothing was charged. The customer can ask again on their payment page, also with another card: tell them so. Close this once the new hold stands, or once it is settled with the customer.',
  dispute: false,
});

/** The same request, once the customer got a newer hold after it. */
export const NEW_HOLD_SINCE_ITEM: ItemKindText = Object.freeze({
  label: 'A new card hold was not made at first',
  before:
    'The customer asked for a new hold, and it was not made. After that, another new hold was made. Nothing was charged by the request that failed, so nothing is left to do for it: close this item.',
  dispute: false,
});

export const REPLACED_HOLD_ITEM: ItemKindText = Object.freeze({
  label: 'An earlier card hold was not freed',
  before:
    'A newer hold took its place, and the provider did not free the earlier one. Look at the earlier hold at the provider: it may be gone already, it may still be on the card until it runs out, or it may have been charged. The newer hold is not changed by this. While something says that the earlier hold was charged, the newer one cannot be charged: use the check with the provider on this page, and another staff member then confirms what it showed.',
  dispute: false,
});

/** The provider refused to free it at first, and has confirmed since that it is gone. */
export const REPLACED_HOLD_FREED_ITEM: ItemKindText = Object.freeze({
  label: 'An earlier card hold was freed later',
  before:
    'A newer hold took its place. The provider did not free the earlier one at first, and has confirmed since that it is gone. Nothing is left to do: close this item.',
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
  if (request?.replaces_hold === true) {
    const { asked_at } = request;
    const heldSince = payment.authorizations.some((a) => a.authorized_at > asked_at);
    return heldSince ? NEW_HOLD_SINCE_ITEM : NEW_HOLD_ITEM;
  }
  if (request?.command !== 'ReleaseReplacedHold') return undefined;
  const release = payment.replaced_hold_releases.find(
    (r) => r.operation_id === request.operation_id,
  );
  // an API older than this screen leaves the field out
  return (release as { freed?: boolean } | undefined)?.freed === true
    ? REPLACED_HOLD_FREED_ITEM
    : REPLACED_HOLD_ITEM;
}
