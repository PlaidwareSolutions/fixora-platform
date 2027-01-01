import type { ProviderAnswer, StaffPaymentResponse } from '@fixora/api-client';

import { isNoAmount } from './money';
import {
  type PaymentIntent,
  type PaymentItem,
  type PaymentState,
  type PayoutState,
  type ProviderRequest,
  type RequestKind,
  isAboutPayout,
} from './offer';

/** Plain labels for Commerce's closed values (FIX-OPSW-008). Functional text, not for release. */
export const PAYMENT_STATE: Readonly<Record<PaymentState, string>> = Object.freeze({
  CREATED: 'Created, nothing held yet',
  AUTHORIZATION_PENDING: 'Asked to hold the card, no answer applied yet',
  AUTHORIZED: 'Held on the card, not charged',
  AUTH_FAILED: 'No hold on the card, no charge recorded',
  CAPTURE_PENDING: 'Asked to charge, the outcome is not known yet',
  CAPTURED: 'Charged',
  PARTIALLY_REFUNDED: 'Charged, partly refunded',
  REFUNDED: 'Refunded',
  DISPUTED: 'Disputed by the customer’s bank',
  // G-COM-004-1 step 3 (ADR-0023)
  VOID_PENDING: 'The job ended: Fixora asked to free the hold, the outcome is not known yet',
  VOIDED: 'The hold was freed, nothing was charged',
});

/** `AUTHORIZED`, while the card provider keeps the hold no longer (`hold_ended`; G-COM-006-1). */
export const HOLD_ENDED = 'The hold on the card has ended, not charged';
export const HOLD_ENDED_NEXT =
  'The card provider keeps nothing on the card any more, so the card cannot be charged here. If the job goes on, the customer’s payment page asks for a new hold.';

/** `RELEASED` is sent, never "paid": only the provider's report makes it so (D-6). */
export const PAYOUT_STATE: Readonly<Record<PayoutState, string>> = Object.freeze({
  NOT_ELIGIBLE: 'Not ready to be sent',
  ELIGIBLE: 'Conditions hold, not yet waiting for a person',
  HOLD: 'Waiting for a staff member to send it',
  RELEASE_PENDING: 'Asked to send, the outcome is not known yet',
  RELEASED: 'Sent, not yet reported paid',
  PAID: 'Paid',
  FAILED: 'Failed',
});

/** Each completes "asked to ..." and "the request to ...". */
export const COMMAND_LABEL: Readonly<Record<RequestKind, string>> = Object.freeze({
  AuthorizePayment: 'hold on the card',
  AdjustAuthorization: 'raise the hold on the card to',
  CapturePayment: 'charge the card',
  RefundPayment: 'refund',
  ReleaseAuthorization: 'free the card hold of',
  NewHold: 'make a new hold on the card of',
  ReleaseReplacedHold: 'free the earlier card hold of',
});

export const ANSWERED_AS: Readonly<Record<'APPLIED' | 'RECONCILIATION', string>> = Object.freeze({
  APPLIED: 'was answered, and the answer was applied',
  RECONCILIATION: 'was not applied: it was handed to a person',
});

const PROVIDER_ANSWER: Readonly<Record<ProviderAnswer['status'], string>> = Object.freeze({
  NOT_ASKED: 'The provider has not been asked',
  IN_PROGRESS: 'The provider is being asked now',
  PENDING: 'The provider took the request and has not finished it',
  NOT_APPLIED: 'The provider did not take the request',
  UNKNOWN: 'Asked, and nobody knows the outcome',
  CONFIRMED: 'The provider confirmed it',
  DECLINED: 'The provider declined it',
});

/**
 * One request in words. `provider_answer` is the answer to the call itself: a report that finished the
 * request later does not change it, so an answer that says "not finished" or "not known" is left out
 * once the request was settled, and never contradicts it.
 */
