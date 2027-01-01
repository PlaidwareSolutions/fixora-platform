'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { amountText, isLessThan, isSameAmount, readAmount } from '../../lib/payments/money';
import {
  type ReadOffer,
  isEarlierHold,
  isHoldInDoubt,
  isNumberUsed,
  readInWords,
  reportedInWords,
} from '../../lib/payments/read-offer';
import { when } from '../review/labels';
import type { PaymentContext } from './payment-forms';
import { CheckAtProviderForm, ConfirmReadForm } from './provider-read-forms';

/**
 * A charge that may have been made after all, and a hold made for another amount than asked
 * (FIX-OPSW-008; G-COM-005-12, G-COM-005-15), or a hold that ran out before its charge (G-COM-005-14):
 * read at the provider, then confirmed.
 */
interface ReadProps {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
  readonly offer: ReadOffer;
}

/** The server lets a new card in only then (`ASSIGNMENT_TAKEN_BACK`, `EARLIER_REQUEST_UNDECIDED`). */
const NEW_CARD =
  'The customer can then enter a card again, unless the company no longer has the job or earlier holds of this job still have open items.';

function ChargeActions({ context, payment, offer: { request, check, confirm } }: ReadProps) {
  const shown = amountText(request.amount);
  const same = { context, payment, request };
  const id = request.operation_id;
  return (
    <>
      {confirm?.found !== 'DECLINED' ? null : (
        <ConfirmReadForm
          key={confirm.id}
          {...same}
          read={confirm}
          id={`charge-hold-confirm-${id}`}
          testId={`charge-hold-found-${id}`}
          reportAs="confirm_hold_gone"
          title={`Confirm that the hold is gone: charge of ${shown}`}
          found={`Asked ${when(confirm.read_at)}, the provider showed the hold as cancelled. The card was not charged, and this hold cannot be charged any more.`}
          effect={`Confirming ends this payment without a charge, under your name, and closes the open items about it. ${NEW_CARD}`}
          applied={`The payment has ended without a charge. ${NEW_CARD}`}
        />
      )}
      {confirm?.found !== 'SUCCEEDED' ? null : (
        <ConfirmReadForm
          key={confirm.id}
          {...same}
          read={confirm}
          id={`charge-confirm-${id}`}
          testId={`charge-found-${id}`}
          reportAs="confirm_charge_made"
          title={`Confirm that the card was charged: ${shown}`}
          found={`Asked ${when(confirm.read_at)}, the provider showed the card as charged, with exactly ${shown}.`}
          effect={`Confirming records the charge of ${shown} as made, under your name, and closes the open items about it. The payout to the company can follow from it. If the charge was sent more than once with different Fixora fees, the one that the provider shows is recorded. If it shows none that fits, the server refuses it: ask the provider again, and another staff member confirms the charge then.`}
          // it is recorded with its amount, so an unreadable one is not confirmed here
          valid={readAmount(request.amount) !== undefined}
        />
      )}
      {check ? (
        <CheckAtProviderForm
          {...same}
          id={`charge-check-${id}`}
          testId={`charge-read-${id}`}
          reportAs="check_charge_request"
          title={`Check with the provider: charge of ${shown}`}
          about="whether the card was charged"
          next="If the provider shows the charge as made, or the hold as gone, a person confirms that next."
          found={readInWords(request)}
        />
      ) : null}
    </>
  );
}

const OWED =
  'The charge that was asked for is still owed: an open item says so until somebody tries the charge again.';
/** A new hold in place of an earlier one was made for another amount, and is gone (ADR-0023 RH-14). */
const NEW_HOLD_AGAIN =
  'The payment does not end: the earlier hold was not changed. The approved total is still not covered, so tell the customer to ask for the new hold again on their payment page.';

/** What confirming that the wrong hold is gone does, before and after. */
export const holdGoneWords = ({ replaces_hold }: Pick<ReadOffer['request'], 'replaces_hold'>) =>
  replaces_hold === true
    ? {
        effect: `Confirming records that this new hold is gone, under your name, and closes the open items about it. ${NEW_HOLD_AGAIN}`,
        applied: `That is recorded. ${NEW_HOLD_AGAIN}`,
      }
    : {
        effect: `Confirming ends this payment, under your name, and closes the open items about the hold. ${NEW_CARD}`,
        applied: `The payment has ended. ${NEW_CARD}`,
      };

/**
 * A hold that was answered with "pending" (G-COM-005-44), by what the provider showed of it since. Each is said
 * plainly: it is on the card, it was cancelled, or it was never completed.
 */
