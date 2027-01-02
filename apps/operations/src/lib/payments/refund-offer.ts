import type { StaffPaymentResponse } from '@fixora/api-client';

import {
  COVERED_REFUND_ITEM,
  type ItemKindText,
  OWED_REFUND_ITEM,
  REFUND_IN_QUESTION_ITEM,
  REPLACED_REFUND_ITEM,
} from './labels';
import { amountText, isNoAmount } from './money';
import { isNotTaken } from './not-taken';
import { type PaymentIntent, type PaymentItem, isAboutPayout } from './offer';

/**
 * What a refund that did not go through offers (FIX-OPSW-008, the refund buttons). Only the server
 * decides: it also knows what the provider reported, who closed which item, and whether a call can
 * still answer. A request that is still open keeps the ordinary offer (`callOffer`).
 */

export type Refund = StaffPaymentResponse['refunds'][number];

export type RefundOffer =
  | { readonly request: undefined }
  | {
      /** The closed request of this refund. */
      readonly request: PaymentIntent;
      /**
       * The provider declined it, or did not take it (G-COM-005-17): send the same amount once more, as a
       * new refund. Whether it can have taken money is the server's answer (`DECLINE_NOT_PROVEN`).
       */
      readonly again: boolean;
      /** It was never sent: stop it, so that it no longer counts. */
      readonly withdraw: boolean;
      /** Ask the provider what it shows about it now. */
      readonly check: boolean;
      /** It is recorded as paid, and the server asks for the provider's list of refunds to be read again. */
      readonly list: boolean;
      /** The latest read, which shows it as paid: record that. */
      readonly confirm: ShownPaid | undefined;
      /** It is recorded as paid, and the latest read shows it as failed (G-COM-005-37): take the record back. */
      readonly failed?: ShownFailed;
      /** The provider answered it with "pending", and the latest read shows it as failed (G-COM-002-16). */
      readonly notPaid?: NonNullable<PaymentIntent['provider_read']>;
    };

/** What a read shows as paid, which may be another amount than Fixora asked for (G-COM-005-17). */
export interface ShownPaid {
  readonly read: NonNullable<PaymentIntent['provider_read']>;
  readonly amount: PaymentIntent['amount'];
  /** Another staff member than the one who asked the provider confirms it. */
  readonly needsTwo: boolean;
}

/** A read that shows a refund as failed which Fixora has recorded as paid. */
export interface ShownFailed {
  readonly read: NonNullable<PaymentIntent['provider_read']>;
}

/**
 * Only the server knows whether a paid refund can be confirmed, and by whom. An API older than this screen
 * leaves `refund_shown` out: it records exactly the amount that was asked for, and nothing else.
 */
function shownPaid(
  request: Omit<PaymentIntent, 'refund_shown'> & Partial<Pick<PaymentIntent, 'refund_shown'>>,
): ShownPaid | undefined {
  const { provider_read: read, refund_shown: shown, amount } = request;
  if (read === null) return undefined;
  if (shown === undefined) {
    return read.found === 'SUCCEEDED' ? { read, amount, needsTwo: false } : undefined;
  }
  return shown === null
    ? undefined
    : {
        read,
        amount: shown.amount,
        needsTwo: shown.needs_second_person,
      };
}

const NOTHING: RefundOffer = Object.freeze({ request: undefined });

export function refundOffer(payment: StaffPaymentResponse, refund: Refund): RefundOffer {
  const request = payment.intents.find((intent) => intent.refund_id === refund.id);
  if (request !== undefined && refund.in_question === true) {
    const { provider_read: read, refund_failed: failed } = request;
    return {
      request,
      again: false,
      withdraw: false,
      check: true,
      list: false,
      confirm: undefined,
      ...(read === null || failed === undefined ? {} : { failed: { read } }),
    };
  }
  if (request !== undefined && request.operation_id === payment.refund_list_operation_id) {
    return { request, again: false, withdraw: false, check: false, list: true, confirm: undefined };
  }
  if (request?.resolution === null && request.provider_answer.status === 'PENDING') {
    // its question is the ordinary one of an open request (`callOffer`)
    const { provider_read: read } = request;
    const confirm = shownPaid(request);
    const notPaid = read?.found === 'DECLINED' ? read : undefined;
    if (confirm === undefined && notPaid === undefined) return NOTHING;
    return {
      request,
      again: false,
      withdraw: false,
      check: false,
      list: false,
      confirm,
      ...(notPaid === undefined ? {} : { notPaid }),
    };
  }
  // paid, or its request is still open or was applied: nothing here is left to a person
  if (refund.status !== 'REQUESTED' || request?.resolution !== 'RECONCILIATION') return NOTHING;
  const { status } = request.provider_answer;
  const waiting = refund.failed_at === undefined;
  const notPaid = isNotTaken(request) || status === 'DECLINED' || status === 'NOT_APPLIED';
  const paid = shownPaid(request);
  const seemsPaid = paid !== undefined || request.provider_read?.found === 'SUCCEEDED';
  // a refund that was given up can still turn out to be paid, so it can still be checked
  const check = status !== 'NOT_ASKED' && status !== 'IN_PROGRESS';
  const offer = {
    request,
    again:
      waiting &&
      notPaid &&
      !seemsPaid &&
      refund.covered !== true &&
      refund.still_owed_amount === undefined,
    withdraw: waiting && status === 'NOT_ASKED',
    check,
    list: false,
    confirm: check ? paid : undefined,
  };
  return offer.again || offer.withdraw || offer.check ? offer : NOTHING;
}