export function requestInWords(
  resolution: keyof typeof ANSWERED_AS | null,
  answer: ProviderAnswer,
): string {
  const said = PROVIDER_ANSWER[answer.status];
  if (resolution === null) {
    const lost = answer.needs_confirmation
      ? ' after its first answer was lost: a person must confirm it'
      : '';
    return `${said}${lost}. Not settled.`;
  }
  const stands =
    answer.status === 'CONFIRMED' ||
    answer.status === 'DECLINED' ||
    answer.status === 'NOT_APPLIED' ||
    (answer.status === 'UNKNOWN' && resolution === 'RECONCILIATION');
  return `${stands ? `${said}. ` : ''}The request ${ANSWERED_AS[resolution]}.`;
}

/**
 * G-COM-002-16: since when an open request is pending at the provider, and when staff last asked about it.
 * `undefined` for every other request.
 */
export function pendingInWords(
  intent: Pick<ProviderRequest, 'resolution' | 'provider_answer' | 'asked_at' | 'provider_read'> &
    Partial<Pick<PaymentIntent, 'not_taken'>>,
  at: (instant: string) => string,
): string | undefined {
  if (intent.resolution !== null || intent.provider_answer.status !== 'PENDING') return undefined;
  const last = [intent.provider_read?.read_at, intent.not_taken?.read?.read_at]
    .filter((read) => read !== undefined)
    .reduce<string | undefined>(
      (newest, read) =>
        newest === undefined || Date.parse(read) > Date.parse(newest) ? read : newest,
      undefined,
    );
  return `Pending at the provider since ${at(intent.asked_at)}. ${
    last === undefined
      ? 'No staff member has asked the provider about it yet.'
      : `The provider was last asked ${at(last)}.`
  }`;
}

/** The provider's words are from Fixora's side; this says who won in plain words (the runbook). */
export function disputeText(outcome: 'WON' | 'LOST' | 'OTHER' | null): string {
  switch (outcome) {
    case 'WON':
      return 'the customer lost, and the charge stands';
    case 'LOST':
      return 'the customer won the money back';
    case 'OTHER':
      return 'closed in another way';
    case null:
      return 'still open';
  }
}

export interface ItemKindText {
  readonly label: string;
  /** What to do or check before the item is closed. */
  readonly before: string;
  /** About a dispute, or possibly so: closing it can let the payout be sent (the runbook). */
  readonly dispute: boolean;
  /** Said instead of `before` when the item shows no difference, where that changes the meaning. */
  readonly beforeAtZero?: string;
}

const kind = (
  label: string,
  before: string,
  dispute = false,
  beforeAtZero?: string,
): ItemKindText =>
  Object.freeze({
    label,
    before,
    dispute,
    ...(beforeAtZero === undefined ? {} : { beforeAtZero }),
  });

/** A dispute that Fixora could not record: the report may be all there is to stop a second give-back. */
const NEVER_RECORDED =
  'Close it ONLY when you have looked at the provider and seen that there is no dispute of this charge. If one is open, or one has ended, leave this item open: it is what stops the payout and any refund. Write in the reason what you looked at and when.';

/** Pay that waits for a rule of the owners: no button of this page moves it. */
const PAY_STAYS =
  'Tell the commerce lead that this payment waits for that rule. This item cannot be closed while its reason holds. Fixora does not close it by itself: once the reason is gone, a person closes it. Never pay the company outside Fixora because of it: it could be paid twice.';
const RULE_MISSING = `Nothing went wrong technically: a rule of the owners is missing, and no button here can pay the company. ${PAY_STAYS}`;

const LOOKED =
  'Close it only when you have looked at the payment at the provider and know what happened.';