export function pendingHoldWords(
  request: ReadOffer['request'],
  shownAs: NonNullable<NonNullable<ReadOffer['confirm']>['hold_shown']>,
  hold: string,
) {
  const isNew = request.replaces_hold === true;
  if (shownAs === 'MADE') {
    const next = isNew
      ? 'Fixora then asks the provider to free the earlier hold.'
      : 'The card can be charged when the work is completed.';
    return {
      title: `Confirm that the hold was made: ${hold}`,
      found: `showed the hold on the card, with exactly ${hold}.`,
      effect: `Confirming records the hold of ${hold}, under your name, and closes the open items about it. Nothing is charged by this. ${next} If the job has ended by now, the hold is freed. The server refuses it when a newer report says something else.`,
      applied: `The hold of ${hold} is recorded. Nothing was charged. ${next}`,
    };
  }
  const why =
    shownAs === 'CANCELED'
      ? 'showed the hold as cancelled.'
      : 'showed that the hold was never completed: a step of the customer or their bank was still missing.';
  const late = 'If the provider reports this hold all the same later, an open item tells staff.';
  return {
    title: `Confirm that there is no hold: asked for as ${hold}`,
    found: `${why} Nothing is held on the card, and nothing was charged.`,
    effect: isNew
      ? `Confirming records that this new hold was not made, under your name, and closes the open items about it. ${NEW_HOLD_AGAIN} ${late}`
      : `Confirming ends this payment without a hold, under your name, and closes the open items about it. ${NEW_CARD} ${late}`,
    applied: isNew ? `That is recorded. ${NEW_HOLD_AGAIN}` : `The payment has ended. ${NEW_CARD}`,
  };
}

function PendingHoldActions({ context, payment, offer: { request, confirm } }: ReadProps) {
  const shownAs = confirm?.hold_shown;
  if (confirm === undefined || shownAs === undefined) return null;
  const words = pendingHoldWords(request, shownAs, amountText(request.amount));
  const id = request.operation_id;
  return (
    <ConfirmReadForm
      key={confirm.id}
      context={context}
      payment={payment}
      request={request}
      read={confirm}
      id={`hold-confirm-${id}`}
      testId={`hold-found-${id}`}
      reportAs={shownAs === 'MADE' ? 'confirm_hold_made' : 'confirm_hold_gone'}
      title={words.title}
      found={`Asked ${when(confirm.read_at)}, the provider ${words.found}`}
      effect={words.effect}
      applied={words.applied}
      // it is recorded with its amount, so an unreadable one is not confirmed here
      valid={shownAs !== 'MADE' || readAmount(request.amount) !== undefined}
    />
  );
}

function HoldActions({ context, payment, offer: { request, check, confirm } }: ReadProps) {
  const shown = amountText(request.amount);
  const same = { context, payment, request };
  const id = request.operation_id;
  return (
    <>
      {confirm === undefined ? null : (
        <ConfirmReadForm
          key={confirm.id}
          {...same}
          read={confirm}
          id={`hold-confirm-${id}`}
          testId={`hold-found-${id}`}
          reportAs="confirm_hold_gone"
          title={`Confirm that the hold is gone: asked for as ${shown}`}
          found={`Asked ${when(confirm.read_at)}, the provider showed that the hold is gone. Fixora had asked for ${shown}, and the provider held another amount.`}
          {...holdGoneWords(request)}
        />
      )}
      {check ? (
        <CheckAtProviderForm
          {...same}
          id={`hold-check-${id}`}
          testId={`hold-read-${id}`}
          reportAs="check_hold"
          title={`Check with the provider whether the hold is gone: asked for as ${shown}`}
          about="whether the hold on the card is gone. This page does not cancel a hold: that is done at the provider"
          next="If the provider shows that it is gone, a person confirms that next."
          found={readInWords(request)}
        />
      ) : null}
    </>
  );
}

/** A higher hold that was answered with "pending", or whose answer was lost (G-COM-002-16). */
function RaiseActions({ context, payment, offer: { request, confirm } }: ReadProps) {
  const shown = amountText(request.amount);
  const id = request.operation_id;
  if (confirm === undefined) return null;
  return (
    <ConfirmReadForm
      key={confirm.id}
      context={context}
      payment={payment}
      request={request}
      read={confirm}
      id={`raise-confirm-${id}`}
      testId={`raise-found-${id}`}
      reportAs="confirm_hold_raised"
      title={`Confirm that the hold was raised: ${shown}`}
      found={`Asked ${when(confirm.read_at)}, the provider showed that the hold now keeps exactly ${shown}.`}
      effect={`Confirming records the hold of ${shown}, under your name, and closes the open items about it. Nothing is charged by this. The card can be charged when the work is completed.`}
      applied={`The hold of ${shown} is recorded. Nothing was charged.`}
      valid={readAmount(request.amount) !== undefined}
    />
  );
}

