import type { StaffPaymentResponse } from '@fixora/api-client';

import { amountText, isSameAmount } from './money';
import {
  type PaymentIntent,
  type ProviderRequest,
  requestsOf,
  stateOf,
  subjectOf as aboutOf,
} from './offer';

/**
 * When the page offers to read a charge or a hold at the provider and to confirm that read (FIX-OPSW-008;
 * G-COM-005-12, G-COM-005-14, G-COM-005-15). Only the server decides: it also knows the provider's reports, whether an
 * answer can still come and who closed which item. A refund has its own rule (`refund-offer.ts`).
 */

export type ProviderRead = NonNullable<PaymentIntent['provider_read']>;
/**
 * `release`: the hold of an ended job that the provider refused to free, or answered with a charge
 * (G-COM-004-1). `reported`: a charge that only a report tells of, after the payment had ended or of the kept hold
 * of an ended job. It may be false. The same while a payment waits, once a read showed something that needs two people.
 * `raise`: a higher hold that the provider answered with "pending", or whose answer was lost (G-COM-002-16).
 */
export type ReadSubject = 'charge' | 'hold' | 'raise' | 'release' | 'reported';

export interface ReadOffer {
  readonly subject: ReadSubject;
  readonly request: ProviderRequest;
  /** Ask the provider now. A request that is still open keeps its ordinary question (`callOffer`). */
  readonly check: boolean;
  /**
   * The latest read, when it settles the request: the charge was made, or the hold is gone. For a charge
   * either one settles it, and `found` says which.
   */
  readonly confirm: ProviderRead | undefined;
}

const SETTLES: Readonly<Record<ReadSubject, readonly ProviderRead['found'][]>> = Object.freeze({
  charge: ['SUCCEEDED', 'DECLINED'],
  hold: ['DECLINED'],
  raise: ['SUCCEEDED'],
  release: ['SUCCEEDED', 'DECLINED'],
  // the server says what the read showed (`reported_charge.shown`)
  reported: [],
});

/** The provider answered this request with "pending", and nothing settled it since (G-COM-005-44). */
const isPending = ({ resolution, provider_answer }: ProviderRequest): boolean =>
  resolution === null && provider_answer.status === 'PENDING';

const newest = (intents: readonly PaymentIntent[]): PaymentIntent | undefined =>
  intents.reduce<PaymentIntent | undefined>(
    (last, intent) =>
      last === undefined || Date.parse(intent.asked_at) >= Date.parse(last.asked_at)
        ? intent
        : last,
    undefined,
  );

const wasSent = ({ provider_answer: { status } }: ProviderRequest): boolean =>
  status !== 'NOT_ASKED';

/**
 * The request for a new hold that made one of another amount than asked (ADR-0023 RH-14), while an item about it
 * is open: the payment goes on with its earlier hold, and nothing is charged or asked for until it is settled.
 */
function wrongNewHold(payment: StaffPaymentResponse): PaymentIntent | undefined {
  const request = newest(payment.intents.filter((i) => i.replaces_hold === true && wasSent(i)));
  if (request?.resolution !== 'RECONCILIATION') return undefined;
  const open = payment.reconciliation_items.filter((item) => item.status === 'OPEN');
  const { status, amount } = request.provider_answer;
  const otherAmount = status === 'CONFIRMED' && !isSameAmount(amount, request.amount);
  const refused = open.some(
    (item) => item.id === request.reconciliation_item_id && item.kind === 'PROVIDER_FACT_REFUSED',
  );
  return refused || (otherAmount && open.length > 0) ? request : undefined;
}

/** A newer hold took the place of the one that this request made (ADR-0023 RH-11). */
export const isEarlierHold = (
  payment: StaffPaymentResponse,
  request: Pick<ProviderRequest, 'asked_at'>,
): boolean =>
  payment.intents.some(
    (i) =>
      i.replaces_hold === true &&
      i.resolution === 'APPLIED' &&
      Date.parse(i.asked_at) > Date.parse(request.asked_at),
  );