/** Every kind Commerce opens today; `offer.test.ts` holds this to its list. */
export const ITEM_KIND: Readonly<Record<string, ItemKindText>> = Object.freeze({
  PROVIDER_OUTCOME_UNKNOWN: kind('Nobody knows the outcome of a request', LOOKED),
  PROVIDER_NOT_APPLIED: kind('The provider did not take a request', LOOKED),
  PROVIDER_CALL_MISMATCH: kind('A request does not match its record at the provider', LOOKED),
  PROVIDER_ANSWER_CONFLICT: kind(
    'Two answers of the provider disagree',
    'Look at the provider at what really happened first. If it is about a payout or a refund, the money may already have been sent. Closing this item lets staff send it again, and closing one about a refund can also let the company’s payout go. Whoever closes it cannot do either.',
  ),
  PROVIDER_FACT_REFUSED: kind(
    'A provider report did not fit the payment',
    'Close it only when you have found out at the provider what the report was, and that no dispute of this charge is open.',
    true,
  ),
  PROVIDER_DECLINED: kind('The provider declined a request', LOOKED),
  CONFIRMATION_REQUIRED: kind('A late provider answer needs a person to confirm it', LOOKED),
  APPLY_CONFLICT: kind('A provider answer could not be applied', LOOKED),
  PROVIDER_CALL_NOT_SENT: kind(
    'A request was held back and never sent',
    'Closing it does not send the request. If it is about a payout, open that payout: when its page offers to start a new payout request, that sends it and closes this item. The item cannot be closed while the payout is stuck. If the page offers nothing, tell the commerce lead. If it is about a charge that was never sent, closing the last open item once the hold is older than 7 days ends the payment, and the customer can enter a card again.',
  ),
  SWEEP_ADVANCE_FAILED: kind('Fixora could not finish a request by itself', LOOKED),
  WORK_ORDER_NOT_CHARGEABLE: kind(
    'A request was held back because of the work order',
    'The work order was cancelled or closed, the job was taken back from the company, or Fixora could not tell. Closing it does not send the request. If it is about a refund, ask for that refund again on this page first. If it is about a charge that was never sent and the work was completed after all, charge the card again on this page: that also closes this item. Otherwise, closing the last open item once the hold is older than 7 days ends the payment, and the customer can enter a card again.',
  ),
  // G-COM-004-1 step 3 (ADR-0023)
  HOLD_NOT_RELEASED: kind(
    'The job ended, and the card hold is not freed',
    'Fixora frees the hold by itself only when the job ended before any work was started. Here it did not: work was started or completed, a charge may have been made, or Fixora could not tell. This item stays until the case is decided: until the work was charged or the hold was freed, also when the hold has run out meanwhile. When work was started and not completed, a person decides on this page: free the whole hold, or propose a charge for the work done, which a second person confirms. When the hold was reported as charged, first check that with the provider on this page; a second person confirms what it shows. When the work was completed, charge it as usual.',
  ),
  // G-COM-002-27; this wording waits for approval
  CHARGED_JOB_ENDED: kind(
    'The card was charged, and no completed work is on record',
    'The job was taken back from the company or cancelled, or Fixora could not tell how it ended, or the work was completed and the record of that has not arrived here. Look at the job first. When it says that the work was completed, do not refund because of this item: tell the commerce lead, so that the record arrives. Until then the company is not paid for this charge, and Fixora gives nothing back by itself. When the work was not completed and the customer should get the money back, refund it on this page: the whole charge takes two refunds, a part first and then the rest. This item stays until the customer has everything back, or until the completion of the work is on record. When work was started and the company may be owed something, nobody has decided yet how it is paid: leave the item open and tell the commerce lead.',
  ),
  PAYOUT_NOT_CREATED: kind(
    'A payout could not be created',
    'The provider showed another amount, or the card fee is larger than the company’s share. Fixora does not try again by itself, and closing it does not create the payout. While the amounts differ it cannot be closed: once the provider shows the right amount, use “Read the charge again at the provider” on the payment. Otherwise tell the commerce lead first.',
    false,
    // the page cannot tell a fee not read yet from a fee exactly as large as the share (G-COM-005-9)
    'Never pay the company outside Fixora because of this item: it could be paid twice. Leave it open until this page shows a payout. Fixora usually could not read the card fee yet, and then it keeps trying by itself. If the fee is exactly as large as the company’s share, it has stopped, and this page cannot tell the two apart. If no payout appears after some days, look at the fee at the provider and tell the commerce lead.',
  ),
  DISPUTE_OPENED: kind(
    'The customer’s bank opened a dispute',
    'Close it only when you have handled the dispute at the provider.',
    true,
  ),
  DISPUTE_CLOSED: kind(
    'A dispute ended',
    'Close it only when you have checked that the provider shows the same outcome as this page.',
    true,
  ),
  DISPUTE_NOT_RECORDED: kind(
    'A dispute was reported that Fixora could not record',
    NEVER_RECORDED,
    true,
  ),
  UNMATCHED_AUTHORIZATION: kind('A card hold was reported that matches no payment', LOOKED),
  UNMATCHED_CAPTURE: kind('A charge was reported that matches no payment', LOOKED),
  UNMATCHED_REFUND: kind(
    'A refund was reported that matches no payment',
    'First find out at the provider which charge the refund is about. If it is one of our own payments, do not close this item: tell the commerce lead. Closing it can let a company’s payout go, and whoever closes it cannot send that payout.',
  ),
  PAYEE_NOT_READY: kind('A company’s account at the provider stopped a payment', LOOKED),
  // G-COM-006-3; this wording waits for approval
  UNREADABLE_PROVIDER_EVENT: kind(
    'The provider sent reports that Fixora could not read',
    'Nothing was changed because of them, so what they say is missing in Fixora. Look up each report listed here at the provider, by its number. If one is about a dispute, a refund or a payout, tell the commerce lead before that company is paid: Fixora does not stop a payout for it. If more reports came than are shown, press “Show every report”. Close the item when somebody has dealt with every one of them; a report that comes later opens a new item. If Fixora can read such reports later, the provider can send them again.',
  ),
  // FIX-COM-005 box 4; the wording of these five waits for approval
  PAY_WAITS_CHARGE_DIFFERS: kind(
    'Fixora does not know how much the company gets for this charge',
    `Two people recorded this charge from the provider, so Fixora never worked out its fee and the company’s share. If the job ended before its work was completed and the customer should get the money back, refund it on this page: once all of it is back, this item can be closed. ${RULE_MISSING}`,
  ),
  PAY_WAITS_UNFINISHED_JOB: kind(
    'The job ended unfinished, and Fixora does not know how much the company gets',
    `Two people charged the customer for the work that was done before the job ended. How the company is paid for unfinished work is not decided, so its payout waits. If the work was completed after all and Fixora learns of it, the reason is gone. ${RULE_MISSING}`,
  ),
  PAY_WAITS_DISPUTE_LOST: kind(
    'The bank gave the customer money back, and Fixora does not know how much the company gets',
    `The customer won a dispute before the company was paid. Who bears that loss, the company or Fixora, is not decided. ${RULE_MISSING}`,
  ),
  PAY_WAITS_DISPUTE_UNSETTLED: kind(
    'A dispute is not settled, and Fixora does not know how much the company gets',
    `This does not say that the customer won. The bank’s inquiry ended without a decision, the reports about the dispute do not agree, or it is still open. First check the disputes at the provider on this page. If the check shows that the dispute was decided for Fixora, close this item. If an inquiry ended without a decision, nothing went wrong technically: whether the company is then paid is a rule that the owners have not made, and no button here can pay the company. ${PAY_STAYS}`,
  ),
  PAY_WAITS_REFUND_PAID: kind(
    'The customer got a refund, and Fixora does not know how much the company gets',
    `Money was given back before the company was paid. How much of it comes out of the company’s pay is not decided. ${RULE_MISSING}`,
  ),
  PAY_WAITS_REFUND_UNCLEAR: kind(
    'The company’s pay waits because it is not certain whether a refund was paid',
    'A refund of this payment was sent, and Fixora cannot tell for certain whether the customer got the money: the outcome is unclear, or it was tried more than once. First press “Check with the provider” at that refund on this page. If the page then asks somebody to confirm what the provider shows, do that. If this item still cannot be closed afterwards, tell the commerce lead: it stays while the refund holds the pay. Fixora does not close it by itself: once the reason is gone, a person closes it. Never pay the company outside Fixora because of it: it could be paid twice.',
  ),
  // G-COM-006-1; this wording waits for approval
  HOLD_ENDS_SOON: kind(
    'The hold on the customer’s card ends soon',
    'No charge of the card is recorded yet, and the card provider keeps the hold for about one more day, or less. If the provider did not answer lately, the hold may have ended already. Find out how the job stands. If a charge was already asked for, do not ask for another one: follow the item about that charge first, and this payment’s page offers the customer no new hold until it is settled. If none was asked for and the work is completed, charge the card now, on this payment’s page: Fixora never does that by itself. If the job takes longer, the hold runs out, and nothing can be charged on it any more. Fixora does not hold the amount again by itself. Tell the customer that their payment page will then ask for a new hold. Never ask for a card number. Then close this item. Fixora tells you once more when the hold has run out.',
  ),
  HOLD_LAPSED: kind(
    'The hold on the customer’s card has ended, and nothing was charged',
    'The card provider keeps no amount on the card any more, so this payment cannot be charged as it is. If a charge was already asked for, follow the item about that charge first: until it is settled, the customer’s payment page asks for no new hold. If none was asked for and the job goes on, the customer’s payment page asks for a new hold. Tell the customer to look there, and never ask for a card number. If the work is done already, tell the commerce lead: Fixora does not charge the customer again by itself, and what happens then is not decided. Close this item when the customer knows, or when the commerce lead has it.',
  ),
  // G-COM-002-20 part 3; this wording waits for approval
  UNMATCHED_PAYOUT: kind(
    'The provider shows a payout that matches none of ours',
    'Look the payout up at the provider, in the company’s account. If it says that the company was paid, a payout to that company that failed is not sent again while this item is open, because this may be that money. Close the item only when you know what the payout was for. Another staff member must then send the failed payout again, not you.',
  ),
  UNMATCHED_DISPUTE: kind(
    'A dispute was reported that matches no payment',
    'It can be about any payout, so Fixora sends no payout at all while this item is open. Look the dispute up at the provider soon, and close the item only when you have found out which charge it is about. If it is about one of our jobs, tell the commerce lead before you close it, so that nobody sends that company’s payout by mistake.',
    true,
  ),
});