/** The hold of an ended job that the provider refused to free (G-COM-004-1). */
function ReleaseActions({ context, payment, offer: { request, check, confirm } }: ReadProps) {
  const shown = amountText(request.amount);
  const same = { context, payment, request };
  const id = request.operation_id;
  return (
    <>
      {confirm?.found !== 'SUCCEEDED' ? null : (
        <ConfirmReadForm
          key={confirm.id}
          {...same}
          read={confirm}
          id={`release-charge-confirm-${id}`}
          testId={`release-charge-found-${id}`}
          reportAs="confirm_charge_made"
          title={`Confirm that the hold was charged: ${shown}`}
          found={`Asked ${when(confirm.read_at)}, the provider showed that the hold was charged, with exactly ${shown}, although Fixora had asked to free it.`}
          effect={`Confirming records the charge of ${shown}, under your name, and closes the open items about it. It does not give the money back: refund the customer after that, a part first and then the rest. No payout to the company follows from it.`}
          applied="The charge is recorded. Refund the customer now if nothing should have been charged: a part first, then the rest."
          valid={readAmount(request.amount) !== undefined}
        />
      )}
      {confirm?.found !== 'DECLINED' ? null : (
        <ConfirmReadForm
          key={confirm.id}
          {...same}
          read={confirm}
          id={`release-confirm-${id}`}
          testId={`release-found-${id}`}
          reportAs="confirm_hold_gone"
          title={`Confirm that the hold is gone: ${shown}`}
          found={`Asked ${when(confirm.read_at)}, the provider showed that the hold of ${shown} is gone. The card was not charged.`}
          effect={
            request.command === 'ReleaseReplacedHold'
              ? 'Confirming records the earlier hold as freed, under your name, and closes the open items about it. The newer hold stays as it is.'
              : 'Confirming records the hold as freed, under your name, and closes the open items about it. Nothing can be charged on this payment any more.'
          }
          applied="The hold is recorded as freed. Nothing was charged."
        />
      )}
      {check ? (
        <CheckAtProviderForm
          {...same}
          id={`release-check-${id}`}
          testId={`release-read-${id}`}
          reportAs="check_hold"
          title={`Check with the provider whether the hold is gone: ${shown}`}
          about="whether the hold on the card is gone or was charged. This page does not cancel a hold: that is done at the provider"
          next="If the provider shows that it is gone or was charged, a person confirms that next."
          found={readInWords(request)}
        />
      ) : null}
    </>
  );
}

/** Nobody has decided what the company is paid for a charge that is not the ordinary one (G-COM-005-16). */
const PAY_WAITS =
  'No payout to the company follows from it: its pay for this job waits for a decision of the commerce lead.';

