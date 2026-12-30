import type {
  ReconciliationItemListResponse,
  RecoverCustomerRecordResponse,
} from '@fixora/api-client';

import { type ItemKindText, itemKind } from './labels';
import { type PaymentItem, subjectOf } from './offer';

/**
 * A customer record, or a contractor company's account, whose answer from the provider was
 * lost (FIX-OPSW-008 plan section 4c; G-COM-002-9, G-COM-002-11 b; ADR-0019, amendment 2026-12-24,
 * part B): which items are about one, what each answer means in plain words, and what may follow it.
 * This guides a person; the server checks everything again and decides.
 */

export type LostSubject = 'customer' | 'company';
export type RecoveryResult = RecoverCustomerRecordResponse['result'];

type ListedItem = ReconciliationItemListResponse['items'][number];

const UNCLEAR = 'PROVIDER_OUTCOME_UNKNOWN';
/** An unused second record or account may stand at the provider (Commerce: `SPARE_KIND`). */
const SPARE = 'CONFIRMATION_REQUIRED';

/**
 * The company an item names; such an item names no payment. An API that is older than this screen leaves
 * the field out, and then no item names one.
 */
export const companyOf = (
  item: Partial<Pick<ListedItem, 'payee_organization_id'>>,
): string | undefined => item.payee_organization_id ?? undefined;

/**
 * About a company's account. A payout report that matches nothing names its company too, but is handled
 * with the other reports.
 */
export const isAboutCompany = (
  item: Partial<Pick<ListedItem, 'payee_organization_id' | 'kind'>>,
): boolean => companyOf(item) !== undefined && item.kind?.startsWith('UNMATCHED_') !== true;

/**
 * Fixora has the record or account already, so an older request for one is neither looked for nor sent again.
 * An API that is older than this screen leaves the field out.
 */
const isHeld = (item: { readonly record_held?: boolean }): boolean => item.record_held === true;

export const isLostCompanyAccount = (
  item: Pick<ListedItem, 'payee_organization_id' | 'kind' | 'record_held'>,
): boolean => isAboutCompany(item) && item.kind === UNCLEAR && !isHeld(item);

/** The server says what the item is about (section 4d, P-7); without its word nothing is guessed. */
export const isLostCustomerRecord = (item: PaymentItem): boolean =>
  item.kind === UNCLEAR && subjectOf(item) === 'CUSTOMER_RECORD' && !isHeld(item);

const NAME: Readonly<Record<LostSubject, string>> = Object.freeze({
  customer: 'customer record',
  company: 'account',
});

/** The closed words that differ between the two. */
export const lostName = (subject: LostSubject): string => NAME[subject];

export const closingLostRecord = (subject: LostSubject): string =>
  `This is the last step after “The provider did not take the request”. Send it again first. Closing works once that is no longer possible: 23 hours after the first request, or at once if the provider refused it. Until then the server refuses it: closing would leave ${
    subject === 'customer' ? 'the customer' : 'the company'
  } held with nothing showing it.`;

export const CUSTOMER_ITEM: ItemKindText = Object.freeze({
  label: 'The answer about a customer record was lost',
  before: closingLostRecord('customer'),
  dispute: false,
});

/** The customer has a record, and an older request for one ended beside it (`endSpareAsk`). Wording waits for approval. */
export const SPARE_CUSTOMER_ITEM: ItemKindText = Object.freeze({
  label: 'The provider may have made a second record for this customer',
  before:
    'The customer has a record: Fixora keeps using the one it stored first. Look at the provider whether an unused second one is there, and write in the reason what you found.',
  dispute: false,
});

const NOTHING_WAITS =
  'Nothing waits for the older request, and it is not sent again. Look at the provider whether it made an unused second one, and write in the reason what you found. If the server says that an answer may still arrive, try again later.';

const SECOND_SET_UP =
  'If the company did set up a second one, leave this item open and tell the commerce lead: Fixora sends its money to the account it holds, not to that one.';

/** The answer was lost, and the customer has got a record since. Wording waits for approval. */
export const HELD_CUSTOMER_ITEM: ItemKindText = Object.freeze({
  label: 'An older request for a customer record got no answer',
  before: `The customer has a record: Fixora holds it and keeps using it. ${NOTHING_WAITS}`,
  dispute: false,
});

/** The same for a company's account. Wording waits for approval. */
export const HELD_COMPANY_ITEM: ItemKindText = Object.freeze({
  label: 'An older request for a company’s account got no answer',
  before: `The company has its account: Fixora holds it and keeps using it. ${NOTHING_WAITS} ${SECOND_SET_UP}`,
  dispute: false,
});