/**
 * FIX-COM-004: the kind `SWEEP_ADVANCE_FAILED` about a payout has three causes, and in one of them the money
 * may have left. The payment's page cannot tell which: only the payout lists the items of its requests.
 */
const PAYOUT_STEP_FAILED = kind(
  'Fixora could not finish something about a payout',
  'Open the payout first. If one of its requests to send it names this item, the money may already have left: ask the provider for the answer on that page. If none names it, look at the check of the disputes on the payment’s page. If it does not show that the bank gave nothing back, the payout waits for that: check the disputes again, or tell the commerce lead. Otherwise Fixora could not check whether the payout may wait for release: close this only when that check works again. Never pay the company outside Fixora because of this item: it could be paid twice.',
);

/** A refund that ended without paying anything: two people have looked at the provider already (G-COM-002-16). */
export const OWED_REFUND_ITEM: ItemKindText = kind(
  'A refund did not go through and is still owed to the customer',
  'Close it only if the customer is not owed this money any more: they then stop reading that Fixora owes it. If the refund was too large, close this and ask for a new refund of what is really owed. Otherwise send the refund again on this page, which also closes this item. If the card provider cannot give the money back, and Fixora gave it back another way, write that down on this page.',
);

/** G-COM-005-37: the last such item cannot be closed before the read and its confirmation settled it. */
export const REFUND_IN_QUESTION_ITEM: ItemKindText = kind(
  'A refund that was recorded as paid may have failed',
  'Do not close it yet. Check this refund with the provider on this page. If the provider shows that it failed, another staff member confirms that: the refund then counts as not paid, and it can be asked for again. If the provider shows it as paid, this item can be closed.',
);

