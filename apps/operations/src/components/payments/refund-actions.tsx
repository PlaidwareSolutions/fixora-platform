'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { amountText, isSameAmount, readAmount } from '../../lib/payments/money';
import type { PaymentIntent } from '../../lib/payments/offer';
import {
  paymentScope,
  reconcilePayment,
  sendRefundAgain,
  withdrawRefund,
} from '../../lib/payments/payment-api';
import type { ProviderRead } from '../../lib/payments/read-offer';
import {
  type Refund,
  type RefundOffer,
  type ShownFailed,
  type ShownPaid,
  alreadyListed,
  settleFirst,
} from '../../lib/payments/refund-offer';
import { useShell } from '../../lib/shell-context';
import { when } from '../review/labels';
import {
  ASKED,
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  useExceptionReport,
  useReason,
} from './payment-forms';
import {
  CheckAtProviderForm,
  ConfirmReadForm,
  READ_ASKED,
  useAskedRead,
} from './provider-read-forms';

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
function SendAgainForm({
  context,
  payment,
  refund,
  request,
}: RefundProps & { readonly request: PaymentIntent }) {
  const id = `refund-send-again-${refund.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const shown = amountText(refund.amount);
  const declined = request.provider_answer.status === 'DECLINED';
  const first = settleFirst(payment);
  if (first !== undefined) {
    return (
      <p data-testid={`${id}-waits`}>
        The refund of {nameOf(refund)} cannot be sent again yet. {first}
      </p>
    );
  }
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="send_refund_again"
      title={
        declined
          ? `Send the declined refund again: ${shown}`
          : `Send the refund that the provider did not take again: ${shown}`
      }
      statement={`The provider ${declined ? 'declined' : 'did not take'} the refund of ${nameOf(refund)}. This makes a new refund of exactly ${shown} to the customer’s card, and the first one no longer counts. A refund cannot be taken back. Check the first one with the provider before this: the server refuses a new refund until that check shows that nothing was paid.${alreadyListed(payment, refund)} ${NEEDS_SIGN_IN}`}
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

const FOUND: Readonly<Record<ProviderRead['found'], string>> = Object.freeze({
  SUCCEEDED: 'The provider showed it as paid',
  DECLINED: 'The provider showed it as declined',
  NOTHING: 'The provider gave no clear answer about it',
});

function CheckForm({
  context,
  payment,
  refund,
  request,
}: RefundProps & { readonly request: PaymentIntent }) {
  const read = request.provider_read;
  return (
    <CheckAtProviderForm
      context={context}
      payment={payment}
      request={request}
      id={`refund-check-${refund.id}`}
      testId={`refund-read-${refund.id}`}
      reportAs="check_refund"
      title={`Check with the provider: refund of ${amountText(refund.amount)}`}
      about={`what became of the refund of ${nameOf(refund)}`}
      next={
        refund.in_question === true
          ? 'If the provider shows that it failed, another staff member than you confirms that next.'
          : 'If the provider shows it as paid, a person confirms that next.'
      }
      found={read === null ? undefined : FOUND[read.found]}
    />
  );
}

/**
 * The amount is the one the provider shows, never one that somebody typed. With another amount than asked, or
 * when something said otherwise about this refund, whoever asked the provider is told that a colleague confirms.
 */
function ConfirmPaidForm({
  context,
  payment,
  refund,
  request,
  paid,
}: RefundProps & { readonly request: PaymentIntent; readonly paid: ShownPaid }) {
  const { userId } = useShell();
  const { waits } = useAskedRead(payment, request);
  const shown = amountText(paid.amount);
  const asked = amountText(request.amount);
  const differs = !isSameAmount(paid.amount, request.amount);
  const what = differs
    ? `showed this refund as paid, but with ${shown} and not the ${asked} that Fixora asked for`
    : `showed this refund as paid, with exactly ${shown}`;
  // a newer answer was asked for: this one is not confirmed any more
  if (waits) return null;
  if (paid.needsTwo && userId !== undefined && paid.readByUserId === userId) {
    return (
      <p data-testid={`refund-second-person-${refund.id}`}>
        You asked the provider, and it {what}. Another staff member must confirm that.
      </p>
    );
  }
  const rest = differs
    ? ` It then counts as a refund of ${shown}. If the customer should get another amount in total, ask for a further refund after this.`
    : '';
  return (
    <ConfirmReadForm
      context={context}
      payment={payment}
      request={request}
      read={paid.read}
      id={`refund-confirm-${refund.id}`}
      testId={`refund-found-${refund.id}`}
      reportAs="confirm_refund_paid"
      title={`Confirm that the refund was paid: ${shown}`}
      found={`Asked ${when(paid.read.read_at)}, the provider ${what}.`}
      effect={`Confirming records the refund of ${nameOf(refund)} as paid${differs ? ` with ${shown}` : ''} under your name, and closes the open items about it.${rest}`}
      valid={readAmount(paid.amount) !== undefined}
    />
  );
}

/**
 * It was recorded as paid and failed at the provider afterwards (G-COM-005-37). Whoever asked the provider is told
 * that a colleague confirms it.
 */
function ConfirmFailedForm({
  context,
  payment,
  refund,
  request,
  failed,
}: RefundProps & { readonly request: PaymentIntent; readonly failed: ShownFailed }) {
  const { userId } = useShell();
  const { waits } = useAskedRead(payment, request);
  const shown = amountText(refund.amount);
  if (waits) return null;
  if (userId !== undefined && failed.readByUserId === userId) {
    return (
      <p data-testid={`refund-second-person-${refund.id}`}>
        You asked the provider, and it showed that this refund failed. Another staff member must
        confirm that.
      </p>
    );
  }
  return (
    <ConfirmReadForm
      context={context}
      payment={payment}
      request={request}
      read={failed.read}
      id={`refund-failed-${refund.id}`}
      testId={`refund-found-${refund.id}`}
      reportAs="confirm_refund_failed"
      title={`Confirm that the refund failed: ${shown}`}
      found={`Asked ${when(failed.read.read_at)}, the provider showed that this refund failed after it was recorded as paid.`}
      effect={`Confirming takes back the record of the refund of ${nameOf(refund)} under your name. The customer did not get this ${shown}, so it is owed again, and a refund can be asked for again. Nothing is sent to the card by this.`}
      valid
    />
  );
}

/** The provider answered it with "pending", and its record now shows that it failed (G-COM-002-16). */
function ConfirmNotPaidForm({
  context,
  payment,
  refund,
  request,
  read,
}: RefundProps & { readonly request: PaymentIntent; readonly read: ProviderRead }) {
  const shown = amountText(refund.amount);
  return (
    <ConfirmReadForm
      context={context}
      payment={payment}
      request={request}
      read={read}
      id={`refund-not-paid-${refund.id}`}
      testId={`refund-found-${refund.id}`}
      reportAs="confirm_refund_failed"
      title={`Confirm that the refund failed: ${shown}`}
      found={`Asked ${when(read.read_at)}, the provider showed that this refund failed. The customer did not get the money.`}
      effect={`Confirming ends the request for the refund of ${nameOf(refund)} under your name. The customer still has to get this ${shown}: an open item says so. Nothing is sent to the card by this.`}
      applied={`The refund is recorded as failed. The customer still has to get this ${shown}.`}
      valid
    />
  );
}

/** The refund itself is recorded as paid. What is asked is whether the provider keeps the same refunds as Fixora. */
function RefundListForm({
  context,
  payment,
  refund,
  request,
}: RefundProps & { readonly request: PaymentIntent }) {
  const id = `refund-list-${refund.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="check_refund_list"
      title="Check all refunds of this payment with the provider"
      statement={`The provider’s list of refunds of this payment once did not match the refunds shown here. This asks the provider for the list again. It is a question only: nothing is sent again. ${MOVES_NO_MONEY} If the list matches now, another staff member than you can ask for a further refund. If it still does not match, an item is opened: tell the commerce lead. ${NEEDS_SIGN_IN}`}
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
        return READ_ASKED;
      }}
    >
      <p data-testid={`refund-list-found-${refund.id}`}>
        A further refund of this payment can be made once the list matches and another staff member
        than the one who asks for it has seen that. This stays here until two people have seen it.
      </p>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** What one refund offers to this person; a permission that is missing takes its buttons away. */