const RECORDS_DISAGREE =
  'Nothing on this page settles which record is right: tell the commerce lead. The server refuses to close this while the request is still open and no record is stored.';

/** The provider answered one request with two records. Wording waits for approval. */
export const CONFLICT_CUSTOMER_ITEM: ItemKindText = Object.freeze({
  label: 'The provider’s answers about a customer record disagree',
  before: `The provider may have made two records for this customer. ${RECORDS_DISAGREE}`,
  dispute: false,
});

/** The number of the request had carried another one. Wording waits for approval. */
export const MISMATCH_CUSTOMER_ITEM: ItemKindText = Object.freeze({
  label: 'A request for a customer record does not match its record at the provider',
  before: `The other request under this number may have been about money. ${RECORDS_DISAGREE}`,
  dispute: false,
});

const CUSTOMER_ITEMS: Readonly<Record<string, ItemKindText>> = Object.freeze({
  [UNCLEAR]: CUSTOMER_ITEM,
  [SPARE]: SPARE_CUSTOMER_ITEM,
  PROVIDER_ANSWER_CONFLICT: CONFLICT_CUSTOMER_ITEM,
  PROVIDER_CALL_MISMATCH: MISMATCH_CUSTOMER_ITEM,
});

/** The words of an item about a customer record, where it has its own. */
export const customerRecordItem = (item: PaymentItem): ItemKindText | undefined => {
  if (subjectOf(item) !== 'CUSTOMER_RECORD') return undefined;
  if (item.kind === UNCLEAR && isHeld(item)) return HELD_CUSTOMER_ITEM;
  return Object.hasOwn(CUSTOMER_ITEMS, item.kind) ? CUSTOMER_ITEMS[item.kind] : undefined;
};

const DISAGREE =
  'Nothing on this page settles which account is right: tell the commerce lead. The server refuses to close this while the request is still open and no account is stored.';

/** The kinds the server opens for a company's account; `lost-records.test.ts` holds them to its list. */
export const COMPANY_ITEM: Readonly<Record<string, ItemKindText>> = Object.freeze({
  PROVIDER_OUTCOME_UNKNOWN: Object.freeze({
    label: 'The answer about a company’s account was lost',
    before: closingLostRecord('company'),
    dispute: false,
  }),
  PROVIDER_ANSWER_CONFLICT: Object.freeze({
    label: 'The provider’s answers about a company’s account disagree',
    before: `The provider may have made two accounts for this company. ${DISAGREE}`,
    dispute: false,
  }),
  PROVIDER_CALL_MISMATCH: Object.freeze({
    label: 'A request for a company’s account does not match its record at the provider',
    before: DISAGREE,
    dispute: false,
  }),
  // this wording waits for approval
  CONFIRMATION_REQUIRED: Object.freeze({
    label: 'The provider may have made a second account for this company',
    before:
      'The company has its account: Fixora keeps using the one it stored first. Look at the provider whether an unused second one is there, and write in the reason what you found. ' +
      SECOND_SET_UP,
    dispute: false,
  }),
  // G-COM-002-7; this wording waits for approval
  PAYEE_NOT_READY: Object.freeze({
    label: 'A company’s account at the provider stopped a payment',
    before:
      'The provider does not say that this company’s account is active, or it could not be asked. Until it does, no customer can start a payment for this company and no money is sent to it. Open the company and see whether its setup at the provider is finished. Closing this item does not make the account active; if another payment is stopped, a new item opens.',
    dispute: false,
  }),
});

export const companyItem = ({
  kind,
  record_held = false,
}: Pick<ListedItem, 'kind' | 'record_held'>): ItemKindText => {
  if (kind === UNCLEAR && record_held) return HELD_COMPANY_ITEM;
  return (Object.hasOwn(COMPANY_ITEM, kind) ? COMPANY_ITEM[kind] : undefined) ?? itemKind(kind);
};

/** The last answer about one item: kept in the page's memory with what was typed (L-5). */
export interface RecoveryAnswer {
  readonly result: RecoveryResult;
  /** When the provider made the one that was found, exactly as the server sent it. */
  readonly createdAt: string | null;
}

export const keepAnswer = ({ result, createdAt }: RecoveryAnswer): string =>
  createdAt === null ? result : `${result} ${createdAt}`;

/** `answer`: confirm without a time, because the request has its answer already (L-9). */
export type NextStep = 'confirm' | 'answer' | 'repeat';

interface ResultText {
  readonly title: string;
  readonly body: string;
  /** What the page offers next, beside looking again. */
  readonly next?: readonly NextStep[];
}

const TELL_LEAD = 'Do not send the request again: tell the commerce lead.';
const AGAIN_WINDOW =
  'That works for 23 hours after the first request; later the server refuses it.';