/** Another hold than the charged one was charged as well: no command records a second charge of a payment. */
export const isSecondCharge = (payment: StaffPaymentResponse): boolean =>
  payment.capture !== null && payment.reported_charge?.shown === 'CHARGED';

/** Only a look at every hold of the customer settles this request (`not-taken.ts`, G-COM-005-15). */
const asksEveryHold = ({ intents }: StaffPaymentResponse, { operation_id }: ProviderRequest) =>
  intents.some((i) => i.operation_id === operation_id && i.not_taken?.every_hold === true);

const DOUBT: ReadonlySet<string> = new Set(['PROVIDER_ANSWER_CONFLICT', 'PROVIDER_CALL_MISMATCH']);

/**
 * A payment waits for its hold, and the provider’s words about it do not fit together: its answer and its report
 * disagree, or the number of the request had carried another one (G-COM-005-29).
 */
export const isHoldInDoubt = (payment: StaffPaymentResponse): boolean =>
  payment.state === 'AUTHORIZATION_PENDING' &&
  payment.reconciliation_items.some(
    // one about the customer record says nothing about the hold
    (item) => DOUBT.has(item.kind) && aboutOf(item) !== 'CUSTOMER_RECORD',
  );

/** The server says that no read at the provider settles this one, so nothing is offered (G-COM-005-29). */
export const isBeyondReading = (payment: StaffPaymentResponse): boolean =>
  payment.reported_charge !== null && payment.reported_charge.operation_id === null;

/**
 * The number of this request had already carried another one, so this one was never sent (G-COM-005-29). What the
 * provider answered under the number is about that other request.
 */
export const isNumberUsed = (
  payment: Pick<StaffPaymentResponse, 'reconciliation_items'>,
  { reconciliation_item_id: linked }: Pick<ProviderRequest, 'reconciliation_item_id'>,
): boolean =>
  linked !== null &&
  payment.reconciliation_items.some(
    ({ id, kind }) => id === linked && kind === 'PROVIDER_CALL_MISMATCH',
  );

function subjectOf(
  payment: StaffPaymentResponse,
): Pick<ReadOffer, 'subject' | 'request'> | undefined {
  if (stateOf(payment) === 'VOID_PENDING' && payment.reported_charge === null) {
    const request = requestsOf(payment).find((i) => i.command === 'ReleaseAuthorization');
    if (request === undefined || !wasSent(request)) return undefined;
    // open, it is asked about or sent again (`callOffer`)
    if (request.resolution === null && !isPending(request)) return undefined;
    return { subject: 'release', request };
  }
  if (payment.reported_charge !== null) {
    const { operation_id: asked } = payment.reported_charge;
    const request = requestsOf(payment).find((i) => i.operation_id === asked);
    return request === undefined ? undefined : { subject: 'reported', request };
  }
  if (payment.state === 'CAPTURE_PENDING') {
    const charges = payment.intents.filter((i) => i.command === 'CapturePayment');
    // the card can be charged once only, so the last request that was sent answers for every one
    const request = newest(charges.filter(wasSent));
    const otherOpen = charges.some((i) => i !== request && i.resolution === null);
    return request === undefined || otherOpen ? undefined : { subject: 'charge', request };
  }
  if (payment.state === 'AUTHORIZED') {
    const raise = newest(
      payment.intents.filter(
        (i) => i.command === 'AdjustAuthorization' && i.replaces_hold !== true,
      ),
    );
    // open, its question is the ordinary one (`callOffer`)
    if (raise?.resolution === null) return { subject: 'raise', request: raise };
    const request =
      payment.intents.find((i) => i.replaces_hold === true && isPending(i)) ??
      wrongNewHold(payment);
    return request === undefined ? undefined : { subject: 'hold', request };
  }
  if (payment.state !== 'AUTHORIZATION_PENDING') return undefined;
  const request = newest(
    payment.intents.filter((i) => i.command === 'AuthorizePayment' && wasSent(i)),
  );
  if (request === undefined) return undefined;
  const { status, amount } = request.provider_answer;
  // a hold of exactly the amount asked is not the wrong one, unless something else contradicts it
  const asAsked =
    status === 'CONFIRMED' && isSameAmount(amount, request.amount) && !isHoldInDoubt(payment);
  return asAsked ? undefined : { subject: 'hold', request };
}

