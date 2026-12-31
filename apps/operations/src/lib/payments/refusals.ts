import { type ApiFailure, isOutcomeUnknown } from '@fixora/api-client';

import { RECENT_SIGN_IN_CODE } from '../access';
import { REFUSAL_COPY, type RefusalCopy, type RefusalId, refusalOf } from '../review/refusals';
import type { LostSubject } from './lost-records';

/**
 * What the server's refusal of a payment or payout call means on screen (FIX-OPSW-008 D-8). The stable
 * `code` and its closed detail are read, never the `message`. Each Commerce code the routes answer, and
 * each closed detail, has its own id and plain text (`refusals.test.ts` holds them to Commerce's own
 * lists); an unknown detail falls back to its code's text and an unknown code to the shared mapping,
 * which denies by default.
 *
 * No rule is worked out here (D-9): who may release a payout is the server's answer, shown in words.
 *
 * Effects: `keep`, `refetch` (the record is not as shown: read again), `second_factor`, `step_up` (a
 * sign-in from the last 15 minutes is needed) or `retry`.
 */

export type PaymentRefusalEffect = 'keep' | 'refetch' | 'second_factor' | 'step_up' | 'retry';

export interface PaymentRefusal {
  readonly id: string;
  readonly effect: PaymentRefusalEffect;
  /** The support reference: the correlation identifier of the call. */
  readonly reference: string;
  /** The closed eligibility reasons of a refused payout. */
  readonly reasons?: readonly string[];
  /**
   * The server looked at this very request and answered it for good (D-15). False when the outcome is
   * not known, and for a refusal given before the request was looked at (the sign-in, the access, the
   * request rate): that one says nothing of an earlier attempt.
   */
  readonly settled: boolean;
  /**
   * The refused request had an earlier attempt with no answer (D-15): what it was, so that the notice
   * says what became of that attempt.
   */
  readonly earlier?: KeptKind;
}

export type KeptKind = 'refund' | 'payout';

interface Entry extends RefusalCopy {
  readonly effect: PaymentRefusalEffect;
}

const entry = (effect: PaymentRefusalEffect, title: string, body: string): Entry =>
  Object.freeze({ effect, title, body });

const NOTHING = 'Nothing was changed.';
/** A charge that may have been made is settled by people, from the provider's own records. */
const STAYS_WITH_STAFF =
  'It stays with staff: look the payment up in the provider’s own records, then tell the commerce lead what they show. Nothing was changed.';
/** Said of every request without a clear answer: it may have moved money. */
const MAY_BE_DONE =
  'If you were sending something, its result is not known yet: it may have been done, so do not ask for it a second time. Read the record again. If it does not show what you asked for, tell the commerce lead with the reference below. What you typed is kept.';
const NO_ANSWER: readonly string[] = ['unconfirmed', 'timeout', 'unavailable', 'offline'];
const READ_AGAIN = 'The record was read again; check what you see before you act.';

/** One text per code. The id is the code in lower case without its prefix. */
const BY_CODE: Readonly<Record<string, Entry>> = Object.freeze({
  [RECENT_SIGN_IN_CODE]: entry(
    'step_up',
    'Sign in again to confirm it is you',
    'This step needs a sign-in from the last 15 minutes. Sign in again, then confirm once more. The server did not start the request.',
  ),
  VERSION_CONFLICT: entry(
    'refetch',
    'The record changed since you opened it',
    `${READ_AGAIN} What you typed is kept, and nothing was overwritten.`,
  ),
  IDEMPOTENCY_KEY_REUSED: entry(
    'refetch',
    'This request could not be sent safely',
    `The server holds another request under the same code. ${READ_AGAIN}`,
  ),
  COMMERCE_REQUEST_INVALID: entry(
    'keep',
    'The server did not accept what was sent',
    `Check the fields. What you typed is kept. ${NOTHING}`,
  ),
  COMMERCE_IDEMPOTENCY_MISMATCH: entry(
    'refetch',
    'This request could not be sent safely',
    `The server holds another request under the same code. ${READ_AGAIN}`,
  ),
  COMMERCE_PORT_UNAVAILABLE: entry(
    'retry',
    'A record this needs could not be read',
    `The server could not reach something it must check first. Try again in a moment. ${NOTHING}`,
  ),
  COMMERCE_PROVIDER_NOT_CONFIGURED: entry(
    'keep',
    'No payment provider is set up here',
    `This environment has no payment provider, so nothing can be asked of one. ${NOTHING}`,
  ),
  COMMERCE_POLICY_NOT_CONFIGURED: entry(
    'keep',
    'A rule this needs has no version in force',
    `The owners must approve a version of the rule first. Tell the commerce lead. ${NOTHING}`,
  ),
  COMMERCE_APPROVED_PRICE_UNAVAILABLE: entry(
    'refetch',
    'The approved price could not be established',
    `The server found no single approved price for this work order. ${NOTHING}`,
  ),
  COMMERCE_PARTIES_UNAVAILABLE: entry(
    'keep',
    'The customer or the company could not be established',
    `The server could not tell who pays or who is paid. ${NOTHING}`,
  ),
  COMMERCE_INTENT_NOT_FOUND: entry(
    'refetch',
    'That provider request was not found',
    `This record holds no such request. ${READ_AGAIN}`,
  ),
  COMMERCE_INVALID_STATE_TRANSITION: entry(
    'refetch',
    'The record is no longer in the state this action needs',
    `Someone, or an answer from the provider, moved it. ${READ_AGAIN}`,
  ),
  COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE: entry(
    'refetch',
    'This action is not possible in the current state',
    READ_AGAIN,
  ),
  COMMERCE_PRECONDITION_NOT_MET: entry(
    'refetch',
    'A condition this needs is not met',
    `${NOTHING} ${READ_AGAIN}`,
  ),
  COMMERCE_ACTOR_NOT_PERMITTED: entry(
    'keep',
    'You may not do this for this payment',
    `The person who pays, and people of the company being paid, cannot act here. Ask another staff member. ${NOTHING}`,
  ),
  COMMERCE_PROVIDER_FACT_REQUIRED: entry(
    'refetch',
    'This needs an answer from the provider first',
    `Ask the provider about the open request. ${NOTHING}`,
  ),
  COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED: entry(
    'refetch',
    'The provider’s answer does not settle this',
    `The outcome is still not known. ${NOTHING}`,
  ),
  COMMERCE_AMOUNT_NOT_ALLOWED: entry(
    'refetch',
    'That amount is not allowed',
    `${NOTHING} What you typed is kept.`,
  ),
  COMMERCE_PAYOUT_NOT_ELIGIBLE: entry(
    'refetch',
    'This payout cannot be sent yet',
    'The server checked every condition again and at least one does not hold. Nothing was sent.',
  ),
  COMMERCE_RECONCILIATION_NOT_APPLICABLE: entry(
    'refetch',
    'There is nothing to settle here now',
    READ_AGAIN,
  ),
  COMMERCE_PAYMENT_NOT_FOUND: entry(
    'refetch',
    'That payment was not found',
    'Check the identifier.',
  ),
  COMMERCE_PAYOUT_NOT_FOUND: entry('refetch', 'That payout was not found', 'Check the identifier.'),
  COMMERCE_RECONCILIATION_ITEM_NOT_FOUND: entry(
    'refetch',
    'That open item was not found',
    `Nothing was closed. ${READ_AGAIN}`,
  ),
  COMMERCE_PAYEE_NOT_FOUND: entry('keep', 'That company was not found', 'Check the identifier.'),
  COMMERCE_PAYEE_NOT_ONBOARDED: entry(
    'keep',
    'This company has no account at the provider',
    `A setup address belongs to an account, and none is stored for this company. If an open item on the payments page is about it, settle that first. Otherwise tell the commerce lead. ${NOTHING}`,
  ),
  COMMERCE_PAYEE_ALREADY_ONBOARDED: entry(
    'refetch',
    'This company has its account already',
    `No second account is made. ${READ_AGAIN} If the company still needs its setup address, make a new one here. ${NOTHING}`,
  ),
  COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE: entry(
    'refetch',
    'The payment setup did not start this time',
    `The payment provider did not take the request, or an earlier one is still being answered. ${READ_AGAIN} You can try once more: no second account is made. If it is refused again, tell the commerce lead with the reference below.`,
  ),
  COMMERCE_PAYEE_SETUP_FINISHED: entry(
    'keep',
    'This company has finished its setup',
    `The provider says that the company’s account is ready, so it needs no setup address. ${NOTHING}`,
  ),
  COMMERCE_PAYEE_PAYOUTS_NOT_HELD: entry(
    'keep',
    'The setup is finished, but one setting at the provider is wrong',
    `The provider does not confirm that it waits for Fixora before it sends money to this company. A new setup address does not change that. Tell the commerce lead with the reference below: the setting is changed on the provider’s own pages. ${NOTHING}`,
  ),
  COMMERCE_PAYEE_ONBOARDING_HELD: entry(
    'keep',
    'An open item about this company’s account comes first',
    `Settle it on the payments page, under “Company accounts that need a person”. ${NOTHING}`,
  ),
  COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE: entry(
    'retry',
    'The provider gave no setup address',
    'No address was made that you could hand over. Try again in a moment. If it keeps happening, tell the commerce lead with the reference below.',
  ),
  COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED: entry(
    'keep',
    'No setup address can be made for this company now',
    'The provider refused, or making setup addresses is switched off here. Trying again will not help. Tell the commerce lead with the reference below.',
  ),
  COMMERCE_WRITE_CONFLICT: entry(
    'refetch',
    'Someone else changed this at the same moment',
    READ_AGAIN,
  ),
  COMMERCE_WRITE_REJECTED: entry(
    'keep',
    'The server could not save this',
    'Read the record again before you act. If it keeps happening, tell the commerce lead with the reference below.',
  ),
});

