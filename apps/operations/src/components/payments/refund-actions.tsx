'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { useServices } from '../../lib/app-context';
import { amountText, readAmount } from '../../lib/payments/money';
import type { PaymentIntent } from '../../lib/payments/offer';
import {
  paymentScope,
  reconcilePayment,
  sendRefundAgain,
  withdrawRefund,
} from '../../lib/payments/payment-api';
import type { Refund, RefundOffer } from '../../lib/payments/refund-offer';
import { when } from '../review/labels';
import {
  ASKED,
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
 * The commands of a refund that did not go through (FIX-OPSW-008, the refund buttons): send it again,
 * withdraw it, check it with the provider, and record that it was paid. Each says which refund it is
 * about, its amount and its effect before it is confirmed.
 */

interface RefundProps {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
  readonly refund: Refund;
}

const nameOf = (refund: Refund): string =>
  `${amountText(refund.amount)}, asked for ${when(refund.requested_at)}`;

/** A press is never kept over a reload: the first one ends this refund, so a second is refused. */
function SendAgainForm({ context, payment, refund }: RefundProps) {
  const id = `refund-send-again-${refund.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const shown = amountText(refund.amount);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="send_refund_again"
      title={`Send the declined refund again: ${shown}`}
      statement={`The provider declined the refund of ${nameOf(refund)}. This makes a new refund of exactly ${shown} to the customer’s card, and the declined one no longer counts. A refund cannot be taken back. The server refuses it if anything says that the first one was paid. ${NEEDS_SIGN_IN}`}
      valid={reason.valid && readAmount(refund.amount) !== undefined}
      send={() =>
        sendRefundAgain(context.deps, payment.id, refund.id, payment.version, reason.toSend)
      }
      onOk={() => {
        reason.set('');
        return ASKED;
      }}
    >
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

function WithdrawForm({ context, payment, refund }: RefundProps) {
  const id = `refund-withdraw-${refund.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const settled = useExceptionReport();
  const shown = amountText(refund.amount);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="withdraw_refund"
      title={`Withdraw the refund that was never sent: ${shown}`}
      statement={`Fixora never sent the refund of ${nameOf(refund)}. This withdraws it: the customer does not get this ${shown}, it no longer counts, and its open item is closed. The provider is not asked. It cannot be undone, but a new refund can be made. ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() =>
        withdrawRefund(context.deps, payment.id, refund.id, payment.version, reason.toSend)
      }
      onOk={() => {
        reason.set('');
        settled();
        return 'The refund is withdrawn. Nothing was sent to the provider.';
      }}
    >
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

const FOUND: Readonly<Record<NonNullable<PaymentIntent['provider_read']>['found'], string>> =
  Object.freeze({
    SUCCEEDED: 'The provider showed it as paid',
    DECLINED: 'The provider showed it as declined',
    NOTHING: 'The provider gave no clear answer about it',
  });

/** The answer to the request says nothing of the finding: the provider is read after it. */
export const READ_ASKED =
  'Asked. The result is not known yet: press Refresh in a moment. No answer still? Look again, or ask again.';

/**
 * What was on the page when this person asked: a read's id, `none`, or `undefined` when they did not
 * ask. Until another read is shown, the older one is said to be older and is not confirmed. There is no
 * timer (OD-W8-20): Refresh brings the new one. Kept in memory only, like what is typed.
 */
const NO_READ = 'none';
const askedScope = (payment: StaffPaymentResponse, request: PaymentIntent): string =>
  `${paymentScope(payment.id)}:read-asked:${request.operation_id}`;
const shownRead = (request: PaymentIntent): string => request.provider_read?.id ?? NO_READ;

function useWaitsForRead(payment: StaffPaymentResponse, request: PaymentIntent): boolean {
  const { drafts } = useServices();
  return drafts.get(askedScope(payment, request)) === shownRead(request);
}

function CheckForm({
  context,
  payment,
  refund,
  request,
}: RefundProps & { readonly request: PaymentIntent }) {
  const id = `refund-check-${refund.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const { drafts } = useServices();
  const waits = useWaitsForRead(payment, request);
  const read = request.provider_read;
  const older = read === null ? undefined : `${when(read.read_at)}. ${FOUND[read.found]}.`;
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="check_refund"
      title={`Check with the provider: refund of ${amountText(refund.amount)}`}
      statement={`This asks the provider what became of the refund of ${nameOf(refund)}. It is a question only: nothing is sent again. ${MOVES_NO_MONEY} If the provider shows it as paid, a person confirms that next. ${NEEDS_SIGN_IN}`}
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
        drafts.set(askedScope(payment, request), shownRead(request));
        return READ_ASKED;
      }}
    >
      <p data-testid={`refund-read-${refund.id}`}>
        {waits
          ? `You asked the provider, and its new answer is not here yet. Press Refresh.${older === undefined ? '' : ` This is the older answer, from ${older}`}`
          : older === undefined
            ? 'No staff member has asked the provider about it yet.'
            : `Asked ${older}`}
      </p>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/**
 * The amount is the request's own: the server records a read as paid only when the provider shows
 * exactly that amount, so nothing here was typed for this step.
 */
function ConfirmPaidForm({
  context,
  payment,
  refund,
  request,
  read,
}: RefundProps & {
  readonly request: PaymentIntent;
  readonly read: NonNullable<PaymentIntent['provider_read']>;
}) {
  const id = `refund-confirm-${refund.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const settled = useExceptionReport();
  // a newer read was asked for: this one is not confirmed any more
  if (useWaitsForRead(payment, request)) return null;
  const shown = amountText(request.amount);
  const found = `Asked ${when(read.read_at)}, the provider showed this refund as paid, with exactly ${shown}.`;
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="confirm_refund_paid"
      title={`Confirm that the refund was paid: ${shown}`}
      statement={`${found} Confirming records the refund of ${nameOf(refund)} as paid under your name, and closes the open items about it. It sends nothing to the provider. It cannot be undone. ${NEEDS_SIGN_IN}`}
      valid={reason.valid && readAmount(request.amount) !== undefined}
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
        if (data.result === 'APPLIED') settled();
        return confirmed(data.result);
      }}
    >
      <p data-testid={`refund-found-${refund.id}`}>{found}</p>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** What one refund offers to this person; a permission that is missing takes its buttons away. */
export function RefundActions({
  offer,
  mayRefund,
  mayReconcile,
  ...props
}: RefundProps & {
  readonly offer: RefundOffer;
  readonly mayRefund: boolean;
  readonly mayReconcile: boolean;
}) {
  if (offer.request === undefined) return null;
  const { request, again, withdraw, check, confirm } = offer;
  return (
    <>
      {mayReconcile && confirm !== undefined ? (
        <ConfirmPaidForm key={confirm.id} {...props} request={request} read={confirm} />
      ) : null}
      {mayReconcile && check ? <CheckForm {...props} request={request} /> : null}
      {mayRefund && again ? <SendAgainForm {...props} /> : null}
      {mayRefund && withdraw ? <WithdrawForm {...props} /> : null}
    </>
  );
}
