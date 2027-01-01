import { COMMAND_LABEL } from './labels';
import { amountText } from './money';
import { type PaymentIntent, type ProviderRequest, type RequestKind, kindOf } from './offer';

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
  /** The read proves it. The server refuses whoever asked for it; the step is offered to everybody (D-9). */
  | 'CONFIRM';

export function notTakenStep({ read }: NotTaken): NotTakenStep {
  if (read === null) return 'ASK';
  if (!read.nothing_taken) return 'NO_PROOF';
  return 'CONFIRM';
}

/** An API older than this screen leaves the fields out. */
export const notTakenOf = (intent: Partial<Pick<PaymentIntent, 'not_taken'>>): NotTaken | null =>
  intent.not_taken ?? null;
export const isNotTaken = (intent: Partial<Pick<PaymentIntent, 'not_taken_at'>>): boolean =>
  (intent.not_taken_at ?? null) !== null;

/** Every kind a person asks for: freeing a hold is simply sent again. */
type AskedKind = Exclude<RequestKind, 'ReleaseAuthorization' | 'ReleaseReplacedHold'>;

/**
 * A charge that was sent more than once, and whose last try the provider declined (G-COM-005-12 d). It did reach
 * the provider, so what is open is only whether an earlier try charged the card.
 */
export const isDeclinedCharge = (
  intent: Pick<ProviderRequest, 'command' | 'provider_answer'>,
): boolean => intent.command === 'CapturePayment' && intent.provider_answer.status === 'DECLINED';

/** What confirming lets happen next, in plain words. */
const NEXT: Readonly<Record<AskedKind, string>> = Object.freeze({
  AuthorizePayment:
    'This payment ends without a hold or a charge. If the job goes on, the customer can enter a card again.',
  AdjustAuthorization:
    'The hold stays as it is, and the customer can agree to the higher hold again.',
  NewHold:
    'The earlier hold stays as it is, and the customer can ask for a new hold again, also with another card.',
  CapturePayment:
    'The hold stays on the card, and a staff member can charge it again. Whoever confirms this cannot: another staff member must.',
  RefundPayment:
    'The money was not given back, and a staff member can ask for the refund again. Whoever confirms this cannot: another staff member must.',
});

const PROOF: Readonly<Record<AskedKind, string>> = Object.freeze({
  AuthorizePayment: 'no hold of this request on any card of the customer',
  AdjustAuthorization: 'the hold with the amount it had before',
  NewHold: 'no hold of this request on any card of the customer',
  CapturePayment: 'the hold still on the card and not charged',
  RefundPayment:
    'no money that went back for this request alone: it has no refund there, a declined one, or one that Fixora already recorded for another refund',
});

/** The hold is gone, that of a raise or the one of the request itself: whether it arrived does not matter any more. */
const HOLD_GONE = Object.freeze({
  proof:
    'the hold is gone from the card and was never charged, so nothing is held or charged by the request',
  next: 'This payment ends without a charge. If the job goes on, the customer can enter a card again.',
});

/** Several holds were told of, or one that nobody can name: only all of them gone ends it (G-COM-005-15). */
const EVERY_HOLD = Object.freeze({
  proof:
    'every hold that this request can have made is gone from the card, and none of them was charged',
  next: 'This payment ends without a charge. If the job goes on, the customer can enter a card again.',
});

const RAISED_AT_PROVIDER =
  ' If the provider already shows the higher hold, the request did arrive: a staff member can confirm that on this page.';

/**
 * A raise that the provider answered with "pending" did arrive (G-COM-002-16): while it is pending, the old amount
 * on the hold proves nothing, and only a hold that is gone ends it here.
 */
const pendingWords = (what: string, asked: string, from: string) => ({
  ask: `The provider answered the request to ${what} with “pending” and has not finished it. Ask the provider here what the hold shows now. If the hold keeps the higher amount because of this request, a staff member can confirm that. If the hold is gone and was never charged, two staff members can end the request, from ${from} on.`,
  noProof: `${asked}The provider has not finished the request to ${what}, and the hold does not show that it is over. The old amount on the hold proves nothing while the request is pending. Until it is clear, it stays open, so that nobody pays twice. Ask the provider again later.`,
});

/** A refund may have arrived and paid nothing: it was declined, or the money is recorded for another refund. */
const refundWords = (what: string, asked: string, from: string) => ({
  title: `Confirm that nothing was paid for this request: ${what}`,
  ask: `Nobody knows yet whether the request to ${what} paid anything. It may still arrive until ${from}. If it is still not clear after that, ask the provider again here. When its records show that nothing was paid for it, another staff member can confirm that.`,
  noProof: `${asked}The provider’s records did not prove that nothing was paid for the request to ${what}. Look at the provider, or ask again later. Until it is clear, it stays open, so that nobody pays or is paid twice.`,
  found: `${asked}The provider’s records show ${PROOF.RefundPayment}. So the request to ${what} paid nothing.`,
});