/** The details a code may carry: the field that holds it, and one text per closed value. */
const BY_DETAIL: Readonly<
  Record<string, { readonly field: string; readonly of: Readonly<Record<string, Entry>> }>
> = Object.freeze({
  COMMERCE_REQUEST_INVALID: {
    field: 'problem',
    of: Object.freeze({
      REASON_LOOKS_LIKE_CARD_NUMBER: entry(
        'keep',
        'The reason holds what looks like a card number',
        `Remove it and send again. A long reference number is sometimes refused by chance: write only its last four digits. ${NOTHING}`,
      ),
    }),
  },
  COMMERCE_PRECONDITION_NOT_MET: {
    field: 'precondition',
    of: Object.freeze({
      NO_AUTHORIZATION: entry(
        'refetch',
        'There is no hold on the card',
        `Nothing can be charged without one. ${NOTHING}`,
      ),
      HOLD_NOT_CURRENT: entry(
        'refetch',
        'The hold is not for the price that is approved now',
        `The approved price changed after the card was held. The hold must be updated before the card can be charged. ${NOTHING}`,
      ),
      SCOPE_VERSION_ALREADY_HELD: entry(
        'refetch',
        'The card is already held for this price',
        NOTHING,
      ),
      CAPTURE_ALREADY_RECORDED: entry(
        'refetch',
        'This payment was already charged',
        `A payment is charged once. ${NOTHING}`,
      ),
      NO_CAPTURE: entry('refetch', 'This payment was never charged', NOTHING),
      REFUND_UNKNOWN: entry(
        'refetch',
        'That refund is not on record for this payment',
        `Tell the commerce lead. ${NOTHING}`,
      ),
      REFUND_NOT_REQUESTED: entry(
        'refetch',
        'That refund is not waiting any more',
        `It was paid, replaced or withdrawn already. ${NOTHING}`,
      ),
      REFUND_SENT: entry(
        'refetch',
        'This refund was sent to the provider',
        `Only a refund that was never sent can be withdrawn. The customer may have the money. ${NOTHING}`,
      ),
      REFUND_REQUEST_OPEN: entry(
        'refetch',
        'This refund may still be sent',
        `It is waiting to go to the provider. Look again in a few minutes. If this does not change, check the refund with the provider. ${NOTHING}`,
      ),
      FULL_REFUND_FROM_CAPTURED: entry(
        'keep',
        'The whole charge cannot be refunded in one step',
        `The server allows a first refund of less than the whole charge. If the provider already gave back the whole charge, tell the commerce lead. ${NOTHING} What you typed is kept.`,
      ),
      DISPUTE_UNKNOWN: entry('refetch', 'That dispute is not recorded', NOTHING),
      DISPUTE_REPORTED: entry(
        'refetch',
        'The provider reported a dispute of this charge',
        `An open item about it must be handled first. If no item is open and this page still says that the outcome is not clear, use “Check the disputes at the provider”: only what it shows lets a refund go. ${NOTHING}`,
      ),
      SECOND_PERSON_NEEDED: entry(
        'keep',
        'Another staff member must do this',
        'You proposed this charge for unfinished work, or you asked for this payout first, or for a check of this payment’s disputes, or you closed an item of this payment about a dispute, or about a charge or refund whose outcome was in doubt, or an item about a refund that matches no payment, or about a payout report that names none of ours, or about two answers about this payout that disagree, or you stated or confirmed how such an item ended outside Fixora, or you confirmed that the card was not charged, that an earlier refund paid nothing, or that a stuck earlier try of this payout failed, or what the provider shows of a refund of this payment, or you are the only one who checked an earlier refund whose outcome was in doubt. So the server does not let you send its payout, charge the card again, or ask for or send a refund, yourself. Ask a staff member who did none of these. When two of you settled such an item together, that is a third colleague; if there is none, tell the commerce lead. Nothing was sent.',
      ),
      PAYEE_SET_UP_BY_YOU: entry(
        'keep',
        'Another staff member must send this payout',
        'You helped to set up this company’s bank account with the payment provider: you started it, asked for a new setup link, or repaired it. So that no one person can both set up an account and send money to it, ask a staff member who did none of these. Nothing was sent.',
      ),
      PAYOUT_SENT_BY_YOU: entry(
        'keep',
        'Another staff member must do this setup',
        'You have already sent a payout to this company, or sent one again. So that no one person can both set up a company’s bank account and send money to it, ask a staff member who has never sent this company a payout. Nothing was asked for.',
      ),
      EARLIER_ANSWER_IN_CONFLICT: entry(
        'refetch',
        'The provider gave two different answers about an earlier request',
        'The money may already have been sent, so this payout or refund cannot be asked for yet. A person must look at the earlier one at the provider first, then close the open item on the payment’s page. Nothing was sent.',
      ),
      REPEAT_NOT_APPLICABLE: entry(
        'refetch',
        'This payout cannot be sent again',
        `That is possible only while the provider was too busy or could not be reached, and nobody is already sending it again. ${READ_AGAIN} Nothing was sent.`,
      ),
      REPEAT_WINDOW_OVER: entry(
        'refetch',
        'It is too late to send this payout again',
        'It can be sent again only within 23 hours of the first request. After that the provider may no longer recognise the first one, and the company could be paid twice. Tell the commerce lead. Nothing was sent.',
      ),
      JUDGED_AT_UNKNOWN_TIME: entry(
        'refetch',
        'Nobody can send this payout again here',
        'Whoever sent it first also closed an item about it, and Fixora did not keep the time of that. So it cannot tell whether that person knew something new. Look this payout up in the provider’s own records. If it is there, have the provider send its report again: Fixora then follows it. If it is not there, tell the commerce lead. Nothing was sent.',
      ),
      PROVIDER_REPORTED: entry(
        'refetch',
        'The provider reported something about this payout',
        'The money may already have been sent, so the payout cannot be sent again. A person must look it up in the provider’s own records first. Nothing was sent.',
      ),
      EARLIER_REQUEST_UNDECIDED: entry(
        'refetch',
        'It is not certain what became of an earlier request',
        `An earlier request of the same kind may still have gone through, so asking again could hold the card, refund or pay out twice. The provider may still answer it, or may never answer it; pressing again does not change that. If the payment has an open item, look the earlier request up in the provider’s own records, then close that item. If there is no item, or closing it changes nothing, tell the commerce lead. ${NOTHING}`,
      ),
      PAYOUT_REPORT_UNMATCHED: entry(
        'refetch',
        'The company may already have this money',
        'The provider reported a payout to this company that matches none of ours, so paying again could pay twice. Look it up in the provider’s own records. The list of open items shows it under “A payout was reported that matches none of ours”, a few minutes after the report came. When you know what that payout was for, close the item there; another staff member then sends this payout again. If the money was meant for this payout, do not send it again: tell the commerce lead. Nothing was sent.',
      ),
      UNMATCHED_DISPUTE_OPEN: entry(
        'refetch',
        'A dispute that matches no payment comes first',
        'The provider reported a dispute that Fixora cannot match to a payment. It could be about this payout, so no payout is sent until a person has looked at it. The page Payments shows it under “Reports that match no payment”, about 15 minutes after the report came. Find out at the provider which job it is about, close the item there, and send this payout again. If you cannot find out, ask the commerce lead before you close it. Nothing was sent.',
      ),
      EARLIER_REFUND_NOT_CHECKED: entry(
        'refetch',
        'Check the earlier refund first',
        `An earlier refund of this payment did not go through, but the provider may still have paid it, or the provider’s list of refunds did not match the one here. On the payment’s page use “Check with the provider” beside that refund, or “Check all refunds of this payment with the provider”. Another person than the one who asks for the new refund should check. When the provider shows that nothing else was paid, ask again. If the check changes nothing, or shows a refund that is not listed here, tell the commerce lead: the customer may already have the money. ${NOTHING}`,
      ),
      CHARGE_REPORTED: entry(
        'refetch',
        'The provider reported that this charge was made',
        `The card may already have been charged, by this request or for an earlier payment of the same job, so it is not charged again. ${STAYS_WITH_STAFF}`,
      ),
      REFUND_REPORTED_PAID: entry(
        'refetch',
        'The provider reported that this refund was paid',
        `The customer may already have the money, so the refund cannot be sent again. Use “Check with the provider” on the payment’s page. When it shows the refund as paid, confirm that there. If it shows another amount, tell the commerce lead. If there is no such button, because Fixora has no record of sending the refund, tell the commerce lead. ${NOTHING}`,
      ),
      REFUND_COVERED: entry(
        'refetch',
        'Another refund stands in for this one',
        `The money was already given back, or a newer refund counts in its place. So this one is not sent again: the customer would get the money twice. If an item about it is still open, close it. If the customer should get more, ask for a new refund. ${NOTHING}`,
      ),
      REFUND_PARTLY_COVERED: entry(
        'refetch',
        'A part of this money was already given back',
        `Sending all of it again would give the customer too much. Ask for a new refund of what is left: the page says how much. ${NOTHING}`,
      ),
      REFUND_NOT_OWED: entry(
        'refetch',
        'Nothing is owed for this refund now',
        `The money was given back since, or a staff member closed this refund. Look at the refunds on this page. ${NOTHING}`,
      ),
      MORE_THAN_OWED: entry(
        'refetch',
        'That is more than the customer still has to get',
        `The page says how much is left for this refund. Write down no more than that. ${NOTHING} What you typed is kept.`,
      ),
      REFUND_NEVER_SENT: entry(
        'refetch',
        'This refund was never sent to the provider',
        `So the customer can still get the money on the card: withdraw this refund on this page, then ask for a new one. ${NOTHING}`,
      ),
      OUTSIDE_RECORD_REPLACED: entry(
        'refetch',
        'This record is not waiting any more',
        `It was confirmed or withdrawn already, or a newer one was written in its place. ${READ_AGAIN} ${NOTHING}`,
      ),
      OUTSIDE_RECORD_WAITING: entry(
        'refetch',
        'First settle what was given back another way',
        `A staff member wrote down that the customer got money of this payment back another way, and nobody has confirmed or withdrawn that yet. The page shows the amount and the day. Until then no refund of this payment is asked for or sent. ${NOTHING}`,
      ),
      DECLINE_NOT_PROVEN: entry(
        'refetch',
        'It is not certain that the earlier charge or refund took no money',
        `It was sent more than once, or its answer does not settle it, so the money may have moved. Use “Check with the provider” on the payment’s page. When it shows that no money was taken, another staff member confirms that there, and then it can be tried again. If there is nothing to check or to confirm, look the payment up in the provider’s own records and tell the commerce lead what they show. ${NOTHING}`,
      ),
      RECONCILIATION_ITEM_OPEN: entry(
        'refetch',
        'Another open item about this payment comes first',
        `Look at that item and close it on the payment’s page. Then the charge or refund can be tried again, if it is still needed. ${NOTHING}`,
      ),
      HOLD_LAPSED: entry(
        'refetch',
        'The hold on the card is too old to charge',
        `The provider keeps a hold for a limited time only, and trying again cannot bring it back. If the page offers to check the charge with the provider, do that: when the hold is shown as gone, confirm it, and the customer can enter a card again. If no charge was ever sent, closing the last open item ends the payment in the same way. In every other case tell the commerce lead. ${NOTHING}`,
      ),
      EARLIER_HOLDS_NEED_REVIEW: entry(
        'refetch',
        'Two earlier card holds for this job must be looked at first',
        `The provider did not take them. A staff member must close every open item of those payments; then the customer can enter a card again. ${NOTHING}`,
      ),
      // FIX-COM-005: the decision about a kept hold
      HOLD_NOT_KEPT: entry(
        'refetch',
        'No hold of an unfinished job waits for a decision',
        `The hold may have been charged or freed already, or it has ended, or the job was not ended after work was started. ${NOTHING}`,
      ),
      WORK_COMPLETED: entry(
        'refetch',
        'The work was completed',
        `The ordinary charge at the approved price applies, so there is nothing to decide here. ${NOTHING}`,
      ),
      WORK_START_NOT_KNOWN: entry(
        'refetch',
        'Nothing shows for certain that work was started',
        `Without that nothing can be charged. The hold can be freed. ${NOTHING}`,
      ),
      PROBLEM_REPORT_OPEN: entry(
        'refetch',
        'A problem report or dispute about this job is open',
        `It must be closed first. ${NOTHING}`,
      ),
      EVIDENCE_NOT_FOUND: entry(
        'refetch',
        'That record does not belong to this job',
        `It may have been removed or corrected meanwhile. Take the proposal back and choose another record. ${NOTHING}`,
      ),
      DECISION_OPEN: entry(
        'refetch',
        'There is a decision about this hold already',
        `A proposed charge must be confirmed or taken back first, and a decided one must have its answer from the provider. ${NOTHING}`,
      ),
      DECISION_ENDED: entry(
        'refetch',
        'That proposal is not open any more',
        `Somebody confirmed it or took it back. ${NOTHING}`,
      ),
      AMOUNT_NOT_AS_SEEN: entry(
        'refetch',
        'The amount is not the one you saw',
        `Your page showed another amount than the one a colleague wrote down. ${READ_AGAIN} ${NOTHING}`,
      ),
      PROVIDER_REFERENCE_MISMATCH: entry(
        'refetch',
        'The provider’s answer is about another payout or refund',
        `Tell the commerce lead. ${NOTHING}`,
      ),
    }),
  },
  COMMERCE_AMOUNT_NOT_ALLOWED: {
    field: 'rule',
    of: Object.freeze({
      CURRENCY_MISMATCH: entry('keep', 'The amount is in another currency', NOTHING),
      NOT_POSITIVE: entry('keep', 'The amount must be more than zero', NOTHING),
      HOLD_NOT_RAISED: entry('refetch', 'The new hold is not higher than the last one', NOTHING),
      CAPTURE_NOT_HELD_PRICE: entry(
        'refetch',
        'The amount held is not the approved price',
        `The server charges only the exact amount held. ${NOTHING}`,
      ),
      CHARGE_ABOVE_LIMIT: entry(
        'refetch',
        'That is more than can be charged',
        `It can be no more than the hold on the card, nor than the price the customer approved. ${NOTHING} What you typed is kept.`,
      ),
      REFUND_EXCEEDS_REFUNDABLE: entry(
        'keep',
        'That is more than can still be refunded',
        `Refunds together cannot be more than what was charged, and a refund still open counts. If this refund was already made at the provider, tell the commerce lead. ${NOTHING} What you typed is kept.`,
      ),
      DISPUTE_EXCEEDS_CAPTURED: entry(
        'refetch',
        'The dispute is for more than was charged',
        `Tell the commerce lead. ${NOTHING}`,
      ),
      PROVIDER_AMOUNT_MISMATCH: entry(
        'refetch',
        'The provider’s amount is not the amount asked for',
        `Tell the commerce lead. ${NOTHING}`,
      ),
      RECORDED_ASK_MISMATCH: entry(
        'refetch',
        'The request on record is for another amount',
        `Tell the commerce lead. ${NOTHING}`,
      ),
    }),
  },
  COMMERCE_APPROVED_PRICE_UNAVAILABLE: {
    field: 'reason',
    of: Object.freeze({
      WORK_ORDER_UNKNOWN: entry('refetch', 'The work order was not found', NOTHING),
      ASSIGNMENT_TAKEN_BACK: entry(
        'refetch',
        'This company no longer has the job',
        `The job was taken over or cancelled before the work was completed, so nothing new can be charged for this company. ${NOTHING}`,
      ),
      ASSIGNMENT_END_UNKNOWN: entry(
        'refetch',
        'It is not clear whether this company still has the job',
        `Tell the commerce lead. ${NOTHING}`,
      ),
      SCOPE_NOT_CONFIRMED: entry('refetch', 'The customer has not approved the work', NOTHING),
      PRICE_NOT_RECORDED: entry('refetch', 'The approved work has no price', NOTHING),
      CHANGE_PENDING: entry(
        'refetch',
        'A change to the work is waiting for the customer',
        `Wait until it is answered. ${NOTHING}`,
      ),
      CURRENCY_MISMATCH: entry(
        'refetch',
        'The approved price is in another currency',
        `Tell the commerce lead. ${NOTHING}`,
      ),
    }),
  },
  COMMERCE_RECONCILIATION_NOT_APPLICABLE: {
    field: 'reason',
    of: Object.freeze({
      RESOLVED: entry(
        'refetch',
        'This is already settled, or cannot be settled this way now',
        `Somebody else, or a new report from the provider, may have come first. ${READ_AGAIN} If the payment or payout still waits, tell the commerce lead.`,
      ),
      NOT_UNMATCHED: entry(
        'refetch',
        'This item belongs to a payment or a payout',
        `It can only be closed on that payment’s page. ${NOTHING}`,
      ),
      NOTHING_TO_SEND: entry(
        'refetch',
        'There is no refund to send again',
        `Only a request the provider did not take, and which is still open, can be sent again. A first hold never can: the customer enters a card again. ${NOTHING}`,
      ),
      NOTHING_TO_CONFIRM: entry(
        'refetch',
        'There is no provider answer to confirm',
        `Ask the provider first, and read what it shows. ${NOTHING}`,
      ),
      NOT_CONFIRMABLE: entry(
        'refetch',
        'That answer cannot be confirmed by a person',
        `Tell the commerce lead. ${NOTHING}`,
      ),
      EVENT_NOT_RECORDED: entry(
        'refetch',
        'The provider’s report is not on record for this payment',
        `Ask the provider again. ${NOTHING}`,
      ),
      OPEN: entry(
        'refetch',
        'The outcome is still not known',
        `Ask the provider again later. ${NOTHING}`,
      ),
      INTENT_OPEN: entry(
        'refetch',
        'The request behind this item is still open',
        `Settle it first. If the item is about a lost customer record or a company’s account, look for that record: the buttons are beside the item. If the provider did not take the request, send it again first: the item can be closed only when it is too late for that, or when the provider refused the request. If it is about a hold, a charge, a refund or a payout, ask the provider about it on the page of the payment or of the payout. If neither is offered, tell the commerce lead. ${NOTHING}`,
      ),
      OUTSIDE_NEEDS_TWO: entry(
        'refetch',
        'One person cannot close this item',
        `It says that money may be in the wrong place. Read the page again: either a step on it settles the item, or one person states how it ended at the provider and another person confirms. ${NOTHING}`,
      ),
      ONE_PERSON_CLOSES: entry(
        'refetch',
        'This item needs no second person any more',
        `What it is about changed since. Read the page again, and close the item there. ${NOTHING}`,
      ),
      ALREADY_STATED: entry(
        'refetch',
        'A colleague already stated how this ended',
        `Read that statement, look at the provider yourself, and confirm it if you find the same. If it is wrong, the person who stated it takes it back first. ${NOTHING}`,
      ),
      STATEMENT_REPLACED: entry(
        'refetch',
        'That statement does not wait any more',
        `It was taken back, replaced or confirmed since. Read the page again. ${NOTHING}`,
      ),
      FINDING_NOT_AS_SEEN: entry(
        'refetch',
        'The statement is not the one you saw',
        `Your page showed another finding than the one your colleague stated. Read the page again and check the statement before you confirm it. ${NOTHING}`,
      ),
      STATEMENT_VOID: entry(
        'refetch',
        'Something changed since this was stated',
        `A new report or finding came in, or the person who stated it no longer works here, so the statement no longer counts. Look at the provider again, state what you see now, and ask a colleague to confirm it. ${NOTHING}`,
      ),
      OWN_ACT: entry(
        'keep',
        'A colleague who had no part in this must confirm it',
        `You asked for the money this item is about, sent it once more, or recorded what became of it. Ask a colleague who did none of this. If the only other colleague is the one who stated it, that person can take the statement back; then you state it and that person confirms. If no such colleague is left, leave it open and tell the commerce lead. ${NOTHING}`,
      ),
      NOT_YOUR_STATEMENT: entry(
        'keep',
        'Only the person who stated this can take it back',
        `If you found something else at the provider, ask that person to take the statement back. If that person no longer works here, state what you found: your statement takes its place. ${NOTHING}`,
      ),
      // this wording waits for approval
      ANSWER_EXPECTED: entry(
        'refetch',
        'An answer to this older request may still arrive',
        `Fixora holds the record or account already, and does not send this request again. Wait a few minutes, then try to close the item again. If it is refused for longer than an hour, tell the commerce lead. ${NOTHING}`,
      ),
      NOT_RECOVERABLE: entry(
        'refetch',
        'This item cannot be settled by looking for a record',
        `It is about something else, or about two answers that do not agree. Tell the commerce lead. ${NOTHING}`,
      ),
      PAYOUT_STUCK: entry(
        'refetch',
        'The payout behind this item is stuck',
        `This item cannot be closed until that payout has moved: it is what shows that the payout still needs somebody. Open the payout: its page offers what can move it. If a check of the disputes holds it, check them again on the payment’s page. If nothing helps, tell the commerce lead. ${NOTHING}`,
      ),
      // this wording waits for approval
      PAY_UNDECIDED: entry(
        'refetch',
        'The company’s pay is still not decided',
        `This item stays while its reason holds: it is what shows that the pay for this job waits. The item says what that reason is. If it is about a dispute, check the disputes at the provider again on this page. If it says that a refund is not certain, check that refund with the provider on this page. If it is about a charge that two people recorded for a job that ended, it can be closed once the customer has all of the money back. No button here can pay the company. Tell the commerce lead. ${NOTHING}`,
      ),
      REQUEST_STUCK: entry(
        'refetch',
        'The payment behind this item is stuck',
        `This item cannot be closed until the payment has moved: it is what shows that the payment still needs somebody. If the payment’s page offers to check the request with the provider, do that first: confirming what it shows closes the item. A charge the provider declined or rejected can be tried again, which closes it too. If the charge was never sent, the item can be closed once the hold is older than 7 days, and that ends the payment. If the item says that the card was charged and no completed work is on record, it stays until the customer has the whole charge back or the completion of the work is on record. None of this closes an item about a customer record: look at that record first, and close the item yourself once the payment has moved. If the item says that the card hold is not freed, it stays until the work was charged or the hold was freed. An item can also stay because the provider reported a charge that Fixora did not ask for, or the customer’s bank disputes one, although the payment has ended without it. In every other case tell the commerce lead. ${NOTHING}`,
      ),
      AMOUNT_DIFFERS: entry(
        'refetch',
        'The provider shows another amount for this charge',
        `This item cannot be closed while the two amounts differ and no payout is set up: it is what shows that the payout still needs somebody. Once the provider shows the right amount, use “Read the charge again at the provider”. If it stays wrong, tell the commerce lead. ${NOTHING}`,
      ),
      NOTHING_TO_CHECK: entry(
        'refetch',
        'The two amounts of this charge do not differ now',
        `The payout may be set up already. If this page shows none, the card fee may be larger than the company’s share: tell the commerce lead. ${NOTHING}`,
      ),
      NOT_DISPUTED: entry(
        'refetch',
        'This payment is not marked as disputed',
        `Its disputes can be checked only while it is, or while two staff members recorded its charge and a dispute of it was reported. If an open item speaks of a dispute, look at the provider. ${NOTHING}`,
      ),
      READ_REPLACED: entry(
        'refetch',
        'The provider was asked again after the answer you saw',
        `Look at the newer answer before you confirm. ${NOTHING}`,
      ),
      CONFIRMATION_WAITING: entry(
        'refetch',
        'The provider shows that this money has moved, or may still move',
        `Go to the payment’s page. When the provider shows it as paid, confirm it there; that closes the item. When it is still on its way, ask the provider again later. When a refund that was recorded as paid is said to have failed, ask the provider about it there, and a colleague confirms the answer. Until then this payment cannot be charged or refunded again. ${NOTHING}`,
      ),
      SECOND_PERSON_NEEDED: entry(
        'keep',
        'Another staff member must confirm this',
        `You asked the provider about this payout yourself, or about a reported charge that may be false, or about a request that may never have arrived, or about a refund that failed after it was recorded as paid or was paid with another amount, or about all refunds of this payment, or you recorded the refund that failed since, or you closed an item about two answers that disagree on this refund, this hold or a charge of this payment, or you stated how this item ended yourself. Ask a staff member who did none of these. When two of you settled such an item together, that is a third colleague; if there is none, tell the commerce lead. ${NOTHING}`,
      ),
      TOO_EARLY: entry(
        'refetch',
        'The request may still reach the provider',
        `Nobody can end it yet, because it could still move money. The page says from when it cannot arrive any more. Ask the provider again after that. ${NOTHING}`,
      ),
      OTHER_REQUEST_UNDECIDED: entry(
        'refetch',
        'Another request may have paid the same money',
        `This payout, or this refund, is recorded once, so it cannot be recorded while that is not certain. Settle the other request first: if this page offers to ask the provider about it, do that. If not, tell the commerce lead. ${NOTHING}`,
      ),
      RECORDED_REFUND_FAILED: entry(
        'refetch',
        'Another recorded refund failed: take that one back first',
        `The provider shows a refund as failed that is recorded here as given back. This one may have been made in its place. If this page offers to take that record back, another staff member does that first. If not, ask the provider for all refunds of this payment again. Then record this one. ${NOTHING}`,
      ),
      REPORT_SINCE_READ: entry(
        'refetch',
        'Something new was reported since you asked',
        `The provider reported something about this payout after the answer you saw. Ask the provider again, then confirm the new answer. ${NOTHING}`,
      ),
      FEES_DIFFER: entry(
        'keep',
        'Fixora cannot tell which fee was taken',
        `The provider shows that the customer was charged. It shows a fee that fits none of Fixora’s requests for this amount, or shows none although they differed. Ask the provider again. If it still does not fit, another staff member can confirm the charge: it is then recorded without a fee, and the company’s pay waits. Tell the commerce lead if the server says this again. ${NOTHING}`,
      ),
      JOB_UNKNOWN: entry(
        'keep',
        'Fixora cannot tell what became of the job',
        `What this charge is for depends on whether the job ended, goes on or was completed, and the server got no clear answer. Try again in a few minutes. If it stays so, tell the commerce lead. ${NOTHING}`,
      ),
      REPORT_DISAGREES: entry(
        'refetch',
        'The provider’s report says something else',
        `The provider reported something that does not fit the answer you saw. Ask the provider again, then confirm the new answer. For a refund, a colleague of whoever asked confirms it. If the server says this again after that, tell the commerce lead. ${NOTHING}`,
      ),
      CHARGE_REPORTED: entry(
        'refetch',
        'The provider reported that this hold was charged',
        `The customer may have paid already, perhaps with a hold of another amount than Fixora asked for. So this payment cannot be ended here, and the customer cannot enter a card again for this job. If the page offers to check it with the provider, do that first. Otherwise look at the charge at the provider, then tell the commerce lead. ${NOTHING}`,
      ),
    }),
  },
});