export function readOffer(payment: StaffPaymentResponse): ReadOffer | undefined {
  const about = subjectOf(payment);
  if (about === undefined) return undefined;
  const { subject, request } = about;
  const { status } = request.provider_answer;
  // the hold was made as asked, so its request was applied: what is asked is what became of it since
  if (subject === 'reported') {
    const shown = payment.reported_charge?.shown ?? null;
    return {
      subject,
      request,
      // open, its question is the ordinary one (`callOffer`)
      check: !isPending(request),
      confirm:
        shown === null || isSecondCharge(payment) || asksEveryHold(payment, request)
          ? undefined
          : (request.provider_read ?? undefined),
    };
  }
  // applied, or its call may still answer
  if (request.resolution === 'APPLIED' || status === 'IN_PROGRESS') return undefined;
  // open with an answer on record: that answer goes the ordinary way
  const isOpen = status === 'UNKNOWN' || status === 'PENDING';
  if (request.resolution === null && !isOpen) return undefined;
  const read = request.provider_read;
  const check = request.resolution !== null;
  // the provider said that it was charged: a read that shows it gone does not take that back
  const contradicts =
    (subject === 'release' && status === 'DECLINED' && read?.found === 'DECLINED') ||
    // one hold that is gone says nothing about another one (G-COM-005-15)
    asksEveryHold(payment, request);
  const settles =
    read !== null &&
    (SETTLES[subject].includes(read.found) || (subject === 'hold' && read.hold_shown === 'MADE'));
  const confirm = settles && !contradicts ? read : undefined;
  return check || confirm !== undefined ? { subject, request, check, confirm } : undefined;
}

/**
 * The requests to free a hold that a new one took the place of, answered with "pending" and shown as done since
 * (G-COM-005-44). Whatever else happens to the payment, that hold is settled by itself.
 */
export const replacedReleaseOffers = (payment: StaffPaymentResponse): readonly ReadOffer[] =>
  requestsOf(payment).flatMap((request) =>
    request.command === 'ReleaseReplacedHold' &&
    isPending(request) &&
    request.provider_read?.found === 'DECLINED'
      ? [
          {
            subject: 'release' as const,
            request,
            check: false,
            confirm: request.provider_read,
          },
        ]
      : [],
  );

const FOUND: Readonly<Record<ReadSubject, Readonly<Record<ProviderRead['found'], string>>>> =
  Object.freeze({
    charge: Object.freeze({
      SUCCEEDED: 'The provider showed that the card was charged',
      DECLINED: 'The provider showed the hold as cancelled, so the card was not charged',
      NOTHING:
        'The provider did not show a charge of exactly this amount. That is no proof that the card was not charged',
    }),
    hold: Object.freeze({
      SUCCEEDED: 'The provider showed something unexpected about this hold. Tell the commerce lead',
      DECLINED: 'The provider showed that the hold is gone',
      NOTHING:
        'The provider did not show that the hold is gone. Cancel it at the provider or wait until it lapses, then ask again',
    }),
    raise: Object.freeze({
      SUCCEEDED: 'The provider showed that the hold now keeps the higher amount',
      DECLINED: 'The provider showed something unexpected about this hold. Tell the commerce lead',
      NOTHING: 'The provider did not show that this request raised the hold. Ask again later',
    }),
    reported: Object.freeze({
      SUCCEEDED: 'The provider showed that this hold was charged, so the report is true',
      DECLINED: 'The provider showed that the hold is gone and was not charged',
      NOTHING: 'The provider did not show what became of the hold. The report still counts',
    }),
    release: Object.freeze({
      SUCCEEDED: 'The provider showed that the hold was charged, with exactly this amount',
      DECLINED: 'The provider showed that the hold is gone',
      NOTHING:
        'The provider did not show that the hold is gone. It may still be on the card, or it may have been charged. Look at it at the provider',
    }),
  });

