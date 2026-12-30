'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { type NotTaken, notTakenStep, notTakenWords } from '../../lib/payments/not-taken';
import type { PaymentIntent } from '../../lib/payments/offer';
import { isNumberUsed } from '../../lib/payments/read-offer';
import { useShell } from '../../lib/shell-context';
import { paymentScope, reconcilePayment } from '../../lib/payments/payment-api';
import { when } from '../review/labels';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  NOT_FOR_PARTIES,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  confirmed,
  useExceptionReport,
  useReason,
} from './payment-forms';

/**
 * The way out for a request that never arrived (G-COM-002-16): what is known, and for another person than
 * the one who asked the provider, the step that ends it. The question itself is the ordinary one of the
 * request (`CallForm`, or its check once it is closed).
 */
interface Props {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
  readonly intent: PaymentIntent;
  readonly notTaken: NotTaken;
}

export function NotTakenActions(props: Props) {
  const { userId } = useShell();
  const { payment, intent, notTaken } = props;
  const words = notTakenWords(intent, notTaken, when, isNumberUsed(payment, intent));
  const id = intent.operation_id;
  switch (notTakenStep(notTaken, userId)) {
    case 'ASK':
      return <p data-testid={`not-taken-ask-${id}`}>{words.ask}</p>;
    case 'NO_PROOF':
      return <p data-testid={`not-taken-no-proof-${id}`}>{words.noProof}</p>;
    case 'ANOTHER_PERSON':
      return (
        <p data-testid={`not-taken-second-person-${id}`}>
          {words.found} You asked for this answer, so another staff member must confirm it.
        </p>
      );
    case 'CONFIRM':
      return <ConfirmNotTakenForm {...props} />;
  }
}

function ConfirmNotTakenForm({ context, payment, intent, notTaken }: Props) {
  const id = `not-taken-confirm-${intent.operation_id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const settled = useExceptionReport();
  const words = notTakenWords(intent, notTaken, when, isNumberUsed(payment, intent));
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="confirm_not_taken"
      title={words.title}
      statement={`${words.found} ${words.effect} ${MOVES_NO_MONEY} It cannot be undone. ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() =>
        reconcilePayment(
          context.deps,
          payment.id,
          payment.version,
          intent.operation_id,
          'CONFIRM_NOT_TAKEN',
          reason.toSend,
          notTaken.read?.id,
        )
      }
      onOk={(data) => {
        reason.set('');
        if (data.result !== 'APPLIED') return confirmed(data.result);
        settled();
        return words.applied;
      }}
    >
      <p data-testid={`not-taken-found-${intent.operation_id}`}>{words.found}</p>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}