const idOfCode = (code: string): string =>
  code === RECENT_SIGN_IN_CODE
    ? 'recent_sign_in'
    : code === 'VERSION_CONFLICT'
      ? 'conflict'
      : code.replace(/^COMMERCE_/, '').toLowerCase();

const idOfDetail = (code: string, value: string): string =>
  `${idOfCode(code)}_${value.toLowerCase()}`;

/** What a refusal means only for a lost record (section 4c): the same code speaks of a payout elsewhere. */
const RECOVERY: Readonly<Record<string, Entry>> = Object.freeze({
  recovery_window_over: entry(
    'refetch',
    'It is too late to send this request again',
    'It can be sent again only within 23 hours of the first request. After that the provider may no longer recognise it and could make a second record. You can still look for the record. If looking says that the provider did not take the request, close the item: that ends the request. If it shows a record or an answer that you can confirm, confirm it. Otherwise tell the commerce lead. Nothing was sent.',
  ),
  recovery_unclear_again: entry(
    'refetch',
    'The request is unclear again',
    'Somebody else sent it again in the meantime, and there is no answer yet that can be confirmed. Look for the record again. Nothing was changed.',
  ),
  recovery_write_rejected_company: entry(
    'keep',
    'The server could not save this',
    'If you sent the request again, a setup address that came with the provider’s answer may be gone: it cannot be shown again. Read the list again before you act. If the item is gone, the account is stored: make a new address on the company’s page. Otherwise tell the commerce lead with the reference below.',
  ),
  recovery_answer_lost_customer: entry(
    'retry',
    'No answer arrived, so it is not known what was done',
    'The step may have been carried out. Once this page has been read again, look at the item: if it is closed, it is settled. If it is still open, look for the record again: looking changes nothing.',
  ),
  recovery_answer_lost_company: entry(
    'retry',
    'No answer arrived, so it is not known what was done',
    'The step may have been carried out. Once this list has been read again, look at the item: if it is still open, look for the account again: looking changes nothing. If the item is gone, the account may be stored, and a setup address that came with the lost answer cannot be shown again: make a new one on the company’s page.',
  ),
  setup_address_not_yours: entry(
    'keep',
    'You may not do this for this company',
    'The server did not allow this. The reason may be that you belong to this company: its members cannot ask for its setup address, because whoever has it can enter the company’s bank details. It may also be that your account no longer has this access. Ask a staff member who does not belong to the company. Nothing was changed.',
  ),
  company_setup_not_yours: entry(
    'keep',
    'You may not do this for this company',
    'The server did not allow this. The reason may be that you belong to this company: its members cannot see or start its payment setup here, because whoever has its setup address can enter the company’s bank details. It may also be that your account no longer has this access. Ask a staff member who does not belong to the company. Nothing was changed.',
  ),
  company_setup_lost: entry(
    'refetch',
    'It is not known yet whether the payment setup started',
    `The company’s account may have been made at the provider, but its setup address cannot be shown. ${READ_AGAIN} Go on with what this page offers: starting again repeats the same request and makes no second account, and a company that has its account can get a new address.`,
  ),
  setup_address_lost: entry(
    'retry',
    'No setup address arrived',
    'An address may have been made at the provider, but it cannot be shown. You can ask for another one.',
  ),
});

