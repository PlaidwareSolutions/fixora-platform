'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { type FoundRefund, canRecordFound } from '../../lib/payments/found-refund';
import { amountText, readAmount } from '../../lib/payments/money';
import { paymentScope, reconcilePayment } from '../../lib/payments/payment-api';
import { settleFirst } from '../../lib/payments/refund-offer';
import { when } from '../review/labels';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  NOT_FOR_PARTIES,
  NeedsAnotherPerson,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  confirmed,
  useReason,
} from './payment-forms';

/**
 * Refunds that the provider's list shows and that Fixora never asked for (FIX-COM-005 box 4). The button is shown
 * to everybody: the server refuses whoever asked for the list. Nobody can tell from the provider who made such a
 * refund, so the text asks that person not to confirm it.
 */
interface Props {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
  readonly found: FoundRefund;
}

export function FoundRefundActions(props: Props) {
  const { payment, found } = props;
  // the server refuses it as well (`OUTSIDE_RECORD_WAITING`): both may be the same money
  const first = settleFirst(payment);
  if (canRecordFound(payment) && first !== undefined) {
    return (
      <p data-testid={`found-refund-waits-${found.id}`}>
        The provider shows a refund of {amountText(found.amount)} that Fixora never asked for. It
        can be recorded later. {first}
      </p>
    );
  }
  if (canRecordFound(payment)) return <RecordFoundRefundForm {...props} />;
  return (
    <p data-testid={`found-refund-waits-${found.id}`}>
      The provider shows a refund of {amountText(found.amount)} that Fixora never asked for. It
      cannot be recorded while the payment is in this state. Tell the commerce lead.
    </p>
  );
}

function RecordFoundRefundForm({ context, payment, found }: Props) {
  const id = `found-refund-${found.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const shown = amountText(found.amount);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="record_found_refund"
      title={`Record a refund that Fixora never asked for: ${shown}`}
      statement={`Asked ${when(found.read_at)}, the provider showed a refund of ${shown} that belongs to no request of Fixora. This records it as given back to the customer under your name, so ${shown} less can be refunded after this. If an earlier refund of this payment is still owed, this one can count in its place. Another staff member than the one who asked the provider must confirm it. Fixora cannot know who made this refund at the provider: if it was you, leave this to a colleague. ${MOVES_NO_MONEY} It cannot be undone. ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`}
      valid={reason.valid && readAmount(found.amount) !== undefined}
      send={() =>
        reconcilePayment(
          context.deps,
          payment.id,
          payment.version,
          found.operation_id,
          'RECORD_FOUND_REFUND',
          reason.toSend,
          found.id,
        )
      }
      onOk={(data) => {
        reason.set('');
        return data.result === 'APPLIED'
          ? `The refund of ${shown} is recorded. Check all refunds of this payment with the provider before a further one.`
          : confirmed(data.result);
      }}
    >
      <p data-testid={`found-refund-shown-${found.id}`}>
        The provider showed a refund of {shown} that Fixora never asked for. It may have been made
        by hand at the provider. Compare it there before you confirm.
      </p>
      <NeedsAnotherPerson who="Whoever asked the provider" />
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}
