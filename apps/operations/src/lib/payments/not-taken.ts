import { COMMAND_LABEL } from './labels';
import { amountText } from './money';
import { type PaymentIntent, type RequestKind, kindOf } from './offer';

/**
 * A request whose answer was lost and that may never have reached the provider (FIX-COM-005 box 2;
 * G-COM-002-16). The server says which requests these are, from when one cannot arrive any more, and what the
 * newest read of the provider's record showed. One person asks, another one confirms.
 */
export type NotTaken = NonNullable<PaymentIntent['not_taken']>;

export type NotTakenStep =
  /** Nobody asked since it can no longer arrive, or it still can. */
  | 'ASK'
  /** The newest read proves nothing. */
  | 'NO_PROOF'
  /** The read proves it, and this person asked for it. */
  | 'ANOTHER_PERSON'
  | 'CONFIRM';

export function notTakenStep({ read }: NotTaken, userId: string | undefined): NotTakenStep {
  if (read === null) return 'ASK';
  if (!read.nothing_taken) return 'NO_PROOF';
  return read.read_by_user_id === userId ? 'ANOTHER_PERSON' : 'CONFIRM';
}

/** An API older than this screen leaves the fields out. */
export const notTakenOf = (intent: Partial<Pick<PaymentIntent, 'not_taken'>>): NotTaken | null =>
  intent.not_taken ?? null;
export const isNotTaken = (intent: Partial<Pick<PaymentIntent, 'not_taken_at'>>): boolean =>
  (intent.not_taken_at ?? null) !== null;

/** Every kind a person asks for: freeing a hold is simply sent again. */
type AskedKind = Exclude<RequestKind, 'ReleaseAuthorization' | 'ReleaseReplacedHold'>;

/** What confirming lets happen next, in plain words. */
const NEXT: Readonly<Record<AskedKind, string>> = Object.freeze({
  AuthorizePayment:
    'This payment ends without a hold or a charge. If the job goes on, the customer can enter a card again.',
  AdjustAuthorization:
    'The hold stays as it is, and the customer can agree to the higher hold again.',
  NewHold:
    'The earlier hold stays as it is, and the customer can ask for a new hold again, also with another card.',
  CapturePayment: 'The hold stays on the card, and a staff member can charge it again.',
  RefundPayment: 'The money was not given back, and a staff member can ask for the refund again.',
});

const PROOF: Readonly<Record<AskedKind, string>> = Object.freeze({
  AuthorizePayment: 'no hold of this request on any card of the customer',
  AdjustAuthorization: 'the hold with the amount it had before',
  NewHold: 'no hold of this request on any card of the customer',
  CapturePayment: 'the hold still on the card and not charged',
  RefundPayment: 'no refund of this request, and no refund that Fixora does not know',
});

/** A raise whose hold is gone: whether it arrived does not matter any more. */
const HOLD_GONE = Object.freeze({
  proof:
    'the hold is gone from the card and was never charged, so nothing is held or charged by the request',
  next: 'This payment ends without a charge. If the job goes on, the customer can enter a card again.',
});

const RAISED_AT_PROVIDER =
  ' If the provider already shows the higher hold, the request did arrive: its report settles it. If that does not come, tell the commerce lead.';

export function notTakenWords(
  intent: Pick<PaymentIntent, 'command' | 'amount' | 'replaces_hold'>,
  notTaken: NotTaken,
  at: (instant: string) => string,
) {
  const kind = kindOf(intent);
  const what = `${COMMAND_LABEL[kind]} ${amountText(intent.amount)}`;
  const { possible_from: from, read } = notTaken;
  const asked = read === null ? '' : `Asked ${at(read.read_at)}. `;
  const gone = read?.hold_gone === true;
  const next = gone ? HOLD_GONE.next : NEXT[kind];
  return {
    what,
    title: gone
      ? `Confirm that the hold is gone and nothing was charged: ${what}`
      : `Confirm that the request never reached the provider: ${what}`,
    ask: `Nobody knows whether the request to ${what} reached the provider. It may still arrive until ${at(from)}. If there is still no answer after that, ask the provider again here. When its records show that the request never arrived, another staff member can confirm that.`,
    noProof: `${asked}The provider’s records did not prove that the request to ${what} never arrived. Look at the provider, or ask again later.${kind === 'AdjustAuthorization' ? RAISED_AT_PROVIDER : ''} Until it is clear, it stays open, so that nobody pays or is paid twice.`,
    found: gone
      ? `${asked}The provider’s records show that ${HOLD_GONE.proof} to ${what}.`
      : `${asked}The provider’s records show ${PROOF[kind]}, so the request to ${what} never arrived.`,
    effect: `Confirming ends this request under your name and closes the open items about it. ${next}`,
    applied: `The request is ended. ${next}`,
  };
}