const COPY: Readonly<Record<string, RefusalCopy>> = Object.freeze({
  ...RECOVERY,
  ...Object.fromEntries(Object.entries(BY_CODE).map(([code, e]) => [idOfCode(code), e])),
  ...Object.fromEntries(
    Object.entries(BY_DETAIL).flatMap(([code, { of }]) =>
      Object.entries(of).map(([value, e]) => [idOfDetail(code, value), e]),
    ),
  ),
  // the shared texts speak of a list or a case; these screens show one record
  not_found: { title: 'That record was not found', body: 'Check the identifier.' },
  // never "try again": what is asked for a second time could be a second payment
  unconfirmed: { title: REFUSAL_COPY.unconfirmed.title, body: MAY_BE_DONE },
  timeout: { title: REFUSAL_COPY.timeout.title, body: MAY_BE_DONE },
  unavailable: { title: REFUSAL_COPY.unavailable.title, body: MAY_BE_DONE },
  offline: { title: REFUSAL_COPY.offline.title, body: MAY_BE_DONE },
  refused: {
    title: 'The server refused this',
    body: 'What you typed is kept. Read the record again before you act. If it keeps happening, contact your administrator with the reference below.',
  },
});

/** Whether the attempt that failed this way may still have been carried out. */
export const mayHaveActed = isOutcomeUnknown;