/** The same, once a newer refund counts in its place: that one is on its way, or owed itself (G-COM-005-38). */
export const REPLACED_REFUND_ITEM: ItemKindText = kind(
  'A refund did not go through, and a newer refund counts in its place',
  'See the newer refund on this page: it tells whether the customer got the money. If the customer should get both, finish the newer one first, and then ask for a new refund of this amount. This item can be closed.',
);

/** The same, once another refund gave the money back: nothing is left to send. */
export const COVERED_REFUND_ITEM: ItemKindText = kind(
  'A refund did not go through, and the money was given back since',
  'Nothing is owed for this refund any more. Close the item.',
);

/** A kind added to the server later is shown as sent, treated as a possible dispute (careful side). */
export const itemKind = (code: string, aboutPayout = false): ItemKindText =>
  (aboutPayout && code === 'SWEEP_ADVANCE_FAILED' ? PAYOUT_STEP_FAILED : undefined) ??
  (Object.hasOwn(ITEM_KIND, code) ? ITEM_KIND[code] : undefined) ??
  kind(`Another kind of item (${code})`, LOOKED, true);

/** The rules refused a report about a dispute: it is as strict as one that could not be recorded. */
const REFUSED_DISPUTE = kind(
  'A dispute was reported that did not fit the payment',
  NEVER_RECORDED,
  true,
);
const CHECK_FIRST =
  'First use “Check the disputes at the provider” on this page. Close this item once that check shows how every dispute ended, and write in the reason what it showed. Closing it alone lets no refund go: the check does.';

