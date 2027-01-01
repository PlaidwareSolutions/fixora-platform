'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { latestHold } from '../../lib/payments/charge-again';
import { formatAmount, readAmount } from '../../lib/payments/money';
import type { PaymentIntent } from '../../lib/payments/offer';
import { paymentScope, retryDeclinedCapture } from '../../lib/payments/payment-api';
import { when } from '../review/labels';
import {
  ASKED,
  NEEDS_SIGN_IN,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  useReason,
} from './payment-forms';

/** Charges the card again after a charge the provider did not make (FIX-COM-005; test money only). */
export function ChargeAgainForm({
  context,
  payment,
  earlier,
}: {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
  readonly earlier: PaymentIntent;
}) {
  const reason = useReason(`${paymentScope(payment.id)}:charge-again`);
  const amount = readAmount(latestHold(payment)?.amount);
  if (amount === undefined) {
    return (
      <p data-testid="charge-again-unreadable">
        The amount held on the card cannot be read, so the card cannot be charged again from this
        page.
      </p>
    );
  }
  const shown = formatAmount(amount);
  const { status } = earlier.provider_answer;
  const said =
    status === 'DECLINED'
      ? 'The provider declined the charge'
      : status === 'NOT_ASKED'
        ? 'Fixora held back and never sent the charge'
        : 'The provider did not take the charge';
  return (
    <PaymentCommand
      context={context}
      id="payment-charge-again"
      reportAs="charge_again"
      title={`Charge ${shown} again`}
      statement={`This is a new request to charge the customer’s same card ${shown}, exactly the amount of the latest hold. The server refuses it unless it is certain that no earlier charge took the money. Your request also closes the open item about the earlier charge, under your name. ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() => retryDeclinedCapture(context.deps, payment.id, payment.version, reason.toSend)}
      onOk={() => {
        reason.set('');
        return ASKED;
      }}
    >
      <p data-testid="charge-not-made">
        {said} of {when(earlier.asked_at)}. Fixora does not try again by itself.
      </p>
      {payment.reported_charge?.shown === 'CHARGED' ? (
        <p data-testid="charge-again-shown">
          The latest check with the provider showed a charge of this card, so the server refuses
          another one. Confirm what that check showed first.
        </p>
      ) : null}
      <ReasonField id="payment-charge-again" reason={reason} />
    </PaymentCommand>
  );
}