/**
 * The server looks a request code up before Commerce runs: a request that was carried out is answered
 * with its first answer. So a refusal of Commerce's own proves that no attempt of it was carried out.
 */
const isSettled = (failure: ApiFailure): boolean =>
  failure.kind === 'api' &&
  !mayHaveActed(failure) &&
  // the server holds something under this code, and it may be the earlier attempt
  failure.code !== 'COMMERCE_IDEMPOTENCY_MISMATCH' &&
  (failure.code === 'VERSION_CONFLICT' || failure.code.startsWith('COMMERCE_'));

export function paymentRefusalOf(failure: ApiFailure): PaymentRefusal {
  const reference = failure.correlationId;
  const settled = isSettled(failure);
  if (failure.kind === 'api') {
    const { code, details } = failure;
    const known = Object.hasOwn(BY_CODE, code) ? BY_CODE[code] : undefined;
    if (known !== undefined) {
      const detail = Object.hasOwn(BY_DETAIL, code) ? BY_DETAIL[code] : undefined;
      const value = detail === undefined ? undefined : details[detail.field];
      if (detail !== undefined && typeof value === 'string' && Object.hasOwn(detail.of, value)) {
        const effect = detail.of[value]?.effect ?? known.effect;
        return { id: idOfDetail(code, value), effect, reference, settled };
      }
      const { reasons } = details;
      return {
        id: idOfCode(code),
        effect: known.effect,
        reference,
        settled,
        ...(code === 'COMMERCE_PAYOUT_NOT_ELIGIBLE' && Array.isArray(reasons)
          ? { reasons: reasons.filter((r): r is string => typeof r === 'string') }
          : {}),
      };
    }
  }
  const refusal = refusalOf(failure);
  // money may have moved: the record is read again before anything else is done
  return refusal.id === 'unconfirmed'
    ? { ...refusal, effect: 'refetch', settled }
    : { ...refusal, settled };
}

