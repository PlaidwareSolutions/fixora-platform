import type { StaffPaymentResponse } from '@fixora/api-client';

import { isNoAmount } from './money';
import type { PaymentItem } from './offer';

/**
 * When the page shows "read the charge again" (FIX-OPSW-008; G-COM-005-9 `CheckCaptureAgain`): an item
 * says that the payout could not be created and shows a difference, and the payment lists no payout. A
 * closed item counts too: it may have been closed before the server refused that. Whether the amounts
 * or the card fee is the reason, the page cannot tell; the server's answer says it (D-9).
 */
export function missingPayoutItem(payment: StaffPaymentResponse): PaymentItem | undefined {
  if (payment.capture === null || payment.payouts.length > 0) return undefined;
  return payment.reconciliation_items.find(
    (item) => item.kind === 'PAYOUT_NOT_CREATED' && !isNoAmount(item.difference),
  );
}
