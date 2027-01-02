import { createHash } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  latestClosedCallRead,
  latestSilentPayoutRead,
  listOwnAnswers,
} from '@fixora/platform-payments';

import type {
  ItemSettlement,
  Payment,
  Payout,
  PayoutReleaseIntent,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_NOT_APPLICABLE } from '../../domain/errors/commerce-application-errors.js';
import type { ReconciliationKind } from './advance.js';
import { isOtherHoldNamed, makesHold } from './holds.js';
import { isRefundListAgreedSince } from './refund-checks.js';
import { isRecordedRefundSaidFailed } from './refund-failed.js';
import { type CommerceRuntime, requireExpectedVersion } from './runtime.js';

/**
 * Alerts that say that money may be in the wrong place (FIX-COM-005 box 4, recommended option taken under the
 * part-owner's standing instruction, test money). One person cannot click such an alert away. It ends by the
 * command that settles it; or outside Fixora, when one person states what was found and done at the provider and
 * ANOTHER person confirms it. That changes no amount and no state, and lifts nothing that a rule holds back.
 *
 * Which items are of this sort follows from the kind and from what the item is about at that moment. Nothing is
 * marked, so it holds for the items that were open before. The table is in
 * `docs/implementation/FIX-COM-005-alerts-plan.md`.
 */
export type AlertMeaning =
  /** A payout was reported otherwise than Fixora recorded it. */
  | 'PAYOUT_SAID_OTHERWISE'
  /** A refund was reported otherwise: it may be paid twice, or above the charge. */
  | 'REFUND_SAID_OTHERWISE'
  /** A hold was told of that Fixora does not count on, or beside another one. */
  | 'HOLD_SAID_OTHERWISE'
  /** The number of a request had carried another one: somebody else's card may be held or charged. */
  | 'OTHER_REQUEST'
  /** A charge was reported otherwise than recorded, after this job was settled. */
  | 'CHARGE_SAID_OTHERWISE'
  /** Money moved at the provider that no payment has. */
  | 'MONEY_OF_NO_PAYMENT';

/**
 * The kinds that one person closes, whatever they are about: nobody says that money is in the wrong place. The six
 * `PAY_WAITS_*` are among them. They say that the company's pay waits, five for a rule of the owners and one for a
 * refund that is not certain. Nobody can click such an item away: it cannot be closed while its reason holds
 * (`PAY_UNDECIDED`), and the regular check opens it again when the reason comes back. Every kind is either here or
 * needs two people for something that it can be about; a new one that is neither fails `alert-settlement.test.ts`.
 */
export const ONE_PERSON_KINDS: ReadonlySet<string> = new Set([
  'PROVIDER_NOT_APPLIED',
  'PROVIDER_CALL_NOT_SENT',
  'CONFIRMATION_REQUIRED',
  'SWEEP_ADVANCE_FAILED',
  'WORK_ORDER_NOT_CHARGEABLE',
  'HOLD_NOT_RELEASED',
  'CHARGED_JOB_ENDED',
  'PAYOUT_NOT_CREATED',
  'DISPUTE_OPENED',
  'DISPUTE_CLOSED',
  'DISPUTE_NOT_RECORDED',
  'UNMATCHED_AUTHORIZATION',
  'UNMATCHED_DISPUTE',
  'PAYEE_NOT_READY',
  'UNREADABLE_PROVIDER_EVENT',
  'PAY_WAITS_CHARGE_DIFFERS',
  'PAY_WAITS_UNFINISHED_JOB',
  'PAY_WAITS_DISPUTE_LOST',
  'PAY_WAITS_DISPUTE_UNSETTLED',
  'PAY_WAITS_REFUND_PAID',
  'PAY_WAITS_REFUND_UNCLEAR',
  'HOLD_ENDS_SOON',
  'HOLD_LAPSED',
] as const satisfies readonly ReconciliationKind[]);

const PAYOUT_KINDS: ReadonlySet<string> = new Set([
  'PROVIDER_ANSWER_CONFLICT',
  'PROVIDER_OUTCOME_UNKNOWN',
  'APPLY_CONFLICT',
  'PROVIDER_FACT_REFUSED',
]);
const REFUND_KINDS: ReadonlySet<string> = new Set([
  'PROVIDER_ANSWER_CONFLICT',
  'PROVIDER_FACT_REFUSED',
]);
const HOLD_KINDS: ReadonlySet<string> = new Set([
  'PROVIDER_ANSWER_CONFLICT',
  'PROVIDER_OUTCOME_UNKNOWN',
]);
/** A raise is not among them: it is the same hold, for another amount. */
const HOLD_REQUESTS: ReadonlySet<string> = new Set([
  'authorize',
  'replaceAuthorization',
  'releaseAuthorization',
]);
const UNMATCHED_MONEY: ReadonlySet<string> = new Set([
  'UNMATCHED_CAPTURE',
  'UNMATCHED_REFUND',
  'UNMATCHED_PAYOUT',
]);

