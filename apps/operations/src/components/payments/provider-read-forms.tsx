'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import type { PaymentIntent } from '../../lib/payments/offer';
import { paymentScope, reconcilePayment } from '../../lib/payments/payment-api';
import type { ProviderRead } from '../../lib/payments/read-offer';
import { when } from '../review/labels';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  confirmed,
  useExceptionReport,
  useReason,
} from './payment-forms';

/**
 * The two steps for a request that ended without a result, the same for a refund, a charge and a hold
 * (FIX-OPSW-008): read it at the provider, then confirm exactly the read that is shown, each with a
 * reason. The caller gives the words; what is sent, and what is said about it, is here once.
 */
interface StepProps {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
  readonly request: PaymentIntent;
  readonly id: string;
  readonly testId: string;
  /** The closed action name reported; never an id. */
  readonly reportAs: string;
  readonly title: string;
}

export function CheckAtProviderForm({
  context,
  payment,
  request,
  id,
  testId,
  reportAs,
  title,
  about,
  next,
  found,
}: StepProps & {
  /** Completes "This asks the provider ...". */
  readonly about: string;
  /** What follows when the provider settles it. */
  readonly next: string;
  /** What the latest read found; `undefined` when nobody asked. */
  readonly found: string | undefined;
}) {
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const read = request.provider_read;
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs={reportAs}
      title={title}
      statement={`This asks the provider ${about}. It is a question only: nothing is sent again. ${MOVES_NO_MONEY} ${next} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() =>
        reconcilePayment(
          context.deps,
          payment.id,
          payment.version,
          request.operation_id,
          'READ',
          reason.toSend,
        )
      }
      onOk={() => {
        reason.set('');
        return 'The provider was asked. This page shows what it said, with the time.';
      }}
    >
      <p data-testid={testId}>
        {read === null || found === undefined
          ? 'No staff member has asked the provider about it yet.'
          : `Asked ${when(read.read_at)}. ${found}.`}
      </p>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** Said before the click: the server refuses this person, whatever the read shows. */
const SECOND_PERSON =
  'If you closed an item about two answers that disagree on this request, another staff member must confirm it.';

/** Confirms the read that is shown, by naming it: a read made since is never confirmed unseen. */
export function ConfirmReadForm({
  context,
  payment,
  request,
  read,
  id,
  testId,
  reportAs,
  title,
  found,
  effect,
  valid = true,
  applied,
}: StepProps & {
  readonly read: ProviderRead;
  readonly found: string;
  /** What confirming records and closes. */
  readonly effect: string;
  readonly valid?: boolean;
  /** The message once it is applied, where the ordinary one does not fit. */
  readonly applied?: string;
}) {
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const settled = useExceptionReport();
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs={reportAs}
      title={title}
      statement={`${found} ${effect} It sends nothing to the provider. It cannot be undone. ${SECOND_PERSON} ${NEEDS_SIGN_IN}`}
      valid={reason.valid && valid}
      send={() =>
        reconcilePayment(
          context.deps,
          payment.id,
          payment.version,
          request.operation_id,
          'CONFIRM',
          reason.toSend,
          read.id,
        )
      }
      onOk={(data) => {
        reason.set('');
        if (data.result !== 'APPLIED') return confirmed(data.result);
        settled();
        return applied ?? confirmed(data.result);
      }}
    >
      <p data-testid={testId}>{found}</p>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}
