import type { StaffPaymentResponse } from '@fixora/api-client';

/** Refunds that the provider's list shows and that Fixora never asked for (FIX-COM-005 box 4). */
export type FoundRefund = NonNullable<StaffPaymentResponse['found_refunds']>[number];

export const foundRefundsOf = (payment: StaffPaymentResponse): readonly FoundRefund[] =>
  payment.found_refunds ?? [];

/** One that was recorded that way, and that the newest look at the list shows as failed (G-COM-005-42). */
export interface FailedFoundRefund {
  readonly look: NonNullable<StaffPaymentResponse['failed_found_refunds']>[number];
  readonly amount: FoundRefund['amount'];
}

export const failedFoundRefundsOf = (payment: StaffPaymentResponse): readonly FailedFoundRefund[] =>
  (payment.failed_found_refunds ?? []).flatMap((look) => {
    const refund = payment.refunds.find((r) => r.id === look.refund_id);
    return refund === undefined ? [] : [{ look, amount: refund.amount }];
  });

/** The states in which the server records a refund at all; in every other one, a dispute included, it refuses. */
export const canRecordFound = (payment: Pick<StaffPaymentResponse, 'state'>): boolean =>
  payment.state === 'CAPTURED' || payment.state === 'PARTIALLY_REFUNDED';

/**
 * The request to ask about for the whole list, when no refund on the page offers that: Fixora never asked for a
 * refund of this payment, so it is the charge.
 */
export const listRequestApart = (
  payment: StaffPaymentResponse,
): StaffPaymentResponse['intents'][number] | undefined =>
  payment.intents.find(
    (intent) =>
      intent.operation_id === payment.refund_list_operation_id &&
      !payment.refunds.some((refund) => refund.id === intent.refund_id),
  );