export type OutsideRecord = NonNullable<Refund['outside_records']>[number];

/** G-COM-005-47: refunds that Fixora never asked for cover some of a refund, or all. The customer may have got both. */
export interface MadeByHand {
  readonly covered: Refund['amount'];
  /** What the customer still has to get beside that; `undefined` when it is nothing. */
  readonly stillOwed: Refund['amount'] | undefined;
}

export interface OutsideOffer {
  /** The most that can be written down or confirmed; `undefined` when nobody can say that it is owed now. */
  readonly owed: Refund['amount'] | undefined;
  readonly madeByHand?: MadeByHand;
  /** Written down by one staff member, and confirmed or withdrawn by nobody yet. */
  readonly waiting: OutsideRecord | undefined;
}

const waitingOf = (refund: Refund): OutsideRecord | undefined =>
  refund.outside_records?.find(({ standing }) => standing === 'WAITING');

/** Whether the customer still has to get money for this refund, and no bank may be giving it back. */
const isOwed = (refund: Refund, withBank: boolean): boolean =>
  refund.not_paid === 'OWED' && refund.covered !== true && !withBank;

/** Whether money of it can be recorded as given back another way: also when only one made by hand covers it. */
const canBeRecorded = (refund: Refund, withBank: boolean): boolean =>
  isOwed(refund, withBank) || (refund.outside_limit_amount !== undefined && !withBank);

/**
 * Why no refund of this payment is asked for or sent again now: a record that money was given back another way waits.
 * The server refuses it as well (`OUTSIDE_RECORD_WAITING`).
 */
export function settleFirst({ refunds }: StaffPaymentResponse): string | undefined {
  const waiting = refunds.flatMap((refund) => waitingOf(refund) ?? []);
  return waiting.length === 0
    ? undefined
    : `A staff member wrote down that the customer already got ${waiting.map((r) => `${amountText(r.amount)} another way on ${r.given_back_on}`).join(', and ')}. Settle that first, so that the customer does not get this money twice: another staff member confirms the record on this page, or it is withdrawn.`;
}

/**
 * G-COM-005-40: the provider did not pay a refund out, so staff may have given the money back another way. Only for
 * one that is still owed, or that a refund made by hand covers, and that was really sent; whether the provider can
 * still pay it is the server's answer. A record that waits stays here whatever became of the refund: people must
 * settle it.
 */
export function outsideOffer(
  payment: StaffPaymentResponse,
  refund: Refund,
): OutsideOffer | undefined {
  const request = payment.intents.find((intent) => intent.refund_id === refund.id);
  const waiting = waitingOf(refund);
  const isOpen =
    canBeRecorded(refund, isWithBank(payment)) &&
    request?.resolution === 'RECONCILIATION' &&
    !['NOT_ASKED', 'IN_PROGRESS'].includes(request.provider_answer.status);
  if (isOpen) {
    const { outside_limit_amount: limit, covered_by_hand_amount: covered } = refund;
    const stillOwed = isOwed(refund, false)
      ? (refund.still_owed_amount ?? refund.amount)
      : undefined;
    return limit === undefined || covered === undefined
      ? { owed: refund.still_owed_amount ?? refund.amount, waiting }
      : { owed: limit, waiting, madeByHand: { covered, stillOwed } };
  }
  return waiting === undefined ? undefined : { owed: undefined, waiting };
}

const DAY_MS = 86_400_000;

/** The server's rule for the day: a real one, not in the future, not before the refund was asked for. */
export function isDayGivenBack(typed: string, refund: Refund, now: Date): boolean {
  const at = new Date(`${typed}T00:00:00.000Z`);
  return (
    /^\d{4}-\d{2}-\d{2}$/u.test(typed) &&
    !Number.isNaN(at.getTime()) &&
    at.toISOString().slice(0, 10) === typed &&
    at.getTime() <= now.getTime() &&
    at.getTime() >= new Date(refund.requested_at).getTime() - 2 * DAY_MS
  );
}

