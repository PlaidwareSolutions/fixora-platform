import type {
  ProviderAnswer,
  ReconciliationItemListResponse,
  StaffPaymentResponse,
  StaffPayoutResponse,
} from '@fixora/api-client';

import { isNoAmount, isSomeLeft } from './money';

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
  | StaffPaymentResponse['intents'][number]['command']
  | 'ReleaseAuthorization'
  | 'ReleaseReplacedHold';
/** A request a person asked for. */
export type PaymentIntent = StaffPaymentResponse['intents'][number];
/** One request to the provider, whoever asked for it: also the one to free the hold. */
export type ProviderRequest = Omit<PaymentIntent, 'command' | 'asked_by_user_id'> & {
  readonly command: PaymentCommand;
};
/** What a request is called: an `AdjustAuthorization` raises the hold, or makes a new one (ADR-0023 RH-11). */
export type RequestKind = PaymentCommand | 'NewHold';
export const kindOf = <C extends PaymentCommand>(request: {
  readonly command: C;
  readonly replaces_hold?: true | undefined;
}): C | 'NewHold' => (request.replaces_hold === true ? 'NewHold' : request.command);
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

/** The requests to free a hold that a new one took the place of; an API older than this screen has none. */
const replacedHoldsOf = (
  payment: Partial<Pick<StaffPaymentResponse, 'replaced_hold_releases'>>,
): StaffPaymentResponse['replaced_hold_releases'] => payment.replaced_hold_releases ?? [];

const freeing = (
  request: NonNullable<StaffPaymentResponse['hold_release_request']>,
  command: 'ReleaseAuthorization' | 'ReleaseReplacedHold',
): ProviderRequest => ({
  ...request,
  command,
  refund_id: null,
  // freeing a hold twice moves nothing, so it is simply sent again
  not_taken: null,
  not_taken_at: null,
  refund_shown: null,
});

/** Every request of the payment, with the ones to free a hold, which Fixora asks by itself. */
export const requestsOf = (payment: StaffPaymentResponse): readonly ProviderRequest[] => [
  ...payment.intents,
  ...replacedHoldsOf(payment).map((request) => freeing(request, 'ReleaseReplacedHold')),
  ...(payment.hold_release_request
    ? [freeing(payment.hold_release_request, 'ReleaseAuthorization')]
    : []),
];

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
/**
 * What can be done with the money of a payment. The refund of a charge that staff recorded (G-COM-005-16) is
 * offered also while the payment reads `DISPUTED`, but only once it is clear what the bank gave back, and while
 * something is left. Only the server decides; an ordinary disputed payment has no refund.
 */
export function moneyOffer(payment: StaffPaymentResponse): PaymentAction | undefined {
  const { charge_difference: difference, dispute_return: byBank, capture } = payment;
  // the rest is in no dispute: it can go although nobody knows what the bank gave back (G-COM-005-34)
  const aside = payment.dispute_left_aside;
  const offer = paymentOffer(stateOf(payment));
  // G-COM-006-1: the card provider keeps nothing on the card any more, so there is nothing to charge
  if (offer === 'capture' && payment.hold_ended === true) return undefined;
  if (byBank === null || capture === null) return offer;
  if (offer !== 'refund' && payment.state !== 'DISPUTED') return offer;
  if (byBank.undecided && aside === null) return undefined;
  if (payment.state === 'DISPUTED' && difference !== null && isNoAmount(difference.owed_back)) {
    return undefined;
  }
  // as the server counts it: a refund that was asked for is not asked for twice, and one that failed or was not paid is free
  const asked = payment.refunds.filter(
    (refund) => refund.failed_at === undefined && refund.not_paid === undefined,
  );
  return isSomeLeft(capture.amount, [
    aside ?? byBank.amount,
    ...asked.map((refund) => refund.amount),
    // two people recorded that this went back another way (G-COM-005-40)
    ...payment.refunds.flatMap(({ given_back_outside: given = [] }) => given.map((g) => g.amount)),
  ])
    ? 'refund'
    : undefined;
}

/** Whether the provider can be asked how the disputes ended: also for a report that Fixora could not record. */
export const canCheckDisputes = (payment: StaffPaymentResponse): boolean =>
  payment.state === 'DISPUTED' || payment.dispute_return?.undecided === true;
export const payoutOffer = (state: PayoutState): PayoutAction | undefined => PAYOUT_OFFER[state];

/** The key each action's route states (presentation; `seed.contract.test.ts` ties them). */
export const ACTION_KEY: Readonly<
  Record<
    | PaymentAction
    | PayoutAction
    | CallAction
    | 'start'
    | 'close'
    | 'onboard'
    | 'refundAgain'
    | 'withdraw',
    string
  >