/** What another staff member confirms about a hold that was reported as charged, by what the provider showed. */
export function reportedWords(
  payment: StaffPaymentResponse,
  request: ReadOffer['request'],
  hold: string,
) {
  const { command, amount: asked } = request;
  const ended = payment.state === 'AUTH_FAILED';
  const toFree = command === 'ReleaseAuthorization';
  const earlier = isEarlierHold(payment, request);
  const others =
    earlier || request.replaces_hold === true
      ? ' Fixora then asks the provider to free every other hold of this payment, and never charges one.'
      : '';
  // the payment waited for this hold or this charge, so it ends once the hold is gone
  const waited = command === 'CapturePayment' || payment.state === 'AUTHORIZATION_PENDING';
  const shown = payment.reported_charge?.shown ?? null;
  // one request made several holds, and each is settled by itself (ADR-0023 RH-16)
  const toSettle = payment.reported_charge?.holds_to_settle;
  if (shown === 'CHARGED') {
    const amount = payment.reported_charge?.charged_amount ?? null;
    const charged = amountText(amount);
    if (command === 'CapturePayment' && !isSameAmount(amount, asked)) {
      return {
        title: `Confirm that the card was charged: ${charged}`,
        found: `showed that ${charged} was charged, although Fixora had asked for ${hold}.`,
        effect: `Confirming records the charge of ${charged}, under your name, and closes the open items about it. Nothing is charged again, and it does not give money back: refund the customer after that whatever is above ${hold}. ${PAY_WAITS} The server refuses it when a newer report says something else.`,
        applied: `The charge is recorded. Refund the customer now if more than ${hold} was charged. ${PAY_WAITS}`,
      };
    }
    if (command === 'CapturePayment' && isNumberUsed(payment, request)) {
      return {
        title: `Confirm that the card was charged: ${charged}`,
        found: `showed that ${charged} was charged. Fixora’s own request for ${hold} was never sent, because its number had already carried another one. ${PAY_WAITS}`,
        effect: `Confirming records the charge of ${charged}, under your name. Nothing is charged again. An item about the other request can stay open: look at that one at the provider. The server refuses it when a newer report says something else.`,
        applied: `The charge is recorded. ${PAY_WAITS}`,
      };
    }
    if (command === 'CapturePayment') {
      return {
        title: `Confirm that the card was charged: ${charged}`,
        found: `showed that ${charged} was charged. That does not fit what Fixora had asked for, or what the provider had said before, or it does not show a Fixora fee that fits a request.`,
        effect: `Confirming records the charge of ${charged}, under your name, and closes the open items about it. Nothing is charged again. When nobody can tell which Fixora fee was taken, the charge is recorded without one: no payout to the company follows from it, and its pay for this job waits for a decision of the commerce lead. The server refuses it when a newer report says something else.`,
        applied: 'The charge is recorded.',
      };
    }
    return {
      title: `Confirm that the hold was charged: ${charged}`,
      found: `showed that ${charged} was charged on the hold of ${hold}, although ${toFree ? 'Fixora had asked to free it' : 'nobody at Fixora charged it'}.${isLessThan(amount, asked) ? ` That is less than the approved ${hold}: once this is recorded, the rest is not charged.` : ''}`,
      effect: `Confirming records the charge of ${charged}, under your name, and closes the open items about it.${others}${(toSettle ?? 0) > 1 ? ' The request made another hold too: an item about that one stays open, and it is checked next.' : ''} It does not give the money back. After that, refund the customer what they do not owe: what is above ${hold}, or all of it if the job has another payment by now or nothing should have been charged, a part first and then the rest. ${PAY_WAITS} The server refuses it when a newer report says something else.`,
      applied: `The charge is recorded. Refund the customer now what they do not owe. For all of it: a part first, then the rest. ${PAY_WAITS}`,
    };
  }
  const where = shown === 'HELD' ? 'still on the card' : 'gone';
  if (toFree) {
    return {
      title: `Confirm that the hold is gone: ${hold}`,
      found: `showed that the hold of ${hold} is gone and was not charged, although something had said that it was charged.`,
      effect:
        'Confirming sets every earlier report aside and records the hold as freed, under your name, and closes the open items about it. The server refuses it when a newer report came or the charge was disputed. Nothing can be charged on this payment any more.',
      applied: 'The hold is recorded as freed. Nothing was charged.',
    };
  }
  const next = ended
    ? `The payment stays ended. ${NEW_CARD}`
    : waited
      ? `The payment ends without a charge. ${NEW_CARD}`
      : payment.capture !== null
        ? 'The charge that is recorded for this payment stays as it is.'
        : isWrongNewHold(payment, request)
          ? NEW_HOLD_AGAIN
          : earlier
            ? `${
                payment.state === 'CAPTURE_PENDING'
                  ? OWED
                  : 'The newer hold can be charged again when the work is completed.'
              }${shown === 'HELD' ? ' Another item stays open, because the earlier hold must still be freed at the provider.' : ''}`
            : payment.reconciliation_items.some(
                  (item) => item.kind === 'HOLD_NOT_RELEASED' && item.status === 'OPEN',
                )
              ? 'After that staff decide what becomes of the hold.'
              : shown === 'HELD'
                ? payment.state === 'CAPTURE_PENDING'
                  ? OWED
                  : 'The payment goes on, and the card can be charged when the work is completed.'
                : `Nothing can be charged on this hold any more, so the payment ends without a charge, unless the job itself has ended: staff then decide about it. ${NEW_CARD}`;
  if (toSettle !== undefined) {
    const another = toSettle > 1;
    const then = another
      ? 'The request made another hold too. An item about it stays open, and it is checked next. No card can be charged or entered until every hold is settled.'
      : waited
        ? `If nothing else was reported about this request, the payment ends without a charge. ${NEW_CARD} Otherwise look at every hold of the customer next.`
        : ended || payment.capture !== null
          ? next
          : NEW_HOLD_AGAIN;
    return {
      shown: 'this hold is gone and was not charged',
      title: `Confirm that one hold is gone: asked for as ${hold}`,
      found: `showed that one of the holds that Fixora’s request for ${hold} made is gone and was not charged.`,
      effect: `Confirming settles this one hold, under your name. The server refuses it when a newer report about any of these holds came, or the charge of this one was disputed. ${then}`,
      applied: `This hold is settled. ${then}`,
    };
  }
  if (isHoldInDoubt(payment)) {
    return {
      title: `Confirm that the hold is gone: asked for as ${hold}`,
      found: `showed that the hold is gone and was not charged. Fixora had asked for ${hold}, and what was known about that hold did not fit together.`,
      effect: `Confirming ends this payment without a charge, under your name, and closes the open items about it. The server refuses it when a newer report came. ${NEW_CARD}`,
      applied: `The payment has ended without a charge. ${NEW_CARD}`,
    };
  }
  return {
    title: `Confirm that the reported charge of ${hold} was not made`,
    found: `showed that the hold of ${hold} is ${where} and was not charged, although a charge of it had been reported.`,
    effect: `Confirming sets every earlier report aside, under your name, and closes the open items about it.${isNumberUsed(payment, request) ? ' The one about the other request can stay open: look at that one at the provider.' : ''} The server refuses it when a newer report came or the charge was disputed. ${next}`,
    applied: `The report is set aside. ${next}`,
  };
}

