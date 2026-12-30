'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { type DisputeCheck, disputeCheckText } from '../../lib/payments/dispute-check';
import { checkPaymentDisputes, paymentScope } from '../../lib/payments/payment-api';
import { when } from '../review/labels';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  useReason,
} from './payment-forms';

/** The answer to the request says nothing of the disputes: the read follows it. */
export const DISPUTES_ASKED =
  'Asked. The result is not known yet: press Refresh in a moment. If the time of the last check does not change, the provider was not read; you can ask again.';

/** Whoever asks counts as having judged the dispute (the runbook, "Two people"). */
export const ASKER_CANNOT_SEND =
  'Whoever asks cannot send this payment’s payout afterwards: another staff member must. If you already asked to send it, do not ask for this check: a payout that has not gone out yet then stops. Another staff member can often start it again, but not always: if the provider was too busy or could not be reached, it may be that nobody can send it. Let someone else ask for this check.';

/**
 * The same where a refund can follow: of a charge that two staff members recorded, which has no payout
 * (G-COM-005-16), and of an ordinary one with a dispute that Fixora could not record (G-COM-005-34).
 */
export const ASKER_CANNOT_REFUND =
  'Whoever asks cannot ask for a refund of this charge afterwards: another staff member must. The refund is possible only once this check shows how every dispute ended and no item about one is open.';

const askerCannot = (payment: StaffPaymentResponse): string =>
  payment.dispute_return === null
    ? ASKER_CANNOT_SEND
    : payment.recorded_charge
      ? ASKER_CANNOT_REFUND
      : `${ASKER_CANNOT_SEND} ${ASKER_CANNOT_REFUND}`;

/** The latest check, whatever the payment reads now. */
export function DisputeCheckResult({
  check,
  byBank = null,
  recorded = false,
  aside = null,
}: {
  readonly check: DisputeCheck;
  readonly byBank?: StaffPaymentResponse['dispute_return'];
  readonly recorded?: boolean;
  readonly aside?: StaffPaymentResponse['dispute_left_aside'];
}) {
  const { found, next } = disputeCheckText(check, byBank, recorded, aside !== null);
  return (
    <p data-testid="dispute-check">
      Checked at the provider {when(check.checked_at)}. {found} <strong>{next}</strong>
    </p>
  );
}

/** Asks what the provider shows now for every dispute (G-COM-005-5; test money only). */
export function CheckDisputesForm({
  context,
  payment,
}: {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
}) {
  const reason = useReason(`${paymentScope(payment.id)}:check-disputes`);
  return (
    <PaymentCommand
      context={context}
      id="payment-check-disputes"
      reportAs="check_disputes"
      title="Check the disputes at the provider"
      statement={`This reads what the provider shows now for every dispute of this charge. It answers no dispute and closes no item. ${askerCannot(payment)} ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() => checkPaymentDisputes(context.deps, payment.id, payment.version, reason.toSend)}
      onOk={() => {
        reason.set('');
        return DISPUTES_ASKED;
      }}
    >
      <p>
        Use it when the provider’s reports disagree or a dispute could not be recorded. The latest
        check decides, also when an earlier one was better.
      </p>
      <ReasonField id="payment-check-disputes" reason={reason} />
    </PaymentCommand>
  );
}
