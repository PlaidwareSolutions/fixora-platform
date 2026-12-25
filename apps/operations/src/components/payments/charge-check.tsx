'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { amountText } from '../../lib/payments/money';
import { checkCaptureAgain, paymentScope } from '../../lib/payments/payment-api';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  useReason,
} from './payment-forms';

/** The answer to the request says nothing of the amounts: the read follows it. */
export const CHECK_ASKED =
  'Asked. The result is not known yet: press Refresh in a moment. If the amounts are equal now, this page shows a payout, or a new item when the card fee leaves nothing to pay out, and the open item is closed. If nothing changes, they still differ or the provider could not be read; you can ask again.';

/** Reads the provider's record of a charge again whose amount differed (G-COM-005-9; test money only). */
export function CheckChargeForm({
  context,
  payment,
  charged,
}: {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
  readonly charged: NonNullable<StaffPaymentResponse['capture']>;
}) {
  const reason = useReason(`${paymentScope(payment.id)}:check-charge`);
  const shown = amountText(charged.amount);
  return (
    <PaymentCommand
      context={context}
      id="payment-check-charge"
      reportAs="check_charge"
      title="Read the charge again at the provider"
      statement={`Fixora recorded a charge of ${shown}. This reads the provider’s record of it once more. If it shows ${shown} too, the company’s payout is set up, and the open item about it is closed under your name; a person still sends the payout. If the card fee is as large as the company’s share, no payout is set up and a new item says so. If it shows another amount, no payout is set up. ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() => checkCaptureAgain(context.deps, payment.id, payment.version, reason.toSend)}
      onOk={() => {
        reason.set('');
        return CHECK_ASKED;
      }}
    >
      <p>
        The payout to the company is missing. If the provider showed another amount, look at the
        charge there first: this helps only once it shows {shown}.
      </p>
      <ReasonField id="payment-check-charge" reason={reason} />
    </PaymentCommand>
  );
}
