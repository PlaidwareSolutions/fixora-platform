import type { StaffPaymentResponse } from '@fixora/api-client';

import { isNotTaken } from './not-taken';
import type { PaymentIntent } from './offer';

/**
 * When the page shows "charge the card again" (FIX-OPSW-008; FIX-COM-005 `RetryDeclinedCapture`). It
 * reads three fields of the server's answer and works out no rule: whether an earlier charge can have
 * taken money, whether the hold is still good and who may ask is the server's answer, shown in words
 * (D-9). So it is also shown where the server will refuse.
 */

type Hold = StaffPaymentResponse['authorizations'][number];

/** The hold a charge uses: the one with the highest number, whatever order the server sent. */
export const latestHold = ({ authorizations }: StaffPaymentResponse): Hold | undefined =>
  authorizations.reduce<Hold | undefined>(
    (last, hold) =>
      last === undefined || hold.sequence_number > last.sequence_number ? hold : last,
    undefined,
  );

const latestCharge = ({ intents }: StaffPaymentResponse): PaymentIntent | undefined =>
  intents.reduce<PaymentIntent | undefined>(
    (last, intent) =>
      intent.command === 'CapturePayment' &&
      (last === undefined || Date.parse(intent.asked_at) >= Date.parse(last.asked_at))
        ? intent
        : last,
    undefined,
  );

/**
 * The newest charge request, when it is over and nothing was charged: the provider declined it or did not
 * take it, Fixora held it back and never sent it, or two people saw that it never arrived. `undefined` while a request is open, when its outcome is not
 * known, and in every other state of the payment.
 */
export function chargeNotMade(payment: StaffPaymentResponse): PaymentIntent | undefined {
  if (payment.state !== 'CAPTURE_PENDING') return undefined;
  const latest = latestCharge(payment);
  if (latest?.resolution !== 'RECONCILIATION') return undefined;
  const { status } = latest.provider_answer;
  return isNotTaken(latest) ||
    status === 'DECLINED' ||
    status === 'NOT_APPLIED' ||
    status === 'NOT_ASKED'
    ? latest
    : undefined;
}