type Words = (name: string, subject: LostSubject) => ResultText;

const RESULT_TEXT: Readonly<Record<RecoveryResult, Words>> = {
  FOUND: (name) => ({
    title: `One ${name} was found`,
    body: 'Nothing is stored yet. The time should be close to the time this item was opened, or a little before it. If it is, confirm it below.',
    next: ['confirm'],
  }),
  NONE: (name) => ({
    title: `No ${name} was found. That proves nothing`,
    body: `The provider may still have made it, and may show it later. Nothing was changed. You can look again, or send the same request again below. ${AGAIN_WINDOW}`,
    next: ['repeat'],
  }),
  SEVERAL: (name) => ({
    title: `More than one ${name} was found`,
    body: `Fixora cannot tell which one is right. Nothing was changed. ${TELL_LEAD}`,
  }),
  TAKEN: (name, subject) => ({
    title: `Fixora already holds a ${name} that is in the way`,
    body: `It holds the one that was found for someone else, or it holds one for this ${subject} already. If you sent the request again, nothing was sent. Nothing was changed. ${TELL_LEAD}`,
  }),
  UNREADABLE: () => ({
    title: 'The provider’s list could not be read to its end',
    body: 'So it is not known whether one is there. Nothing was changed. Look again in a moment. If it keeps happening, tell the commerce lead.',
  }),
  ANSWERED: () => ({
    title: 'The provider has answered in the meantime',
    body: 'Its answer waits to be saved. Confirm it below: nothing is sent. This has no time limit.',
    next: ['answer'],
  }),
  NOT_TAKEN: (_, subject) => ({
    title: 'The provider did not take the request',
    body: `So this request made nothing. Send the same request again first. ${AGAIN_WINDOW} If it is too late, if the provider refused the request, or if the page says that it is already settled while the item is still open, close the item: that ends the request, and ${
      subject === 'customer'
        ? 'the customer can then try again'
        : 'the company can then be set up again'
    }.`,
    next: ['repeat', 'answer'],
  }),
  IN_PROGRESS: () => ({
    title: 'A request is on its way',
    body: 'Nobody has to do anything now. Wait a minute, then look again.',
  }),
  STILL_UNCLEAR: (name) => ({
    title: 'The answer was lost again',
    body: `It is still not known whether the ${name} was made. Look for it first. If none is found, you can send the same request again. ${AGAIN_WINDOW}`,
    next: ['repeat'],
  }),
  REPEAT_NOT_TAKEN: (name) => ({
    title: 'The provider did not take it this time',
    body: `That says nothing about the first request, which may have made the ${name}. Wait a moment, then look or send it again. ${AGAIN_WINDOW}`,
    next: ['repeat'],
  }),
  REPEAT_REFUSED: (name) => ({
    title: 'The provider refused it this time',
    body: `That says nothing about the first request, which may have made the ${name}. Something must be put right first. ${TELL_LEAD}`,
  }),
  CONFLICT: () => ({
    title: 'The provider’s answers do not agree',
    body: `It named two different ones, or one that Fixora already holds elsewhere. This item was closed, and a new open item says so. Nothing here settles which one is right: tell the commerce lead.`,
  }),
  RECORDED: (name, subject) => ({
    title: `The ${name} is stored and the item is closed`,
    body:
      subject === 'customer'
        ? 'The customer can enter a card now.'
        : 'The company still has to finish its setup at the provider before it can be paid.',
  }),
};
export const RECOVERY_RESULT = Object.freeze(RESULT_TEXT);

/** `madeAt` is the time of a found record as the page shows times, or null. */
export function recoveryWords(
  subject: LostSubject,
  result: RecoveryResult,
  madeAt: string | null,
): { readonly title: string; readonly body: string } {
  const { title, body } = RECOVERY_RESULT[result](NAME[subject], subject);
  return {
    title: `${title}${result === 'FOUND' && madeAt !== null ? `, made ${madeAt}` : ''}.`,
    body,
  };
}

/** What a person may do after the last answer (L-2), first things first. Without one, only looking. */
export function nextSteps(answer: RecoveryAnswer | undefined): readonly NextStep[] {
  if (answer === undefined) return [];
  const { next = [] } = RECOVERY_RESULT[answer.result](NAME.customer, 'customer');
  // the server compares the time of a found one, so there is nothing to confirm without it
  return answer.createdAt === null ? next.filter((step) => step !== 'confirm') : next;
}

export function readAnswer(text: string): RecoveryAnswer | undefined {
  const [result = '', createdAt = null] = text.split(' ');
  return Object.hasOwn(RECOVERY_RESULT, result)
    ? { result: result as RecoveryResult, createdAt }
    : undefined;
}