export const meaningOfUnmatched = (kind: string): AlertMeaning | null =>
  UNMATCHED_MONEY.has(kind) ? 'MONEY_OF_NO_PAYMENT' : null;

/** What the item of a payment is about: a request of the payment, or one of its payouts. */
export interface ItemRequest {
  readonly payment: Pick<Payment, 'id' | 'provider' | 'state'>;
  readonly request: ProviderCallIntent | undefined;
  readonly release: PayoutReleaseIntent | undefined;
  readonly payout: Payout | undefined;
}

/**
 * The answer to this request was unclear when the item was opened, and the provider's own report settled it since:
 * an ordinary lost answer. Nothing was said about it afterwards, or that would have an item of its own. It is no
 * ordinary one when the request is for a hold and another hold is named too (`twoNeededFor`).
 */
const isAnsweredSince = (
  item: Pick<ReconciliationItem, 'id' | 'kind'>,
  request: Pick<ProviderCallIntent, 'reconciliationItemId' | 'resolution'>,
): boolean =>
  item.kind === 'PROVIDER_OUTCOME_UNKNOWN' &&
  request.reconciliationItemId === item.id &&
  request.resolution === 'APPLIED';

export function meaningOfItem(
  item: Pick<ReconciliationItem, 'id' | 'kind' | 'payoutId'>,
  { payment, request, release, payout }: ItemRequest,
): AlertMeaning | null {
  const { kind } = item;
  if (ONE_PERSON_KINDS.has(kind)) return null;
  if (payout !== undefined || item.payoutId !== null) {
    if (kind === 'PROVIDER_DECLINED') {
      return payout?.state === 'PAID' ? 'PAYOUT_SAID_OTHERWISE' : null;
    }
    if (!PAYOUT_KINDS.has(kind)) return null;
    return release !== undefined && isAnsweredSince(item, release) ? null : 'PAYOUT_SAID_OTHERWISE';
  }
  // also of a request for the payer's customer record: the other request under that number may have been about money
  if (kind === 'PROVIDER_CALL_MISMATCH') return 'OTHER_REQUEST';
  if (request === undefined) return null;
  const { providerOperation } = request;
  if (providerOperation === 'refund') {
    return REFUND_KINDS.has(kind) ? 'REFUND_SAID_OTHERWISE' : null;
  }
  if (HOLD_REQUESTS.has(providerOperation)) {
    return HOLD_KINDS.has(kind) && !isAnsweredSince(item, request) ? 'HOLD_SAID_OTHERWISE' : null;
  }
  // while the charge is still owed, closing the doubt leaves an item that says so, and whoever closed it does not
  // charge again: two people already
  return providerOperation === 'capture' &&
    kind === 'PROVIDER_ANSWER_CONFLICT' &&
    payment.state !== 'CAPTURE_PENDING'
    ? 'CHARGE_SAID_OTHERWISE'
    : null;
}

/**
 * Whether a look at the provider, begun after everything that was reported about this refund, shows that the
 * records agree: the refund is recorded as paid, the provider's list was read to its end, and every refund in it is
 * one Fixora recorded, with the same amount. Then nothing is in doubt any more, and one person closes the item. A
 * refund that was not found, a list that was not read to its end and a look that was too early never count.
 */
async function isRefundSeenAsRecorded(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents' | 'settlements'>,
  tx: Transaction,
  item: ReconciliationItem,
  { payment, request }: ItemRequest,
): Promise<boolean> {
  if (request === undefined) return false;
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const refund = refunds.find((r) => r.id === request.refundId);
  if (refund?.status !== 'COMPLETED') return false;
  if (await isRecordedRefundSaidFailed(runtime, tx, payment, refund, request)) return false;
  const answers = await listOwnAnswers(tx, request.operationId);
  return isRefundListAgreedSince(runtime, tx, payment, [
    item.openedOrder,
    await runtime.settlements.latestRefundReport(tx, request.operationId),
    ...answers.map((answer) => answer.savedOrder),
  ]);
}