/**
 * A refusal about a lost record. An answer that never came is never called a refusal: the step may have
 * been carried out, and a company's setup address may have gone with it. A code Commerce gives itself
 * keeps its own words.
 */
export function recoveryRefusalOf(failure: ApiFailure, subject: LostSubject): PaymentRefusal {
  const refusal = paymentRefusalOf(failure);
  if (refusal.id === 'precondition_not_met_repeat_window_over') {
    return { ...refusal, id: 'recovery_window_over' };
  }
  if (refusal.id === 'request_invalid' && lacksTime(failure)) {
    return { ...refusal, id: 'recovery_unclear_again', effect: 'refetch' };
  }
  if (subject === 'company' && refusal.id === 'write_rejected') {
    return { ...refusal, id: 'recovery_write_rejected_company' };
  }
  const commerce = failure.kind === 'api' && failure.code.startsWith('COMMERCE_');
  if (commerce || !mayHaveActed(failure)) return refusal;
  return { ...refusal, id: recoveryLost(subject), effect: 'retry' };
}

/**
 * A refusal of a new setup address (G-COM-002-11 a). It creates nothing that lasts, so after an answer
 * that never came, or that the server could not finish, staff simply ask for another one. A member of
 * the company gets the server's general refusal, which does not say why: the words name it as possible.
 */
