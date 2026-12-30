import type { StaffPaymentResponse } from '@fixora/api-client';

import { amountText } from './money';
import { ANSWERED_AS, COMMAND_LABEL, disputeText, itemKind } from './labels';
import { isAboutPayout, kindOf, requestsOf } from './offer';

/**
 * What happened to a payment, from the times in its own record (FIX-OPSW-008 D-11). Each line says what
 * Fixora recorded; a request with no answer says so and is never written as done.
 */
export interface TimelineEntry {
  readonly id: string;
  readonly at: string;
  readonly text: string;
}

export function paymentTimeline(payment: StaffPaymentResponse): readonly TimelineEntry[] {
  const entries: TimelineEntry[] = [
    { id: 'created', at: payment.created_at, text: 'The payment was created.' },
  ];
  for (const hold of payment.authorizations) {
    entries.push({
      id: `hold-${hold.id}`,
      at: hold.authorized_at,
      text: `${amountText(hold.amount)} was held on the customer’s card.`,
    });
  }
  for (const intent of requestsOf(payment)) {
    entries.push({
      id: `asked-${intent.operation_id}`,
      at: intent.asked_at,
      text: `Fixora asked to ${COMMAND_LABEL[kindOf(intent)]} ${amountText(intent.amount)}.`,
    });
    if (intent.resolution !== null && intent.resolved_at !== null) {
      entries.push({
        id: `settled-${intent.operation_id}`,
        at: intent.resolved_at,
        text: `The request to ${COMMAND_LABEL[kindOf(intent)]} ${amountText(intent.amount)} ${ANSWERED_AS[intent.resolution]}.`,
      });
    }
  }
  for (const decision of payment.kept_hold_decisions) {
    const { charge } = decision;
    entries.push({
      id: `decision-${decision.id}`,
      at: decision.proposed_at,
      text:
        charge === null
          ? 'Staff decided to free the hold without a charge.'
          : `A charge of ${amountText(charge.amount)} for unfinished work was proposed.`,
    });
    if (charge !== null && decision.decided_at !== null) {
      entries.push({
        id: `decision-made-${decision.id}`,
        at: decision.decided_at,
        text: `The charge of ${amountText(charge.amount)} for unfinished work was confirmed by staff.`,
      });
    }
    if (charge !== null && decision.ended_at !== null) {
      entries.push({
        id: `decision-ended-${decision.id}`,
        at: decision.ended_at,
        text: `The decision to charge ${amountText(charge.amount)} for unfinished work ended without a charge.`,
      });
    }
  }
  if (payment.capture !== null) {
    entries.push({
      id: `charge-${payment.capture.id}`,
      at: payment.capture.captured_at,
      text: `${amountText(payment.capture.amount)} was charged.`,
    });
  }
  for (const refund of payment.refunds) {
    entries.push({
      id: `refund-asked-${refund.id}`,
      at: refund.requested_at,
      text: `A refund of ${amountText(refund.amount)} was asked for.`,
    });
    if (refund.completed_at !== null) {
      entries.push({
        id: `refund-${refund.id}`,
        at: refund.completed_at,
        text: `${amountText(refund.amount)} was refunded.`,
      });
    }
    if (refund.failed_at !== undefined) {
      entries.push({
        id: `refund-ended-${refund.id}`,
        at: refund.failed_at,
        text:
          refund.taken_back === true
            ? `The record of a refund of ${amountText(refund.amount)} was taken back: it failed at the provider.`
            : `The refund of ${amountText(refund.amount)} was given up: it was sent again or withdrawn.`,
      });
    }
  }
  for (const dispute of payment.disputes) {
    entries.push({
      id: `dispute-${dispute.id}`,
      at: dispute.opened_at,
      text: `The customer’s bank opened a dispute of ${amountText(dispute.amount)}.`,
    });
    if (dispute.resolved_at !== null) {
      entries.push({
        id: `dispute-ended-${dispute.id}`,
        at: dispute.resolved_at,
        text: `The dispute ended: ${disputeText(dispute.outcome)}.`,
      });
    }
  }
  for (const item of payment.reconciliation_items) {
    const { label } = itemKind(item.kind, isAboutPayout(payment, item));
    entries.push({
      id: `item-${item.id}`,
      at: item.detected_at,
      text: `An item was opened: ${label}.`,
    });
    if (item.resolved_at !== null) {
      entries.push({
        id: `item-closed-${item.id}`,
        at: item.resolved_at,
        text: `The item was closed: ${label}.`,
      });
    }
  }
  // stable: entries at the same moment keep the order above
  return entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