/** "$30.00 on 2026-12-22", for every amount that two people recorded; empty when there is none. */
const outsideInWords = ({ given_back_outside: given = [] }: Refund): string =>
  given.map((g) => `${amountText(g.amount)} on ${g.given_back_on}`).join(' and ');

/** G-COM-005-49: the customer has more than was owed for other refunds. Fixora takes nothing off for it by itself. */
const overpaidInWords = ({ overpaid_amount: amount }: Refund): string | undefined =>
  amount === undefined
    ? undefined
    : `The customer already got ${amountText(amount)} on this payment beyond what was owed for other refunds. Check that before you give more money back`;

/**
 * The refunds already on the payment, so that the customer is not refunded twice by mistake. `again`:
 * the one that is about to be sent again, which is left out, as is one that was given up. One that ended while
 * the provider paid nothing is no second refund either. Money that was given back another way is named as such.
 */
export function alreadyListed(payment: StaffPaymentResponse, again?: Refund): string {
  // a declined one can be sent again itself, so another one beside it could give the money back twice
  const ended = (r: Refund): boolean =>
    r.covered === true ||
    r.taken_back === true ||
    (r.not_paid !== undefined &&
      payment.intents.find((i) => i.refund_id === r.id)?.provider_answer.status !== 'DECLINED');
  const { refunds } = payment;
  const others =
    again === undefined
      ? refunds.filter((r) => !ended(r))
      : refunds.filter((r) => r.id !== again.id && r.failed_at === undefined && !ended(r));
  const listed =
    others.length === 0
      ? ''
      : ` This payment already lists a refund of ${others.map((r) => amountText(r.amount)).join(', and one of ')}: confirm only if you mean another one.`;
  const outside = refunds.map(outsideInWords).filter((words) => words !== '');
  const told =
    outside.length === 0
      ? listed
      : `${listed} Fixora already gave the customer ${outside.join(' and ')} another way than to the card: confirm only if you mean more money than that.`;
  // the same amount stands at every refund that is owed
  const [overpaid] = refunds.flatMap((refund) => overpaidInWords(refund) ?? []);
  return overpaid === undefined ? told : `${told} ${overpaid}.`;
}

/** The bank gave money of this charge back, or may have: then nobody says that a refund is still owed whole. */
export const isWithBank = ({ dispute_return: byBank }: StaffPaymentResponse): boolean =>
  byBank !== null && (byBank.undecided || !isNoAmount(byBank.amount));

/**
 * OD-COM-002-05: somebody confirmed that a refund took nothing, and it is not given back yet. The server refuses
 * that person every further refund of the payment until it is. The page says so to everybody (D-9).
 */
export const isRefundJudged = (payment: StaffPaymentResponse): boolean =>
  payment.refunds.some(
    (refund) =>
      refund.completed_at === null &&
      payment.intents.some(
        (intent) =>
          intent.refund_id === refund.id && typeof intent.not_taken_by_user_id === 'string',
      ) &&
      refund.given_back !== true,
  );

/**
 * The words for the open item of a refund that was not paid: still owed, given back by another one, or recorded as
 * paid and said to have failed since. Not for one
 * of another refund that only waits. A request about a payout has a text of its own.
 */
export function refundItemText(
  payment: StaffPaymentResponse,
  item: PaymentItem,
): ItemKindText | undefined {
  if (
    item.kind === 'PROVIDER_ANSWER_CONFLICT' &&
    item.status === 'OPEN' &&
    payment.refunds.some((r) => r.in_question === true && r.id === item.refund_id)
  ) {
    return REFUND_IN_QUESTION_ITEM;
  }
  if (isItemOf(payment, item, (refund) => refund.not_paid === 'OWED')) {
    if (isWithBank(payment)) return undefined;
    const [overpaid] = payment.refunds.flatMap((refund) => overpaidInWords(refund) ?? []);
    return overpaid === undefined
      ? OWED_REFUND_ITEM
      : { ...OWED_REFUND_ITEM, before: `${overpaid}. ${OWED_REFUND_ITEM.before}` };
  }
  if (isItemOf(payment, item, (refund) => refund.given_back === true)) return COVERED_REFUND_ITEM;
  return isItemOf(payment, item, (refund) => refund.covered === true)
    ? REPLACED_REFUND_ITEM
    : undefined;
}

