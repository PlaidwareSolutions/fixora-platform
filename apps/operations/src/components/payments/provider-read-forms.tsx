'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { useServices } from '../../lib/app-context';
import type { ProviderRequest } from '../../lib/payments/offer';
import { paymentScope, reconcilePayment } from '../../lib/payments/payment-api';
import type { ProviderRead } from '../../lib/payments/read-offer';
import { when } from '../review/labels';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  NeedsAnotherPerson,
  NOT_FOR_PARTIES,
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
  readonly request: ProviderRequest;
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
  const question = useAskedRead(payment, request);
  const read = request.provider_read;
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs={reportAs}
      title={title}
      statement={`This asks the provider ${about}. It is a question only: nothing is sent again. ${MOVES_NO_MONEY} ${next} ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`}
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
        question.asked();
        return READ_ASKED;
      }}
    >
      <p data-testid={testId}>
        {question.waits
          ? olderRead(read?.read_at, found)
          : read === null || found === undefined
            ? 'No staff member has asked the provider about it yet.'
            : `Asked ${when(read.read_at)}. ${found}.`}
      </p>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** The answer to the request says nothing of the finding: the provider is read after it. */
export const READ_ASKED =
  'Asked. The result is not known yet: press Refresh in a moment. No answer still? Look again, or ask again.';

/**
 * What was on the page when this person asked: a read's id, `none`, or `undefined` when they did not
 * ask. Until another read is shown, the older one is said to be older and is not confirmed. There is no
 * timer (OD-W8-20): Refresh brings the new one. Kept in memory only, like what is typed.
 */
const NO_READ = 'none';
const askedScope = (payment: StaffPaymentResponse, request: ProviderRequest): string =>
  `${paymentScope(payment.id)}:read-asked:${request.operation_id}`;
const shownRead = (request: ProviderRequest): string => request.provider_read?.id ?? NO_READ;

/** `waits`: this person asked, and the read that is shown is still the one from before. */
export function useAskedRead(
  payment: StaffPaymentResponse,
  request: ProviderRequest,
): { readonly waits: boolean; readonly asked: () => void } {
  const { drafts } = useServices();
  const scope = askedScope(payment, request);
  return {
    waits: drafts.get(scope) === shownRead(request),
    asked: () => {
      drafts.set(scope, shownRead(request));
    },
  };
}

/** Said while the new answer is awaited; the older read, if there is one, is named as older. */
export const olderRead = (readAt: string | undefined, found: string | undefined): string =>
  `You asked the provider, and its new answer is not here yet. Press Refresh.${readAt === undefined || found === undefined ? '' : ` This is the older answer, from ${when(readAt)}. ${found}.`}`;

/**
 * Said before the click: the server refuses this person, whatever the read shows. For a charge it looks
 * at every request to charge the payment.
 */
const SECOND_PERSON =
  'If you closed an item about two answers that disagree on this refund, this hold or any charge of this payment, another staff member must confirm it.';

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
  byAnotherPerson = false,
}: StepProps & {
  readonly read: ProviderRead;
  readonly found: string;
  /** What confirming records and closes. */
  readonly effect: string;
  readonly valid?: boolean;
  /** The message once it is applied, where the ordinary one does not fit. */
  readonly applied?: string;
  /** The server refuses it from whoever asked the provider: said to everybody, and the button stays. */
  readonly byAnotherPerson?: boolean;
}) {
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const settled = useExceptionReport();
  // a newer read was asked for: this one is not confirmed any more
  if (useAskedRead(payment, request).waits) return null;
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs={reportAs}
      title={title}
      statement={`${found} ${effect} It sends nothing to the provider. It cannot be undone. ${NOT_FOR_PARTIES} ${SECOND_PERSON} ${NEEDS_SIGN_IN}`}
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
      {byAnotherPerson ? <NeedsAnotherPerson who="Whoever asked the provider" /> : null}
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}
