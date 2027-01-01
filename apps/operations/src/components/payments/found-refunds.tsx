'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import {
  type FailedFoundRefund,
  type FoundRefund,
  canRecordFound,
  failedFoundRefundsOf,
} from '../../lib/payments/found-refund';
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
import { APPROVED_WAY } from './refund-outside';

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
  if (failedFoundRefundsOf(payment).length > 0) {
    return (
      <p data-testid={`found-refund-later-${found.id}`}>
        The provider also shows a refund of {amountText(found.amount)} that Fixora never asked for.
        It may have been made in place of the one that failed. First take back the record of the one
        that failed, above. Then this one can be recorded here.
      </p>
    );
  }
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

/**
 * One that was recorded that way and that the newest look at the list shows as failed (G-COM-005-42). The button is
 * shown to everybody: the server refuses whoever looked and whoever recorded it.
 */
export function TakeBackFoundRefundForm({
  context,
  payment,
  failed: { look, amount },
}: {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
  readonly failed: FailedFoundRefund;
}) {
  const id = `failed-found-refund-${look.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const recorded = amountText(amount);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="take_back_found_refund"
      title={`Take back the record of a refund that failed: ${recorded}`}
      statement={`Asked ${when(look.read_at)}, the provider showed the refund of ${recorded} as failed. Fixora never asked for it, but it is recorded as given back. This takes that record back under your name: ${recorded} counts as not refunded, and a refund that it stood in for is owed to the customer again. Another staff member than the one who asked the provider and the one who recorded the refund must confirm it. ${MOVES_NO_MONEY} It cannot be undone. ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`}
      valid={reason.valid && readAmount(amount) !== undefined}
      send={() =>
        reconcilePayment(
          context.deps,
          payment.id,
          payment.version,
          look.operation_id,
          'TAKE_BACK_FOUND_REFUND',
          reason.toSend,
          look.id,
        )
      }
      onOk={(data) => {
        reason.set('');
        return data.result === 'APPLIED'
          ? `The record of ${recorded} is taken back. Check all refunds of this payment with the provider again; then the item can be closed. The card provider may refuse every later refund of this charge. If it does, do not ask again: give the money back ${APPROVED_WAY}, and write that down at the refund that is owed.`
          : confirmed(data.result);
      }}
    >
      <p data-testid={`failed-found-refund-shown-${look.id}`}>
        The provider shows the refund of {recorded} as failed, so the customer did not get that
        money. Compare it there before you confirm.
      </p>
      <NeedsAnotherPerson who="Whoever asked the provider or recorded this refund" />
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}