export function notTakenWords(
  intent: Pick<PaymentIntent, 'command' | 'amount' | 'replaces_hold' | 'provider_answer'>,
  notTaken: NotTaken,
  at: (instant: string) => string,
  /** Its number had already carried another request, so this one was never sent (`isNumberUsed`). */
  numberUsed = false,
) {
  const kind = kindOf(intent);
  const what = `${COMMAND_LABEL[kind]} ${amountText(intent.amount)}`;
  const { possible_from: from, read } = notTaken;
  const asked = read === null ? '' : `Asked ${at(read.read_at)}. `;
  const gone = read?.hold_gone === true;
  // a new hold that is gone leaves the payment on the earlier one
  const next = gone && kind !== 'NewHold' ? HOLD_GONE.next : NEXT[kind];
  const effect = `Confirming ends this request under your name and closes the open items about it. ${next}`;
  const applied = `The request is ended. ${next}`;
  if (notTaken.every_hold) {
    return {
      what,
      title: `Confirm that no hold is left on the card: ${what}`,
      ask: `The provider told of a hold for this request, but not clearly which one: there may be more than one. After ${at(from)}, ask the provider again here. Fixora then looks at every hold of this customer since the request. When all that can belong to it are gone and none was charged, another staff member can confirm that.`,
      noProof: `${asked}The provider did not show that every hold is gone. One may still be on the card, may have been charged, or may belong to no request that Fixora knows. Look at the provider and cancel a hold that is left there, then ask again. If it stays unclear, tell the commerce lead. Until then the customer cannot enter another card, so that nobody pays twice.`,
      found: `${asked}The provider’s records show that ${EVERY_HOLD.proof}.`,
      effect: `Confirming ends this request under your name and closes the open items about it. The server refuses it when a newer report came. ${EVERY_HOLD.next}`,
      applied: `The request is ended. ${EVERY_HOLD.next}`,
    };
  }
  if (numberUsed) {
    return {
      what,
      title: `Confirm that nothing came of the number of this request: ${what}`,
      ask: `The request to ${what} was never sent: its number had already carried another request. What that one did is not clear, and it may still arrive until ${at(from)}. After that, ask the provider again here. When it shows ${PROOF[intent.command]}, another staff member can confirm that.`,
      noProof: `${asked}The provider did not show ${PROOF[intent.command]}. Look at the provider, or ask again later. Until it is clear, it stays open, so that nobody pays twice.`,
      found: `${asked}The provider shows ${PROOF[intent.command]}. The request to ${what} was never sent, because its number had already carried another one.`,
      effect: `${effect} An item about the other request can stay open: look at that one at the provider.`,
      applied,
    };
  }
  if (isDeclinedCharge(intent)) {
    return {
      what,
      title: `Confirm that the card was not charged: ${what}`,
      ask: `The provider declined the last try to ${what}. An earlier try got no answer, so nobody knows yet whether it charged the card. It may still do so until ${at(from)}. After that, ask the provider again here. When it shows that the hold is still on the card and was not charged, another staff member can confirm that.`,
      noProof: `${asked}The provider did not show that the card was not charged. Look at the provider, or ask again later. Until it is clear, the card cannot be charged again, so that nobody pays twice.`,
      found: `${asked}The provider shows ${PROOF[kind]}. The card was not charged by any try to ${what}.`,
      effect,
      applied,
    };
  }
  // a hold that did arrive and is cancelled keeps nothing on the card either (G-COM-005-46)
  const orGone =
    kind === 'AuthorizePayment' || kind === 'NewHold' ? ' or that its hold was cancelled' : '';
  return {
    what,
    title: gone
      ? `Confirm that the hold is gone and nothing was charged: ${what}`
      : `Confirm that the request never reached the provider: ${what}`,
    ask: `Nobody knows whether the request to ${what} reached the provider. It may still arrive until ${at(from)}. If there is still no answer after that, ask the provider again here. When its records show that the request never arrived${orGone}, another staff member can confirm that.`,
    noProof: `${asked}The provider’s records did not prove that the request to ${what} never arrived${orGone}. Look at the provider, or ask again later.${kind === 'AdjustAuthorization' ? RAISED_AT_PROVIDER : ''} Until it is clear, it stays open, so that nobody pays or is paid twice.`,
    found: gone
      ? `${asked}The provider’s records show that ${HOLD_GONE.proof} to ${what}.`
      : `${asked}The provider’s records show ${PROOF[kind]}, so the request to ${what} never arrived.`,
    effect,
    applied,
    ...(intent.command === 'RefundPayment' ? refundWords(what, asked, at(from)) : {}),
    ...(kind === 'AdjustAuthorization' && intent.provider_answer.status === 'PENDING'
      ? pendingWords(what, asked, at(from))
      : {}),
  };
}
