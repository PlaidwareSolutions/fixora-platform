'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { amountText, readAmount } from '../../lib/payments/money';
import { type ReadOffer, readInWords } from '../../lib/payments/read-offer';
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
          effect={`Confirming records the charge of ${shown} as made, under your name, and closes the open items about it. The payout to the company can follow from it. If the charge was sent more than once with different Fixora fees, nobody can record it here yet, and the server refuses it.`}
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
          effect={`Confirming ends this payment, under your name, and closes the open items about the hold. ${NEW_CARD}`}
          applied={`The payment has ended. ${NEW_CARD}`}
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

/** The hold of an ended job that the provider refused to free (G-COM-004-1). */
function ReleaseActions({ context, payment, offer: { request, check, confirm } }: ReadProps) {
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
          id={`release-confirm-${id}`}
          testId={`release-found-${id}`}
          reportAs="confirm_hold_gone"
          title={`Confirm that the hold is gone: ${shown}`}
          found={`Asked ${when(confirm.read_at)}, the provider showed that the hold of ${shown} is gone. The card was not charged.`}
          effect="Confirming records the hold as freed, under your name, and closes the open items about it. Nothing can be charged on this payment any more."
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
          about="whether the hold on the card is gone. This page does not cancel a hold: that is done at the provider"
          next="If the provider shows that it is gone, a person confirms that next."
          found={readInWords(request)}
        />
      ) : null}
    </>
  );
}

const ACTIONS = { charge: ChargeActions, hold: HoldActions, release: ReleaseActions } as const;

export function ReadActions(props: ReadProps) {
  const Actions = ACTIONS[props.offer.subject];
  return <Actions {...props} />;
}