export function setupAddressRefusalOf(failure: ApiFailure): PaymentRefusal {
  const refusal = paymentRefusalOf(failure);
  if (failure.kind === 'api' && failure.code === 'AUTH_FORBIDDEN')
    return { ...refusal, id: 'setup_address_not_yours' };
  const unsaved = refusal.id === 'write_rejected' || refusal.id === 'write_conflict';
  const commerce = failure.kind === 'api' && failure.code.startsWith('COMMERCE_');
  if (!unsaved && (commerce || !mayHaveActed(failure))) return refusal;
  return { ...refusal, id: 'setup_address_lost', effect: 'retry' };
}

/**
 * A refusal of the start of a company's setup (G-COM-002-7). The server repeats an open request under its
 * own number, so after an answer that never came the page is read again and shows how to go on.
 */
export function companySetupRefusalOf(failure: ApiFailure): PaymentRefusal {
  const refusal = setupAddressRefusalOf(failure);
  if (refusal.id === 'setup_address_not_yours')
    return { ...refusal, id: 'company_setup_not_yours' };
  if (refusal.id === 'setup_address_lost')
    return { ...refusal, id: 'company_setup_lost', effect: 'refetch' };
  // the item was opened by this very request, or since the page was read
  if (refusal.id === 'payee_onboarding_held') return { ...refusal, effect: 'refetch' };
  return refusal;
}