/** The new hold was never recorded, because it was made for another amount than asked. */
const isWrongNewHold = (payment: StaffPaymentResponse, request: ReadOffer['request']): boolean =>
  request.replaces_hold === true &&
  request.resolution === 'RECONCILIATION' &&
  payment.state === 'AUTHORIZED';

/**
 * A charge that only a report tells of (FIX-COM-005): of a payment that had ended, so no card can be entered for
 * the job, or of a hold that stands: nobody can charge it, nor decide about it once the job ended. The same while a payment
 * waits, when what the provider showed does not fit what it said before. One person asks the provider,
 * another one confirms what it showed: the step is offered to everybody, and the server refuses whoever asked.
 */
function ReportedActions({ context, payment, offer: { request, check, confirm } }: ReadProps) {
  const hold = amountText(request.amount);
  const same = { context, payment, request };
  const id = request.operation_id;
  const words = reportedWords(payment, request, hold);
  const charged = payment.reported_charge?.shown === 'CHARGED';
  const several = payment.reported_charge?.holds_to_settle !== undefined;
  return (
    <>
      {confirm === undefined ? null : (
        <ConfirmReadForm
          key={confirm.id}
          {...same}
          read={confirm}
          id={`reported-confirm-${id}`}
          testId={`reported-found-${id}`}
          reportAs={charged ? 'confirm_charge_made' : 'confirm_report_false'}
          title={words.title}
          found={`Asked ${when(confirm.read_at)}, the provider ${words.found}`}
          effect={words.effect}
          applied={words.applied}
          byAnotherPerson
        />
      )}
      {check ? (
        <CheckAtProviderForm
          {...same}
          id={`reported-check-${id}`}
          testId={`reported-read-${id}`}
          reportAs="check_reported_charge"
          title={
            several
              ? `Check the next hold with the provider: asked for as ${hold}`
              : `Check with the provider whether the hold was charged: ${hold}`
          }
          about={
            several
              ? 'what became of one of the holds that this request made, because each is checked by itself'
              : 'whether this hold was charged, as something reported'
          }
          next={
            payment.capture === null
              ? 'Whatever the provider shows clearly, a charge or none, another staff member confirms next.'
              : 'If the provider shows that this hold was not charged, another staff member confirms that next. If it shows a second charge, tell the commerce lead.'
          }
          found={reportedInWords(payment, request)}
        />
      ) : null}
    </>
  );
}

const ACTIONS = {
  charge: ChargeActions,
  hold: HoldActions,
  raise: RaiseActions,
  release: ReleaseActions,
  reported: ReportedActions,
} as const;

export function ReadActions(props: ReadProps) {
  const { subject, confirm } = props.offer;
  const Actions =
    subject === 'hold' && confirm?.hold_shown !== undefined ? PendingHoldActions : ACTIONS[subject];
  return <Actions {...props} />;
}
