import type { StaffPaymentResponse } from '@fixora/api-client';

import { isSameAmount } from './money';
import { type PaymentIntent, type ProviderRequest, requestsOf, stateOf } from './offer';

/**
 * When the page offers to read a charge or a hold at the provider and to confirm that read (FIX-OPSW-008;
 * G-COM-005-12, G-COM-005-14, G-COM-005-15). Only the server decides: it also knows the provider's reports, whether an
 * answer can still come and who closed which item. A refund has its own rule (`refund-offer.ts`).
 */

export type ProviderRead = NonNullable<PaymentIntent['provider_read']>;
/** `release`: the hold of an ended job that the provider refused to free (G-COM-004-1). */
export type ReadSubject = 'charge' | 'hold' | 'release';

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
  release: ['DECLINED'],
});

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

function subjectOf(
  payment: StaffPaymentResponse,
): Pick<ReadOffer, 'subject' | 'request'> | undefined {
  if (stateOf(payment) === 'VOID_PENDING') {
    const request = requestsOf(payment).find((i) => i.command === 'ReleaseAuthorization');
    // open, it is asked about or sent again (`callOffer`)
    if (request === undefined || request.resolution === null || !wasSent(request)) return undefined;
    // "declined" says that the hold was charged: no read of it takes that back
    return request.provider_answer.status === 'DECLINED'
      ? undefined
      : { subject: 'release', request };
  }
  if (payment.state === 'CAPTURE_PENDING') {
    const charges = payment.intents.filter((i) => i.command === 'CapturePayment');
    // the card can be charged once only, so the last request that was sent answers for every one
    const request = newest(charges.filter(wasSent));
    const otherOpen = charges.some((i) => i !== request && i.resolution === null);
    return request === undefined || otherOpen ? undefined : { subject: 'charge', request };
  }
  if (payment.state !== 'AUTHORIZATION_PENDING') return undefined;
  const request = newest(
    payment.intents.filter((i) => i.command === 'AuthorizePayment' && wasSent(i)),
  );
  if (request === undefined) return undefined;
  const { status, amount } = request.provider_answer;
  // a hold of exactly the amount asked is not the wrong one
  const asAsked = status === 'CONFIRMED' && isSameAmount(amount, request.amount);
  return asAsked ? undefined : { subject: 'hold', request };
}

export function readOffer(payment: StaffPaymentResponse): ReadOffer | undefined {
  const about = subjectOf(payment);
  if (about === undefined) return undefined;
  const { subject, request } = about;
  const { status } = request.provider_answer;
  // applied, or its call may still answer
  if (request.resolution === 'APPLIED' || status === 'IN_PROGRESS') return undefined;
  // open with an answer on record: that answer goes the ordinary way
  if (request.resolution === null && status !== 'UNKNOWN') return undefined;
  const read = request.provider_read;
  const check = request.resolution !== null;
  const confirm = read !== null && SETTLES[subject].includes(read.found) ? read : undefined;
  return check || confirm !== undefined ? { subject, request, check, confirm } : undefined;
}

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
    release: Object.freeze({
      SUCCEEDED: 'The provider showed something unexpected about this hold. Tell the commerce lead',
      DECLINED: 'The provider showed that the hold is gone',
      NOTHING:
        'The provider did not show that the hold is gone. It may still be on the card, or it may have been charged. Look at it at the provider',
    }),
  });

/** What a read of a charge or a hold found; `undefined` for a request of another kind. */
export function readInWords(
  intent: Pick<ProviderRequest, 'command' | 'provider_read'>,
): string | undefined {
  if (intent.provider_read === null) return undefined;
  const { found } = intent.provider_read;
  if (intent.command === 'CapturePayment') return FOUND.charge[found];
  if (intent.command === 'ReleaseAuthorization') return FOUND.release[found];
  return intent.command === 'AuthorizePayment' ? FOUND.hold[found] : undefined;
}