export function RefundActions({
  offer,
  mayRefund,
  judged,
  mayReconcile,
  ...props
}: RefundProps & {
  readonly offer: RefundOffer;
  readonly mayRefund: boolean;
  /** This person confirmed that a refund paid nothing, so another one sends the money (OD-COM-002-05). */
  readonly judged: boolean;
  readonly mayReconcile: boolean;
}) {
  if (offer.request === undefined) return null;
  const { request, again, withdraw, check, list, confirm, failed, notPaid } = offer;
  return (
    <>
      {mayReconcile && confirm !== undefined ? (
        <ConfirmPaidForm key={confirm.read.id} {...props} request={request} paid={confirm} />
      ) : null}
      {mayReconcile && failed !== undefined ? (
        <ConfirmFailedForm key={failed.read.id} {...props} request={request} failed={failed} />
      ) : null}
      {mayReconcile && notPaid !== undefined ? (
        <ConfirmNotPaidForm key={notPaid.id} {...props} request={request} read={notPaid} />
      ) : null}
      {mayReconcile && check ? <CheckForm {...props} request={request} /> : null}
      {mayReconcile && list ? <RefundListForm {...props} request={request} /> : null}
      {mayRefund && !judged && again ? <SendAgainForm {...props} request={request} /> : null}
      {mayRefund && withdraw ? <WithdrawForm {...props} /> : null}
    </>
  );
}