/** A refusal of the read of how far a company's setup is. */
export function companySetupReadRefusalOf(failure: ApiFailure): PaymentRefusal {
  const refusal = paymentRefusalOf(failure);
  return failure.kind === 'api' && failure.code === 'AUTH_FORBIDDEN'
    ? { ...refusal, id: 'company_setup_not_yours' }
    : refusal;
}

/** A confirmation without a time is taken only while the request has its answer (section 4c, L-9). */
const lacksTime = (failure: ApiFailure): boolean =>
  failure.kind === 'api' &&
  Array.isArray(failure.details.fields) &&
  failure.details.fields.includes('provider_created_at');

const recoveryLost = (subject: LostSubject): string => `recovery_answer_lost_${subject}`;

/** Whether the answer to a step about a lost record never came. */
export const isLostAnswer = ({ id }: PaymentRefusal): boolean =>
  id.startsWith('recovery_answer_lost_');

export const paymentCopy = (id: string): RefusalCopy =>
  (Object.hasOwn(COPY, id) ? COPY[id] : undefined) ??
  (Object.hasOwn(REFUSAL_COPY, id) ? REFUSAL_COPY[id as RefusalId] : REFUSAL_COPY.refused);

/**
 * The words for a reason the server names without refusing a command (`getKeptHoldOptions`): the same as
 * the refusal would have. An unknown one is shown as sent.
 */
export function refusalInWords(word: string): RefusalCopy {
  for (const { of } of Object.values(BY_DETAIL)) {
    if (Object.hasOwn(of, word) && of[word] !== undefined) return of[word];
  }
  return (
    (Object.hasOwn(BY_CODE, word) ? BY_CODE[word] : undefined) ?? {
      title: `The server gave a reason this page does not know (${word})`,
      body: 'Tell the commerce lead.',
    }
  );
}

const NOT_DONE: Readonly<Record<KeptKind, RefusalCopy>> = Object.freeze({
  refund: {
    title: 'Your earlier refund was not made',
    body: 'Check the payment, then ask for the refund again if it is still needed.',
  },
  payout: {
    title: 'Your earlier request to send this payout was not carried out',
    body: 'Check the payout, then ask to send it again if it is still right.',
  },
});

const STILL_OPEN: Readonly<Record<KeptKind, string>> = Object.freeze({
  refund:
    'Your earlier refund still has no answer: it may have been made. Do not ask anyone to make it a second time. If asking again keeps giving this answer, tell the commerce lead, with the reference below, that a refund of this payment must be checked at the provider.',
  payout:
    'Your earlier request to send this payout still has no answer: it may have been sent. If asking again keeps giving this answer, tell the commerce lead, with the reference below, that this payout must be checked at the provider.',
});

/** A repeated request has no fields, and the form is empty after a reload: neither is spoken of. */
const withoutTyped = (body: string): string =>
  body
    .split(/(?<=\.) /)
    .filter((sentence) => !/^(What you typed is kept|Check the fields)/.test(sentence))
    .join(' ');

/** The words for one refusal; for a repeated request, what became of the earlier attempt as well. */
export function refusalCopy({ id, effect, settled, earlier }: PaymentRefusal): RefusalCopy {
  const copy = paymentCopy(id);
  if (earlier === undefined) return copy;
  // a kept request is asked again under its own code, so its own words say what to do
  if (NO_ANSWER.includes(id)) return { title: copy.title, body: STILL_OPEN[earlier] };
  const body = withoutTyped(copy.body);
  if (settled) {
    const { title, body: next } = NOT_DONE[earlier];
    const why = [
      `The server refused it: ${copy.title}.`,
      body.replace(READ_AGAIN, '').trim(),
      next,
    ];
    return { title, body: why.filter((part) => part !== '').join(' ') };
  }
  // the sign-in, the request rate and a missing answer already say what to do next
  if (effect !== 'keep' && effect !== 'refetch') return { title: copy.title, body };
  return { title: copy.title, body: `${body} ${STILL_OPEN[earlier]}` };
}

/** Why a payout is not eligible, one text per closed reason of Commerce's rule. */
export const ELIGIBILITY_REASON: Readonly<Record<string, string>> = Object.freeze({
  RELEASE_RULE_UNCONFIGURED: 'No approved payout rule is in force.',
  PAYMENT_RECORDS_UNKNOWN: 'The payment’s records could not be read.',
  PAYMENT_NOT_CAPTURED: 'The customer’s card has not been charged.',
  REFUND_RECORDED:
    'A refund of this payment was paid, or may still be paid. If it was not paid, close its open items after a look at the provider. If none is open, ask the provider about that refund on this page.',
  DISPUTE_RECORDED: 'A dispute of this payment stops its payout.',
  WORK_COMPLETION_UNKNOWN: 'It is not known whether the work is finished.',
  WORK_NOT_COMPLETED: 'The work is not finished.',
  REVIEW_PERIOD_NOT_ELAPSED: 'The review period has not passed.',
  SIGNOFF_UNKNOWN: 'It is not known whether the customer signed off the work.',
  SIGNOFF_MISSING: 'The customer has not signed off the work.',
  CLAIM_STATUS_UNKNOWN: 'It is not known whether a claim is open.',
  CLAIM_OPEN: 'A claim about this work is open.',
  RISK_HOLD_UNKNOWN: 'It is not known whether the company is blocked.',
  RISK_HOLD_ACTIVE: 'The company is blocked.',
  PAYEE_STATUS_UNKNOWN: 'The company’s payout account status is not known.',
  PAYEE_NOT_ACTIVE: 'The company’s payout account is not active.',
});

export const eligibilityReason = (code: string): string =>
  (Object.hasOwn(ELIGIBILITY_REASON, code) ? ELIGIBILITY_REASON[code] : undefined) ??
  `Another condition does not hold (${code}).`;