> = Object.freeze({
  capture: 'payment.capture',
  refund: 'payment.refund',
  refundAgain: 'payment.refund',
  withdraw: 'payment.refund',
  ask: 'payment.reconcile',
  confirm: 'payment.reconcile',
  close: 'payment.reconcile',
  onboard: 'payee.onboard',
  evaluate: 'payout.evaluate',
  release: 'payout.release',
  retry: 'payout.release',
  start: 'payout.release',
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

/**
 * A refund that was not sent yet, and that a person has an item about: nobody can ask the
 * provider about it, but staff can order it to be sent (`SEND_AGAIN`). The server says what must happen first.
 */
export const isUnsentRefund = (intent: ProviderRequest): boolean =>
  intent.command === 'RefundPayment' &&
  intent.resolution === null &&
  intent.reconciliation_item_id !== null &&
  intent.provider_answer.status === 'NOT_ASKED';

export interface ReleaseOffer {
  readonly ask: boolean;
  /** Confirm the recorded answer, or the read of a payout the provider never reported on. */
  readonly confirm: 'answer' | 'read' | undefined;
}

const NO_OFFER: ReleaseOffer = Object.freeze({ ask: false, confirm: undefined });

/** The newest request to send a payout; the server answers them oldest first. */
export const latestRelease = (payout: StaffPayoutResponse): ReleaseRequest | undefined =>
  payout.release_requests.at(-1);

/** Whether the server says that a stuck payout can be read at the provider (section 4d, P-1). */
export const isReadable = (payout: StaffPayoutResponse): boolean =>
  payout.stuck_step === 'ASK_PROVIDER' || payout.stuck_step === 'CONFIRM_FOUND';

/**
 * The requests whose reports contradict each other (G-COM-005-19): one person asks the provider, another
 * one confirms. Any request can be one, also of a payout that counts as paid or failed. An API older than
 * this screen leaves the field out, and then none is offered.
 */
export const undecidedReleases = (payout: StaffPayoutResponse): readonly ReleaseRequest[] =>
  payout.release_requests.filter(
    ({ outcome_step: step }) => step === 'ASK_PROVIDER' || step === 'CONFIRM_FOUND',
  );

/** What a payout's newest release request offers, unless two people must settle it (above). */
export function releaseOffer(payout: StaffPayoutResponse): ReleaseOffer {
  const request = latestRelease(payout);
  if (request === undefined || undecidedReleases(payout).includes(request)) return NO_OFFER;
  const { provider_answer: answer, provider_read: read, resolution } = request;
  const found = read?.found === 'PAID' || read?.found === 'FAILED';
  if (payout.state === 'RELEASED') {
    // sent, and the provider has not reported it paid
    if (resolution !== 'APPLIED') return NO_OFFER;
    if (answer.status !== 'PENDING' && answer.status !== 'CONFIRMED') return NO_OFFER;
    return { ask: true, confirm: found ? 'read' : undefined };
  }
  if (payout.state !== 'RELEASE_PENDING') return NO_OFFER;
  // G-COM-005-9: the server says that a stuck payout can be read, and that a finding still stands
  if (payout.stuck_step === 'ASK_PROVIDER') return { ask: true, confirm: undefined };
  if (payout.stuck_step === 'CONFIRM_FOUND')
    return { ask: true, confirm: found ? 'read' : undefined };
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

const UNREADABLE_REPORTS = 'UNREADABLE_PROVIDER_EVENT';

/**
 * A provider's report that matches no payment (G-COM-004-9): closed on the list itself, by a command of
 * its own. So are reports that Fixora could not read (G-COM-006-3). The server refuses any other kind of
 * item there.
 */
export const isUnmatched = (item: {
  readonly kind: string;
  readonly payment_id: string | null;
  readonly payout_id: string | null;
}): boolean =>
  item.payment_id === null &&
  item.payout_id === null &&
  (item.kind.startsWith('UNMATCHED_') || item.kind === UNREADABLE_REPORTS);

type ListedItem = ReconciliationItemListResponse['items'][number];

export type UnreadableReport = ListedItem['unreadable_events'][number];

/** The reports of such an item that the list shows, and how many it holds; an older API leaves both out. */
export function unreadableOf(
  item: Partial<Pick<ListedItem, 'unreadable_events' | 'unreadable_events_total'>>,
): { readonly reports: readonly UnreadableReport[]; readonly total: number } {
  const reports = item.unreadable_events ?? [];
  return { reports, total: item.unreadable_events_total ?? reports.length };
}

/** What the server says an item is about; an API older than this screen leaves the field out. */
export const subjectOf = (
  item: Partial<Pick<PaymentItem, 'about'>>,
): PaymentItem['about'] | undefined => item.about;

/**
 * Whether an item is about a payout. Without the server's word, an item that no request of the payment
 * names is taken for one: the careful side, because its text warns that money may have left.
 */
export const isAboutPayout = (payment: StaffPaymentResponse, item: PaymentItem): boolean => {
  const about = subjectOf(item);
  return about === undefined
    ? !requestsOf(payment).some((intent) => intent.reconciliation_item_id === item.id)
    : about === 'PAYOUT';
};

/** Whether an item can be closed: open, and no request of this payment behind it is still open. */
export const canClose = (payment: StaffPaymentResponse, item: PaymentItem): boolean =>
  item.status === 'OPEN' &&
  !requestsOf(payment).some(
    (intent) => intent.reconciliation_item_id === item.id && intent.resolution === null,
  );
