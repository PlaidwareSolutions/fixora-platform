'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { askInWords } from '../../lib/payments/ask-words';
import { latestHold } from '../../lib/payments/charge-again';
import {
  COMMAND_LABEL,
  disputeCloseEffect,
  beforeClosing,
  itemText,
} from '../../lib/payments/labels';
import { amountText, formatAmount, readAmount, readTypedAmount } from '../../lib/payments/money';
import { newHoldItem } from '../../lib/payments/new-hold';
import {
  type CallAction,
  type PaymentItem,
  type ProviderRequest,
  kindOf,
} from '../../lib/payments/offer';
import {
  type Asker,
  askRefundAgain,
  capturePayment,
  closeItem,
  paymentScope,
  reconcilePayment,
  refundPayment,
} from '../../lib/payments/payment-api';
import { customerRecordItem } from '../../lib/payments/lost-records';
import { openRefundInWords, readInWords } from '../../lib/payments/read-offer';
import { alreadyListed, refundItemText, settleFirst } from '../../lib/payments/refund-offer';
import type { HeldRefund } from '../../lib/payments/release-keys';
import { useDraft } from '../../lib/review/use-draft';
import { CheckedField } from '../checked-field';
import { shortRef, when } from '../review/labels';
import {
  ANSWER_UNREADABLE,
  ASKED,
  KEPT_UNTIL_SIGN_OUT,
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
import { olderRead, useAskedRead } from './provider-read-forms';
import { SettleOutside } from './settle-outside';

/**
 * The commands of a payment (FIX-OPSW-008 D-4 to D-6). Each is one server command; none names a state,
 * and each says its amount and effect before it is confirmed.
 */

interface FormProps {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
}

export function CaptureForm({ context, payment }: FormProps) {
  const reason = useReason(`${paymentScope(payment.id)}:capture`);
  const amount = readAmount(latestHold(payment)?.amount);
  if (amount === undefined) {
    return (
      <p data-testid="capture-unreadable">
        The amount held on the card cannot be read, so the card cannot be charged from this page.
      </p>
    );
  }
  const shown = formatAmount(amount);
  return (
    <PaymentCommand
      context={context}
      id="payment-capture"
      reportAs="capture"
      title={`Charge ${shown}`}
      statement={`This asks the provider to charge the customer’s card ${shown}, exactly the amount of the latest hold. The server checks it against the approved price and refuses any difference. A charge is made once; giving money back is a separate refund. ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() => capturePayment(context.deps, payment.id, payment.version, reason.toSend)}
      onOk={() => {
        reason.set('');
        return ASKED;
      }}
    >
      <ReasonField id="payment-capture" reason={reason} />
    </PaymentCommand>
  );
}

/** What was typed for a refund, shared by the form and the request that is asked again. */
function useRefundDraft(paymentId: string) {
  const scope = `${paymentScope(paymentId)}:refund`;
  const reason = useReason(scope);
  const [typed, setTyped] = useDraft(`${scope}:amount`);
  const forget = (): void => {
    setTyped('');
    reason.set('');
  };
  return { reason, typed, setTyped, forget };
}

/**
 * The same refund again (D-15). No read settles a request whose answer was lost: a refund on the
 * record names no request code, so two refunds of one amount cannot be told apart. Only the server's
 * answer to the same request does.
 */
export function RefundAgainForm({
  context,
  payment,
  asker,
  held,
}: FormProps & { readonly asker: Asker; readonly held: HeldRefund }) {
  const { forget } = useRefundDraft(payment.id);
  const shown = amountText(held.amount);
  return (
    <PaymentCommand
      context={context}
      id="payment-refund-again"
      reportAs="ask_refund_again"
      title={`Ask again to refund ${shown}`}
      statement={`This sends your same request again: ${shown} back to the customer’s card. The server knows it is the same request, so the refund is never made twice. ${NEEDS_SIGN_IN}`}
      valid={readAmount(held.amount) !== undefined}
      send={() => askRefundAgain(context.deps, asker, payment.id, held)}
      onOk={() => {
        forget();
        return ASKED;
      }}
    >
      <p data-testid="kept-refund">
        Your request to refund {shown} has no answer yet. This page cannot tell whether a refund
        listed on it is yours, so no new refund can be written here until the server answers this
        one.
      </p>
      <p data-testid="kept-warning">{KEPT_UNTIL_SIGN_OUT}</p>
      <p>
        Your reason: <span data-testid="kept-reason">{held.reason}</span>
      </p>
    </PaymentCommand>
  );
}

export function RefundForm({ context, payment, asker }: FormProps & { readonly asker: Asker }) {
  const { reason, typed, setTyped, forget } = useRefundDraft(payment.id);
  const amount = readTypedAmount(typed, payment.currency);
  const shown = amount === undefined ? undefined : formatAmount(amount);
  const first = settleFirst(payment);
  if (first !== undefined) {
    return <p data-testid="payment-refund-waits">A new refund cannot be asked for yet. {first}</p>;
  }
  return (
    <PaymentCommand
      context={context}
      id="payment-refund"
      reportAs="refund"
      title="Refund the customer"
      statement={`This asks the provider to send ${shown ?? 'nothing'} back to the customer’s card. The server refuses more than can still be refunded. A refund cannot be taken back, and a payment with a refund stops its payout.${alreadyListed(payment)} ${NEEDS_SIGN_IN}`}
      valid={amount !== undefined && reason.valid}
      send={() =>
        amount === undefined
          ? Promise.resolve({
              ok: false as const,
              refusal: {
                id: 'invalid',
                effect: 'keep' as const,
                reference: '',
                settled: true,
              },
            })
          : refundPayment(context.deps, asker, payment.id, payment.version, amount, reason.toSend)
      }
      onOk={() => {
        forget();
        return ASKED;
      }}
    >
      <CheckedField
        id="payment-refund-amount"
        label={`Amount to refund (${payment.currency})`}
        value={typed}
        invalid={typed !== '' && amount === undefined}
        error="Write an amount above zero with digits and one point, for example 50.00. No comma and no currency sign."
        hint={shown === undefined ? 'For example 50.00' : `You are asking to refund ${shown}.`}
        onChange={setTyped}
      />
      <ReasonField id="payment-refund" reason={reason} />
    </PaymentCommand>
  );
}

/** What the provider answered, for the statement of a confirmation; undefined when it is unreadable. */
function answerInWords(intent: ProviderRequest): string | undefined {
  const { provider_answer: answer } = intent;
  const asked = `the request to ${COMMAND_LABEL[kindOf(intent)]} ${amountText(intent.amount)}`;
  if (answer.status === 'DECLINED') return `The provider DECLINED ${asked}.`;
  if (answer.status !== 'CONFIRMED') return undefined;
  if (answer.amount === null) return `The provider confirmed ${asked}, and stated no amount.`;
  const amount = readAmount(answer.amount);
  return amount === undefined
    ? undefined
    : `The provider confirmed ${asked}, with the amount ${formatAmount(amount)}.`;
}

export function CallForm({
  context,
  payment,
  intent,
  action,
}: FormProps & { readonly intent: ProviderRequest; readonly action: CallAction }) {
  const id = `${action}-${intent.operation_id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const settled = useExceptionReport();
  const asked = `${COMMAND_LABEL[kindOf(intent)]} ${amountText(intent.amount)}`;
  const found = answerInWords(intent);
  const read = readInWords(intent) ?? openRefundInWords(intent);
  const confirm = action === 'confirm';
  const ask = askInWords(intent, when);
  const question = useAskedRead(payment, intent);
  // a refund sent once more is told apart from one a colleague made meanwhile, as a new one is
  const refund = payment.refunds.find((r) => r.id === intent.refund_id);
  const listed = ask.movesMoney && refund !== undefined ? alreadyListed(payment, refund) : '';
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs={confirm ? 'confirm_answer' : 'ask_provider'}
      title={confirm ? `Confirm the provider’s answer: ${asked}` : ask.title}
      statement={
        confirm
          ? `${found ?? ANSWER_UNREADABLE} Confirming records it on this payment under your name, as the provider stated it. It sends nothing to the provider. ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`
          : `${ask.statement}${listed} ${ask.movesMoney ? '' : `${MOVES_NO_MONEY} `}${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`
      }
      valid={reason.valid && (!confirm || found !== undefined)}
      send={() =>
        reconcilePayment(
          context.deps,
          payment.id,
          payment.version,
          intent.operation_id,
          confirm ? 'CONFIRM' : ask.action,
          reason.toSend,
        )
      }
      onOk={(data) => {
        reason.set('');
        if (confirm && data.result === 'APPLIED') settled();
        // only then can the provider's record be read; every other answer is dealt with as it is
        if (!confirm && ['UNKNOWN', 'PENDING'].includes(intent.provider_answer.status)) {
          question.asked();
        }
        return confirm ? confirmed(data.result) : ASKED;
      }}
    >
      {confirm ? <p data-testid="provider-found">{found ?? ANSWER_UNREADABLE}</p> : null}
      {!confirm && intent.provider_read !== null && read !== undefined ? (
        <p data-testid="provider-read">
          {question.waits
            ? olderRead(intent.provider_read.read_at, read)
            : `Asked ${when(intent.provider_read.read_at)}. ${read}.`}
        </p>
      ) : null}
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

export function CloseItemForm({
  context,
  payment,
  item,
}: FormProps & { readonly item: PaymentItem }) {
  const id = `close-${item.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}`);
  const settled = useExceptionReport();
  const special =
    customerRecordItem(item) ?? refundItemText(payment, item) ?? newHoldItem(payment, item);
  const text = special ?? itemText(payment, item);
  const before = special?.before ?? beforeClosing(item, false, text);
  if (item.outside !== undefined) {
    return (
      <SettleOutside
        context={context}
        item={{ ...item, outside: item.outside }}
        scope={paymentScope(payment.id)}
        label={text.label}
      >
        <p>
          Item {shortRef(item.id)}, opened {when(item.detected_at)}.
        </p>
        <p>{before}</p>
      </SettleOutside>
    );
  }
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="close_item"
      title={`Close the item: ${text.label}`}
      review={`Review and confirm: Close item ${shortRef(item.id)}`}
      statement={`${before} ${text.dispute ? `${disputeCloseEffect(payment)} ` : ''}This closes the item under your name and cannot be undone. It changes nothing at the provider. ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() => closeItem(context.deps, payment.id, item.id, item.version, reason.toSend)}
      onOk={() => {
        reason.set('');
        settled();
        return 'The item is closed.';
      }}
    >
      <p>
        Item {shortRef(item.id)}, opened {when(item.detected_at)}.
      </p>
      <p>{before}</p>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}
