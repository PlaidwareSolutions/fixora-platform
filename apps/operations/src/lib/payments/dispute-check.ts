import type { StaffPaymentResponse } from '@fixora/api-client';

/**
 * What the latest check of a payment's disputes found, in words (FIX-OPSW-008; G-COM-005-5
 * `CheckPaymentDisputes`; the table of `docs/runbooks/payment-dispute-item.md`). The provider's "won"
 * is from Fixora's side: the customer lost.
 */
export type DisputeCheck = NonNullable<StaffPaymentResponse['dispute_check']>;

export interface DisputeCheckText {
  readonly found: string;
  readonly next: string;
}

const text = (found: string, next: string): DisputeCheckText => Object.freeze({ found, next });

export const DISPUTE_FINDING: Readonly<Record<DisputeCheck['finding'], DisputeCheckText>> =
  Object.freeze({
    ALL_WON: text(
      'The provider showed every dispute of this charge as won: the customer lost.',
      'Close the open items about it. Then another staff member can ask to send the payout.',
    ),
    OPEN: text(
      'At least one dispute is still open at the provider.',
      'Handle it there. Check again when it has ended. If the provider shows it as over and this answer stays, tell the commerce lead.',
    ),
    LOST: text(
      'The customer won at least one dispute.',
      'Leave the payout. Who bears the loss is not decided: tell the commerce lead.',
    ),
    OTHER: text('At least one dispute was closed without a winner.', 'Ask the commerce lead.'),
    UNKNOWN_DISPUTE: text(
      'The provider showed a dispute that was never reported to Fixora.',
      'Look at it at the provider. Wait for its report, then check again. If no report comes, tell the commerce lead.',
    ),
    MISSING_DISPUTE: text(
      'A dispute that Fixora knows is not on the provider’s list.',
      'Check again later. If it stays so, tell the commerce lead.',
    ),
    NOT_READ: text(
      'The provider’s list could not be read, or it changed while it was read.',
      'Check again.',
    ),
  });

const REFUND_NEXT =
  'No payout follows from this charge. Another staff member can ask for the refund of what is still owed: neither who asked for this check nor who closed an item about the dispute.';
/** What follows for a charge that two staff members recorded (G-COM-005-16): refunds, and never a payout. */
const NEXT_OF_RECORDED: Readonly<Partial<Record<DisputeCheck['finding'], string>>> = Object.freeze({
  ALL_WON: `The bank gave nothing back. ${REFUND_NEXT}`,
  OTHER: `The bank gave nothing back. ${REFUND_NEXT}`,
  LOST: `What the bank gave back counts as given back. ${REFUND_NEXT} Who bears the loss is not decided: tell the commerce lead.`,
});

/**
 * A win that a report took away, also one that agrees but was saved after it, is never shown as one that still
 * counts. `byBank`: what the disputes of a recorded charge gave back, `null` for every other payment.
 */
export function disputeCheckText(
  check: DisputeCheck,
  byBank: StaffPaymentResponse['dispute_return'] = null,
): DisputeCheckText {
  const recorded = byBank === null ? undefined : NEXT_OF_RECORDED[check.finding];
  if (recorded !== undefined) {
    return text(
      DISPUTE_FINDING[check.finding].found,
      byBank?.undecided === true
        ? 'It does not count yet. Close the open items about the dispute first. If none is open, a report has come in since: check again.'
        : recorded,
    );
  }
  if (check.finding !== 'ALL_WON' || check.allows_payout) return DISPUTE_FINDING[check.finding];
  return text(
    'The provider showed every dispute as won, but a report has come in that this check does not cover. It no longer counts.',
    'The disputes stop the payout again. Check again.',
  );
}