const isItemOf = (
  payment: StaffPaymentResponse,
  item: PaymentItem,
  which: (refund: Refund) => boolean,
): boolean =>
  item.status === 'OPEN' &&
  (item.kind === 'PROVIDER_NOT_APPLIED' || item.kind === 'PROVIDER_DECLINED') &&
  !isAboutPayout(payment, item) &&
  payment.refunds.some(
    (refund) =>
      which(refund) &&
      // an older server does not say which refund the item is about
      (item.refund_id === undefined || item.refund_id === refund.id),
  );

/** Of a record that nobody confirmed and whose refund is not owed any more. No full stop at the end. */
export const NOT_COUNTED = 'Not counted: check whether the customer got this money twice';

/** One refund in words. A refund that was given up is never shown as one that is still waited for. */
export function refundInWords(
  refund: Refund,
  at: (instant: string) => string,
  withBank = false,
): string {
  const outside = outsideInWords(refund);
  const words = cardRefundInWords(refund, at, withBank, outside !== '');
  const told =
    outside === '' ? words : `${words}. Given back another way than to the card: ${outside}`;
  const waiting = waitingOf(refund);
  return waiting === undefined || canBeRecorded(refund, withBank)
    ? told
    : `${told}. A record that ${amountText(waiting.amount)} was given back another way on ${waiting.given_back_on} was never confirmed. ${NOT_COUNTED}`;
}

function cardRefundInWords(
  refund: Refund,
  at: (instant: string) => string,
  withBank: boolean,
  /** Two people recorded that money of it was given back another way; that is said after these words. */
  outside: boolean,
): string {
  if (refund.completed_at !== null) {
    if (refund.in_question === true) {
      return `recorded as refunded ${at(refund.completed_at)}, but the provider said later that it failed. Check it below; the customer reads that Fixora is checking it`;
    }
    const asked =
      refund.asked_amount === undefined
        ? ''
        : ` (Fixora asked for ${amountText(refund.asked_amount)}, and the provider gave back this amount)`;
    return `refunded ${at(refund.completed_at)}${asked}`;
  }
  if (refund.taken_back === true && refund.in_question === true) {
    return 'recorded, then taken back because it failed, and the provider called it paid once more, or on its way, since. Do not refund the customer again. Ask the provider for all refunds of this payment; if it is still shown as paid, tell the commerce lead';
  }
  if (refund.taken_back === true && refund.failed_at !== undefined) {
    return `not refunded: Fixora never asked for it, it failed at the provider, and its record was taken back ${at(refund.failed_at)}`;
  }
  if (refund.failed_at !== undefined) {
    return `given up ${at(refund.failed_at)}, because it was sent again or withdrawn`;
  }
  if (refund.covered === true) {
    return refund.given_back === true
      ? outside
        ? 'did not go through, and the money was given back since'
        : 'did not go through, and another refund gave this money back'
      : 'did not go through, and a newer refund counts in its place: see that one';
  }
  if (refund.not_paid !== undefined) {
    if (refund.not_paid === 'CLOSED') return 'did not go through, and a staff member closed it';
    if (withBank) return 'did not go through';
    const owed =
      refund.still_owed_amount === undefined
        ? 'did not go through, and the customer still has to get it'
        : `did not go through. ${outside ? 'A part was given back since' : 'Another refund gave back a part'}, and the customer still has to get ${amountText(refund.still_owed_amount)}: ask for a new refund of that amount`;
    const overpaid = overpaidInWords(refund);
    return overpaid === undefined ? owed : `${owed}. ${overpaid}`;
  }
  return 'asked for, not known to be refunded';
}

/**
 * Fixora's fee of the charge, in the provider's own numbers (G-COM-005-41): a refund that failed later does not
 * have to bring its share back, and nothing here works it out.
 */
export function feeAtProviderInWords(
  payment: StaffPaymentResponse,
  at: (iso: string) => string,
): string | undefined {
  const fee = payment.provider_platform_fee;
  if (fee === undefined) return undefined;
  const taken = `${amountText(fee.taken_amount)} taken`;
  const words = isNoAmount(fee.returned_amount)
    ? `${taken}, and nothing of it went back to the company`
    : `${taken}. ${amountText(fee.returned_amount)} of it went back to the company with refunds, so Fixora keeps ${amountText(fee.kept_amount)}`;
  const failed = payment.refunds.some((refund) => refund.not_paid !== undefined);
  const stays =
    failed && !isNoAmount(fee.returned_amount)
      ? ' When a refund does not go through after all, the part of the fee it sent back can stay with the company.'
      : '';
  const paidSince = payment.refunds.some(
    (refund) =>
      refund.completed_at !== null && Date.parse(refund.completed_at) > Date.parse(fee.read_at),
  );
  const again = paidSince ? ' A refund was paid since; check again.' : '';
  return `${words}. As the provider showed it ${at(fee.read_at)}.${again}${stays}`;
}
