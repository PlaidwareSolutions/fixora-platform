import { COMMAND_LABEL } from './labels';
import { amountText } from './money';
import type { PaymentIntent } from './offer';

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

/** What confirming lets happen next, in plain words. */
const NEXT: Readonly<Record<PaymentIntent['command'], string>> = Object.freeze({
  AuthorizePayment:
    'This payment ends without a hold or a charge, and the customer can enter a card again.',
  AdjustAuthorization:
    'The hold stays as it is, and the customer can agree to the higher hold again.',
  CapturePayment: 'The hold stays on the card, and a staff member can charge it again.',
  RefundPayment: 'The money was not given back, and a staff member can ask for the refund again.',
});

const PROOF: Readonly<Record<PaymentIntent['command'], string>> = Object.freeze({
  AuthorizePayment: 'no hold of this request on any card of the customer',
  AdjustAuthorization: 'the hold with the amount it had before',
  CapturePayment: 'the hold still on the card and not charged',
  RefundPayment: 'no refund of this request, and no refund that Fixora does not know',
});

export function notTakenWords(
  intent: Pick<PaymentIntent, 'command' | 'amount'>,
  notTaken: NotTaken,
  at: (instant: string) => string,
) {
  const what = `${COMMAND_LABEL[intent.command]} ${amountText(intent.amount)}`;
  const { possible_from: from, read } = notTaken;
  const asked = read === null ? '' : `Asked ${at(read.read_at)}. `;
  return {
    what,
    title: `Confirm that the request never reached the provider: ${what}`,
    ask: `Nobody knows whether the request to ${what} reached the provider. It may still arrive until ${at(from)}. If there is still no answer after that, ask the provider again here. When its records show that the request never arrived, another staff member can confirm that.`,
    noProof: `${asked}The provider’s records did not prove that the request to ${what} never arrived. Look at the provider, or ask again later. Until it is clear, it stays open, so that nobody pays or is paid twice.`,
    found: `${asked}The provider’s records show ${PROOF[intent.command]}, so the request to ${what} never arrived.`,
    effect: `Confirming ends this request under your name and closes the open items about it. ${NEXT[intent.command]}`,
    applied: `The request is ended. ${NEXT[intent.command]}`,
  };
}