/** An item of this payment: its kind, and more where the payment says more (G-COM-005-16). */
export function itemText(payment: StaffPaymentResponse, item: PaymentItem): ItemKindText {
  const text =
    item.kind === 'PROVIDER_FACT_REFUSED' && item.about_dispute
      ? REFUSED_DISPUTE
      : itemKind(item.kind, isAboutPayout(payment, item));
  // where a refund can follow, the provider's list settles such a report
  return payment.dispute_return !== null && text.before === NEVER_RECORDED
    ? kind(text.label, CHECK_FIRST, true)
    : text;
}

/** What to do or check before this item is closed. */
export const beforeClosing = (
  item: { readonly kind: string; readonly difference: unknown },
  aboutPayout = false,
  text = itemKind(item.kind, aboutPayout),
) => {
  return isNoAmount(item.difference) ? (text.beforeAtZero ?? text.before) : text.before;
};

/** The button under the open items. */
export const SHOW_MORE = 'Show more items';

/**
 * How to find an item on the list, for the pages that send somebody there. The button is there only while more
 * items are open than are shown, and never with an older server, so no page promises it.
 */
export const FIND_THE_ITEM = `The oldest items come first. If it is not among them, press “${SHOW_MORE}” for as long as the list offers it. If it is still not there, tell the commerce lead.`;

/** The same for a dispute that matches no payment: there is no payment here to look at (G-COM-004-9). */
export const UNMATCHED_DISPUTE_CLOSE_EFFECT =
  'Once no such item is open, payouts can be sent again. If the dispute turns out to belong to a payment, closing this item can let that payout be sent. The server then does not let you send it yourself: another staff member must.';

/** The same for a charge that two staff members recorded: it has no payout (G-COM-005-16). */
export const RECORDED_CLOSE_EFFECT =
  'No payout follows from this charge. Whoever closes an item about a dispute may not ask for a refund of this charge afterwards: another staff member must.';

export const DISPUTE_CLOSE_EFFECT =
  'Closing an item about a dispute can let the payout be sent, even when the dispute is real. The server then does not let you send that payout yourself: another staff member must.';

/** What closing an item about a dispute does; an ordinary charge can have a payout and a refund (G-COM-005-34). */
export const disputeCloseEffect = (payment: StaffPaymentResponse): string =>
  payment.recorded_charge
    ? RECORDED_CLOSE_EFFECT
    : payment.dispute_return === null
      ? DISPUTE_CLOSE_EFFECT
      : `${DISPUTE_CLOSE_EFFECT} You may not ask for a refund of this charge afterwards either.`;
