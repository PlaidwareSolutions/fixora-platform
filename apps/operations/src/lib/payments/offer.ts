import type { ProviderAnswer, StaffPaymentResponse, StaffPayoutResponse } from '@fixora/api-client';

/**
 * What the payment and payout screens offer (FIX-OPSW-008 D-4): a presentation copy of Commerce's
 * transition tables, held to them by `offer.test.ts`. Nothing here decides a command: the server does,
 * and it alone knows who may release a payout after a dispute (D-9).
 */

/**
 * The states of Commerce's payment machine. The server never publishes the last two as `state` (a client
 * built before them reads a new value as a broken answer): `hold_release` says them (G-COM-004-1 step 3).
 */
export type PaymentState = StaffPaymentResponse['state'] | 'VOID_PENDING' | 'VOIDED';
export type PayoutState = StaffPayoutResponse['state'];
export type PaymentCommand =
  StaffPaymentResponse['intents'][number]['command'] | 'ReleaseAuthorization';
/** One request to the provider, whoever asked for it. */
export type PaymentIntent = Omit<
  StaffPaymentResponse['intents'][number],
  'command' | 'asked_by_user_id'
> & { readonly command: PaymentCommand };
export type PaymentItem = StaffPaymentResponse['reconciliation_items'][number];
export type ReleaseRequest = StaffPayoutResponse['release_requests'][number];

export type PaymentAction = 'capture' | 'refund';
export type PayoutAction = 'evaluate' | 'release' | 'retry';
export type CallAction = 'ask' | 'confirm';

/** What the payment is doing, with a hold that is being freed or was freed. */
export const stateOf = (payment: StaffPaymentResponse): PaymentState =>
  payment.hold_release === 'PENDING'
    ? 'VOID_PENDING'
    : payment.hold_release === 'RELEASED'
      ? 'VOIDED'
      : payment.state;

/** Every request of the payment, with the one to free the hold, which Fixora asks by itself. */
export const requestsOf = (payment: StaffPaymentResponse): readonly PaymentIntent[] =>
  payment.hold_release_request
    ? [...payment.intents, { ...payment.hold_release_request, command: 'ReleaseAuthorization' }]
    : payment.intents;

const PAYMENT_OFFER: Readonly<Partial<Record<PaymentState, PaymentAction>>> = Object.freeze({
  AUTHORIZED: 'capture',
  CAPTURED: 'refund',
  PARTIALLY_REFUNDED: 'refund',
});
const PAYOUT_OFFER: Readonly<Partial<Record<PayoutState, PayoutAction>>> = Object.freeze({
  NOT_ELIGIBLE: 'evaluate',
  HOLD: 'release',
  FAILED: 'retry',
});

export const paymentOffer = (state: PaymentState): PaymentAction | undefined =>
  PAYMENT_OFFER[state];
export const payoutOffer = (state: PayoutState): PayoutAction | undefined => PAYOUT_OFFER[state];

/** The key each action's route states (presentation; `seed.contract.test.ts` ties them). */
export const ACTION_KEY: Readonly<
  Record<PaymentAction | PayoutAction | CallAction | 'close', string>
> = Object.freeze({
  capture: 'payment.capture',
  refund: 'payment.refund',
  ask: 'payment.reconcile',
  confirm: 'payment.reconcile',
  close: 'payment.reconcile',
  evaluate: 'payout.evaluate',
  release: 'payout.release',
  retry: 'payout.release',
});

/**
 * One request to the provider that is still open. A provider that was never asked cannot be asked what
 * it did, and an answer nobody can see is never offered for confirmation (D-6).
 */
export function callOffer(
  resolution: string | null,
  answer: ProviderAnswer,
): CallAction | undefined {
  if (resolution !== null || answer.status === 'NOT_ASKED') return undefined;
  const settled = answer.status === 'CONFIRMED' || answer.status === 'DECLINED';
  return settled && answer.needs_confirmation ? 'confirm' : 'ask';
}

export interface ReleaseOffer {
  readonly ask: boolean;
  /** Confirm the recorded answer, or the read of a payout the provider never reported on. */
  readonly confirm: 'answer' | 'read' | undefined;
}

const NO_OFFER: ReleaseOffer = Object.freeze({ ask: false, confirm: undefined });

/** The newest request to send a payout; the server answers them oldest first. */
export const latestRelease = (payout: StaffPayoutResponse): ReleaseRequest | undefined =>
  payout.release_requests.at(-1);

/** What a payout's newest release request offers: only it can still be settled. */
export function releaseOffer(payout: StaffPayoutResponse): ReleaseOffer {
  const request = latestRelease(payout);
  if (request === undefined) return NO_OFFER;
  const { provider_answer: answer, provider_read: read, resolution } = request;
  const found = read?.found === 'PAID' || read?.found === 'FAILED';
  if (payout.state === 'RELEASED') {
    // sent, and the provider has not reported it paid
    if (resolution !== 'APPLIED') return NO_OFFER;
    if (answer.status !== 'PENDING' && answer.status !== 'CONFIRMED') return NO_OFFER;
    return { ask: true, confirm: found ? 'read' : undefined };
  }
  if (payout.state !== 'RELEASE_PENDING') return NO_OFFER;
  const offer = callOffer(resolution, answer);
  if (offer === 'confirm') return { ask: false, confirm: 'answer' };
  if (offer !== 'ask') return NO_OFFER;
  const silent = answer.status === 'PENDING' && request.reconciliation_item_id !== null;
  return { ask: true, confirm: silent && found ? 'read' : undefined };
}

/**
 * True while a release is waiting and the provider was never asked: only the person who asked can ask
 * again, with the same request (D-15).
 */
export function waitsForAsker(payout: StaffPayoutResponse): boolean {
  const request = latestRelease(payout);
  return (
    payout.state === 'RELEASE_PENDING' &&
    request?.resolution === null &&
    request.provider_answer.status === 'NOT_ASKED'
  );
}

/**
 * A provider's report that matches no payment (G-COM-004-9): closed on the list itself, by a command of
 * its own. The server refuses any other kind of item there.
 */
export const isUnmatched = (item: {
  readonly kind: string;
  readonly payment_id: string | null;
  readonly payout_id: string | null;
}): boolean =>
  item.payment_id === null && item.payout_id === null && item.kind.startsWith('UNMATCHED_');

const BEFORE_CHARGE: ReadonlySet<PaymentState> = new Set([
  'AUTHORIZED',
  'CAPTURE_PENDING',
  'VOID_PENDING',
  'VOIDED',
]);

/**
 * Whether an item Fixora opened for a step it could not finish is about a payout. The payment's view does
 * not say so: such an item belongs to a request of the payment, or to one of its payouts. Before a charge
 * there is no payout, and it is about the card hold (G-COM-004-1 step 3).
 */
export const isAboutPayout = (payment: StaffPaymentResponse, item: PaymentItem): boolean =>
  !BEFORE_CHARGE.has(stateOf(payment)) &&
  !requestsOf(payment).some((intent) => intent.reconciliation_item_id === item.id);

/** Whether an item can be closed: open, and no request of this payment behind it is still open. */
export const canClose = (payment: StaffPaymentResponse, item: PaymentItem): boolean =>
  item.status === 'OPEN' &&
  !requestsOf(payment).some(
    (intent) => intent.reconciliation_item_id === item.id && intent.resolution === null,
  );