/** Of a refund whose request is still open (G-COM-002-16). */
const OF_REFUND: Readonly<Record<ProviderRead['found'], string>> = Object.freeze({
  SUCCEEDED: 'The provider showed this refund as paid',
  DECLINED: 'The provider showed that this refund failed',
  NOTHING: 'The provider did not show this refund as finished yet. Ask again later',
});

/** What the latest read showed of a hold that was reported as charged; `undefined` when nobody asked. */
export function reportedInWords(
  payment: StaffPaymentResponse,
  request: ProviderRequest,
): string | undefined {
  const reported = payment.reported_charge;
  const next =
    (reported?.holds_to_settle ?? 0) > 1
      ? '. The next check asks about another hold of this request'
      : '';
  if (reported?.shown === 'HELD') {
    return `The provider showed the hold still on the card and not charged${next}`;
  }
  if (reported?.shown === 'CHARGED' && isSecondCharge(payment)) {
    return `The provider showed that this hold was charged as well: ${amountText(reported.charged_amount)}. This payment already has a charge, so a second one cannot be recorded here. Tell the commerce lead now: the customer may have paid twice`;
  }
  if (reported?.shown === 'CHARGED') {
    return `The provider showed that this hold was charged: ${amountText(reported.charged_amount)}`;
  }
  if (reported?.holds_to_settle !== undefined && request.provider_read?.found === 'NOTHING') {
    return next === ''
      ? 'The provider did not show that this hold is gone. Cancel it at the provider or wait until it lapses, then ask again'
      : `The provider did not show that the hold it was asked about is gone. Cancel that one at the provider or wait until it lapses${next}`;
  }
  return readInWords(request, 'reported');
}

/** What a read of a refund found whose request is still open; `undefined` for a request of another kind. */
export const openRefundInWords = ({
  command,
  provider_read: read,
}: Pick<ProviderRequest, 'command' | 'provider_read'>): string | undefined =>
  command === 'RefundPayment' && read !== null ? OF_REFUND[read.found] : undefined;

const HOLD_SHOWN: Readonly<Record<NonNullable<ProviderRead['hold_shown']>, string>> = Object.freeze(
  {
    MADE: 'The provider showed the hold on the card, with exactly the amount asked for',
    CANCELED: 'The provider showed the hold as cancelled, so nothing is held on the card',
    UNFINISHED:
      'The provider showed that the hold was never completed, so nothing is held on the card',
  },
);

/** What a read of a charge or a hold found; `undefined` for a request of another kind. */
export function readInWords(
  intent: Pick<ProviderRequest, 'command' | 'provider_read' | 'replaces_hold'> &
    Partial<Pick<ProviderRequest, 'provider_answer'>>,
  subject?: ReadSubject,
): string | undefined {
  if (intent.provider_read === null) return undefined;
  const { found, hold_shown: holdShown } = intent.provider_read;
  if (subject !== undefined) return FOUND[subject][found];
  if (intent.command === 'CapturePayment') return FOUND.charge[found];
  if (intent.command === 'ReleaseAuthorization' || intent.command === 'ReleaseReplacedHold')
    return FOUND.release[found];
  if (intent.command === 'AuthorizePayment' || intent.replaces_hold === true) {
    if (holdShown !== undefined) return HOLD_SHOWN[holdShown];
    if (found === 'NOTHING' && intent.provider_answer?.status === 'PENDING') {
      return 'The provider did not show clearly what became of the hold. Ask again later';
    }
    return FOUND.hold[found];
  }
  return intent.command === 'AdjustAuthorization' ? FOUND.raise[found] : undefined;
}