/** Why one person cannot close this item, or `null` when one person can. */
export async function twoNeededFor(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents' | 'settlements' | 'intents'>,
  tx: Transaction,
  item: ReconciliationItem,
  about: ItemRequest,
): Promise<AlertMeaning | null> {
  const { payment, request } = about;
  const meaning = meaningOfItem(item, about);
  // the answer settled one hold and another one is named: this item is all that tells of it (G-COM-005-51)
  if (
    meaning === null &&
    request !== undefined &&
    makesHold(request) &&
    // whatever it was opened for: an item keeps the kind it was opened with
    request.reconciliationItemId === item.id &&
    // decided in whatever way: also a request that the provider refused says nothing about the other hold
    request.resolution !== null &&
    (await isOtherHoldNamed(runtime, tx, payment, request))
  ) {
    return 'HOLD_SAID_OTHERWISE';
  }
  if (meaning !== 'REFUND_SAID_OTHERWISE') return meaning;
  return (await isRefundSeenAsRecorded(runtime, tx, item, about)) ? null : meaning;
}

const digestOf = (known: readonly string[]): string =>
  createHash('sha256')
    .update([...known].sort().join('\n'))
    .digest('hex');

/**
 * The item as it is once nobody else can change it. A report that joined it, or a closing, may have come between the
 * first read and this lock: then the person has read another version than the one that a statement would be about.
 */
export async function lockItemAsRead(
  runtime: Pick<CommerceRuntime, 'reconciliation' | 'settlements'>,
  tx: Transaction,
  read: ReconciliationItem,
): Promise<void> {
  await runtime.settlements.lockItem(tx, read.id);
  const now = await runtime.reconciliation.loadReconciliationItem(tx, read.id);
  if (now === undefined) throw new Error('an open item vanished');
  requireExpectedVersion(now.version, read.version);
}

/**
 * Everything Fixora knows about the case, as one value. A statement stands only while this is what it was, so any
 * report, answer, item, request, amount or new finding in between voids it. What is compared is what each
 * transaction can see, not a time or a number, so it does not matter in which order two of them committed.
 */
export async function evidenceOfItem(
  runtime: Pick<CommerceRuntime, 'settlements'>,
  tx: Transaction,
  item: Pick<ReconciliationItem, 'version'>,
  meaning: AlertMeaning,
  { payment, request, release }: ItemRequest,
): Promise<string> {
  const known = [
    meaning as string,
    `version:${String(item.version)}`,
    ...(await runtime.settlements.knownOfPayment(tx, payment.id)),
  ];
  const operationId = request?.operationId ?? release?.operationId;
  if (operationId !== undefined) {
    known.push(`answers:${String((await listOwnAnswers(tx, operationId)).length)}`);
  }
  if (request !== undefined) {
    const read = await latestClosedCallRead(tx, request.operationId);
    known.push(`read:${read?.finding ?? ''}:${read?.ofHold ?? ''}:${read?.holdShown ?? ''}`);
  }
  if (release !== undefined) {
    const read = await latestSilentPayoutRead(tx, release.operationId);
    known.push(`read:${read?.finding ?? ''}:${read?.fact?.providerReference ?? ''}`);
  }
  return digestOf(known);
}

export const evidenceOfReport = async (
  runtime: Pick<CommerceRuntime, 'settlements'>,
  tx: Transaction,
  itemId: string,
): Promise<string> => digestOf(await runtime.settlements.knownOfReport(tx, itemId));

export const notApplicable = (reason: string): AppError =>
  new AppError(COMMERCE_RECONCILIATION_NOT_APPLICABLE, { details: { reason } });

/** What the item's own command hands to a step of two people, under its locks and after its own refusals. */
export interface AlertCase {
  readonly item: ReconciliationItem;
  readonly evidence: string;
  /** The request whose money it is about; `null` when no request is known. */
  readonly operationId: string | null;
}

/**
 * A step of the two people: `undefined` when the item stays open, or the statement that is confirmed now, with which
 * the item's own command then closes it.
 */
export type SettlementStep = (
  tx: Transaction,
  found: AlertCase,
) => Promise<ItemSettlement | undefined>;

/** The words an audit record keeps of a closing by two people. */
export const settledBy = (settled: ItemSettlement | undefined): Readonly<Record<string, string>> =>
  settled === undefined
    ? {}
    : {
        settled_outside: settled.finding,
        settlement_id: settled.id,
        stated_by_user_id: settled.statedByUserId,
      };
