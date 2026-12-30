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

const ANOTHER_PERSON = 'neither who asked for this check nor who closed an item about the dispute.';
const REFUND_NEXT = `No payout follows from this charge. Another staff member can ask for the refund of what is still owed: ${ANOTHER_PERSON}`;
/** What follows for a charge that two staff members recorded (G-COM-005-16): refunds, and never a payout. */
const NEXT_OF_RECORDED: Readonly<Partial<Record<DisputeCheck['finding'], string>>> = Object.freeze({
  ALL_WON: `The bank gave nothing back. ${REFUND_NEXT}`,
  OTHER: `The bank gave nothing back. ${REFUND_NEXT}`,
  LOST: `What the bank gave back counts as given back. ${REFUND_NEXT} Who bears the loss is not decided: tell the commerce lead.`,
});

const REST_NEXT = `Another staff member can ask for a refund of what is left of the charge: ${ANOTHER_PERSON}`;
/** What follows for an ordinary charge of which a dispute was reported that Fixora could not record (G-COM-005-34). */
const NEXT_OF_ORDINARY: Readonly<Partial<Record<DisputeCheck['finding'], string>>> = Object.freeze({
  ALL_WON: `The bank gave nothing back. ${REST_NEXT}`,
  OTHER: `The bank gave nothing back. ${REST_NEXT}`,
  LOST: `What the bank gave back counts as given back. ${REST_NEXT} Leave the payout. Who bears the loss is not decided: tell the commerce lead.`,
});
const NO_DISPUTE = text(
  'The provider shows no dispute of this charge.',
  `The bank gave nothing back. ${REST_NEXT}`,
);
const REST_IS_FREE = text(
  DISPUTE_FINDING.MISSING_DISPUTE.found,
  `Another staff member can ask for a refund of the part of the charge that is in no dispute: ${ANOTHER_PERSON} The disputed part still waits, and so does the payout: tell the commerce lead. An earlier refund that is larger than that part cannot be sent: withdraw it, or let a second person confirm on this page that it never arrived, once that is offered.`,
);
const MAYBE_NO_DISPUTE =
  'If the provider shows no dispute of this charge at all, close the open items about it: another staff member can then ask for a refund. That counts only if no report and no earlier check said that the bank took the money: if one did, or if a refund still waits after that, tell the commerce lead. If the provider shows another dispute, check again later.';

/**
 * A win that a report took away, also one that agrees but was saved after it, is never shown as one that still
 * counts. `byBank`: what the disputes gave back where that counts for a refund, `null` for every other payment.
 * `recorded`: two staff members recorded the charge, so it has no payout. `restIsFree`: a refund of the part that
 * is in no dispute can go (`dispute_left_aside`).
 */
export function disputeCheckText(
  check: DisputeCheck,
  byBank: StaffPaymentResponse['dispute_return'] = null,
  recorded = false,
  restIsFree = false,
): DisputeCheckText {
  if (restIsFree) return REST_IS_FREE;
  const next =
    byBank === null ? undefined : (recorded ? NEXT_OF_RECORDED : NEXT_OF_ORDINARY)[check.finding];
  if (byBank !== null && !recorded && check.finding === 'MISSING_DISPUTE') {
    return byBank.undecided
      ? text(DISPUTE_FINDING.MISSING_DISPUTE.found, MAYBE_NO_DISPUTE)
      : NO_DISPUTE;
  }
  if (next !== undefined) {
    return text(
      DISPUTE_FINDING[check.finding].found,
      byBank?.undecided === true
        ? 'It does not count yet. Close the open items about the dispute first. If none is open, a report has come in since: check again.'
        : next,
    );
  }
  if (check.finding !== 'ALL_WON' || check.allows_payout) return DISPUTE_FINDING[check.finding];
  return text(
    'The provider showed every dispute as won, but a report has come in that this check does not cover. It no longer counts.',
    'The disputes stop the payout again. Check again.',
  );
}
