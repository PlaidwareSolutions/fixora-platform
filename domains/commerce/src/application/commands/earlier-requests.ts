import type { Transaction } from '@fixora/platform-database';
import {
  type PaymentCallStanding,
  latestClosedCallRead,
  readPaymentCallStanding,
  readUncomparedAnswer,
} from '@fixora/platform-payments';

import type {
  IntentProviderOperation,
  Payment,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import { type Precondition, precondition } from '../../domain/state-machines/common.js';
import { tookNothing } from './capture-attempts.js';
import { isEndedPaymentCharged } from './ended-payments.js';
import { holdNewsAfterTheEnd } from './every-hold.js';
import { isOtherHoldNamed, makesHold } from './holds.js';
import { isRecordedRefundSaidFailed } from './refund-failed.js';
import { isHoldReportedCharged, isShownDoneOnly, mayStillBePaid } from './provider-record.js';
import { wasRefundSaidPaid } from './refund-record.js';
import { readRefundNews } from './refund-news.js';
import type { CommerceRuntime } from './runtime.js';
import { unsettledHoldsOf } from './several-holds.js';

/**
 * Whether an earlier request may still move money (G-COM-002-14). A provider report can say
 * "declined" before the call itself answers, and the call may then answer that it succeeded. So a
 * second hold, raise or refund is sent only once the earlier one is out of the way. It is asked twice:
 * when a person asks, and in the claim just before the send, because news can arrive in between.
 */
export type EarlierRequestInTheWay = Extract<
  Precondition,
  'EARLIER_ANSWER_IN_CONFLICT' | 'EARLIER_REQUEST_UNDECIDED' | 'EARLIER_REFUND_NOT_CHECKED'
>;

/** The requests this check covers. A capture (FIX-COM-005) and a release have rules of their own. */
export type GuardedOperation = Exclude<IntentProviderOperation, 'capture' | 'releaseAuthorization'>;

const MORE_HELD: readonly IntentProviderOperation[] = [
  'adjustAuthorization',
  'replaceAuthorization',
];
/** A raise and a new hold in its place ask for the same money, so each stands in the other's way. */
const SAME_KIND: Readonly<Record<GuardedOperation, readonly IntentProviderOperation[]>> =
  Object.freeze({
    authorize: ['authorize'],
    adjustAuthorization: MORE_HELD,
    replaceAuthorization: MORE_HELD,
    refund: ['refund'],
  });

/** Whether two answers about the request disagree: an open item says so, or a saved answer nobody was told about yet. */
const hasAnswerConflict = async (
  tx: Transaction,
  operationId: string,
  items: readonly Pick<ReconciliationItem, 'kind' | 'status'>[],
): Promise<boolean> =>
  items.some((item) => item.status === 'OPEN' && item.kind === 'PROVIDER_ANSWER_CONFLICT') ||
  // G-COM-002-13: a contradiction that is saved and nobody was told about yet
  (await readUncomparedAnswer(tx, operationId))?.conflict === true;

/**
 * The first part of `requestInTheWay` alone, for a charge: the hold that it takes is made, so only a contradiction
 * about the first hold counts (G-COM-005-60). It does not read the calls' own table, which a send writes to.
 */
export const isHoldAnswerInConflict = async (
  runtime: Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  { operationId }: Pick<ProviderCallIntent, 'operationId'>,
): Promise<boolean> =>
  hasAnswerConflict(
    tx,
    operationId,
    await runtime.reconciliation.listItemsOfOperation(tx, operationId),
  );

/**
 * Why this request is still in the way, or `undefined` when it is not:
 *
 * - two answers about it disagree and a person has not closed the item, or was not told yet;
 * - it is not decided yet;
 * - it is decided, but nothing proves the outcome. Proof is a success that was applied, or the call's
 *   own answer that it took nothing, at its only attempt (a second attempt says nothing about the
 *   first: G-COM-005-9). A request that was never sent took nothing. Failing that, a person must have
 *   checked it (`isCheckByPerson`), with no item left open. For a hold, Fixora's own latest read that
 *   it is gone counts as well (G-COM-005-15), and for every one that two people saw at the provider that it
 *   never arrived (G-COM-002-16).
 *
 * The call's own "succeeded" is no proof while a decline was reported: the request then ended as
 * declined, and the answer may be saved and not compared yet (review of #803, HIGH 1).
 */
export async function requestInTheWay(
  runtime: Pick<
    CommerceRuntime,
    'reconciliation' | 'providerEvents' | 'intents' | 'payments' | 'keptHolds'
  >,
  tx: Transaction,
  request: ProviderCallIntent,
): Promise<EarlierRequestInTheWay | undefined> {
  const { operationId, resolution } = request;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
  const open = items.filter(
    (item) =>
      item.status === 'OPEN' &&
      // once two people ended it, that a refund is still owed raises no doubt about it
      !(request.notTakenAt !== null && item.kind === 'PROVIDER_NOT_APPLIED'),
  );
  if (await hasAnswerConflict(tx, operationId, open)) return 'EARLIER_ANSWER_IN_CONFLICT';
  if (resolution === null) return 'EARLIER_REQUEST_UNDECIDED';
  // G-COM-002-23: a report that does not say clearly what became of a refund that ended unpaid
  if (
    open.some((item) => item.kind === 'PROVIDER_OUTCOME_UNKNOWN') &&
    (await runtime.providerEvents.hasReportedRefund(tx, { operationId, references: [] }))
  ) {
    return 'EARLIER_REQUEST_UNDECIDED';
  }
  const call = await readPaymentCallStanding(tx, operationId);
  if (call === undefined) return undefined;
  // one hold of this request that is gone says nothing about another one (ADR-0023 RH-16)
  if (
    makesHold(request) &&
    (
      await unsettledHoldsOf(
        runtime,
        tx,
        await runtime.payments.loadPayment(tx, request.paymentId),
        request,
      )
    ).length > 0
  ) {
    return 'EARLIER_REQUEST_UNDECIDED';
  }
  // two people saw at the provider that it never arrived (G-COM-002-16), and nothing was said about it since
  if (
    request.notTakenAt !== null &&
    open.length === 0 &&
    !(await runtime.providerEvents.hasReportOfCall(tx, operationId))
  ) {
    return undefined;
  }
  // its payment ended because its hold, or every one that it can have made, was seen gone (G-COM-005-15). What the
  // provider told of since stops a new card until a person has looked at it and closed the item about it
  if (open.length === 0) {
    const news = await holdNewsAfterTheEnd(runtime, tx, request, items);
    // the item that the confirmation closed is no check of what came later
    if (news === 'OPEN') return 'EARLIER_REQUEST_UNDECIDED';
    if (news !== undefined && request.notTakenAt !== null) return undefined;
  }
  if (resolution === 'APPLIED') {
    if (await runtime.providerEvents.hasAppliedConfirmation(tx, operationId)) return undefined;
    const declines = await runtime.providerEvents.reportedDeclineReferences(tx, operationId);
    if (call.ownAnswer === 'SUCCEEDED' && declines.length === 0) return undefined;
    // G-COM-002-16, G-COM-002-33, G-COM-005-44: the call answered "pending", and a person confirmed what Fixora's
    // latest read shows: that it was done. The confirmation gives request and item one time, as below
    if (open.length === 0 && declines.length === 0) {
      const read = await latestClosedCallRead(tx, operationId);
      // of a hold "succeeded" says that it was charged; that it was made is a value of its own
      if (makesHold(request) ? read?.holdShown === 'MADE' : read?.finding === 'SUCCEEDED') {
        return undefined;
      }
    }
  }
  const tookNothing = call.ownAnswer === 'DECLINED' || call.ownAnswer === 'NOT_APPLIED';
  if (tookNothing && call.attempts === 1) return undefined;
  // G-COM-005-15: Fixora's latest read shows this hold gone. A confirmation that also closed the request
  // gives request and item one time, so `isCheckByPerson` cannot see it; what is asked here is the read,
  // not who confirmed it. One kept since that does not show the hold gone counts against it
  if (
    open.length === 0 &&
    makesHold(request) &&
    (await latestClosedCallRead(tx, operationId))?.finding === 'DECLINED'
  ) {
    return undefined;
  }
  const checked = open.length === 0 && items.some((item) => isCheckByPerson(item, call, request));
  return checked ? undefined : 'EARLIER_REQUEST_UNDECIDED';
}

/**
 * Whether the closing of this item was a person's check of a request that had already ended. All
 * times are the database's (`updated_at`), like the call record's, so a server clock that runs ahead
 * or behind changes nothing. A closing counts when
 *
 * - the call could no longer answer, and
 * - it came after the request ended. The transaction that applies the call's own answer closes the
 *   item it settles, in the name of whoever pressed READ: that person checked nothing about an
 *   earlier attempt. A lost answer is different: only a person's CONFIRM applies what settled it.
 */
export function isCheckByPerson(
  item: ReconciliationItem,
  call: PaymentCallStanding,
  request: Pick<ProviderCallIntent, 'updatedAt' | 'changedOrder'>,
): boolean {
  if (item.status !== 'RESOLVED' || item.updatedAt < call.answerPossibleUntil) return false;
  if (call.settledAfterLoss) return true;
  // both: the clock knows when the closing's transaction began, the counter whether the clock was set back since
  // (G-COM-005-39)
  return (
    item.updatedAt > request.updatedAt &&
    item.closedOrder !== null &&
    item.closedOrder > request.changedOrder
  );
}

/**
 * The first earlier request of the same kind that is in the way. A hold is looked for on every
 * payment of the work order, because a new card means a new payment; a raise and a refund on their
 * own payment. `except` is the request about to be sent. A refund the provider's own record shows as
 * paid, and which nobody recorded yet, is in the way whatever its call answered (G-COM-005-13).
 */
export async function earlierRequestInTheWay(
  runtime: Pick<
    CommerceRuntime,
    'reconciliation' | 'providerEvents' | 'payments' | 'intents' | 'keptHolds'
  >,
  tx: Transaction,
  operation: GuardedOperation,
  of: Pick<Payment, 'workOrderId'> & { readonly id?: string },
  except?: string,
): Promise<EarlierRequestInTheWay | undefined> {
  const paymentIds =
    operation === 'authorize'
      ? (await runtime.payments.listPaymentsForWorkOrder(tx, of.workOrderId)).map((p) => p.id)
      : of.id === undefined
        ? []
        : [of.id];
  const kinds = SAME_KIND[operation];
  for (const paymentId of paymentIds) {
    const refunds = operation === 'refund' ? await runtime.payments.listRefunds(tx, paymentId) : [];
    const payment =
      refunds.length === 0 ? undefined : await runtime.payments.loadPayment(tx, paymentId);
    for (const intent of await runtime.intents.listIntentsForPayment(tx, paymentId)) {
      if (!kinds.includes(intent.providerOperation) || intent.operationId === except) continue;
      const reason = await requestInTheWay(runtime, tx, intent);
      if (reason !== undefined) return reason;
      if (await isOtherHoldOpen(runtime, tx, intent)) return 'EARLIER_REQUEST_UNDECIDED';
      const refund = refunds.find((r) => r.id === intent.refundId);
      // G-COM-005-37: recorded as paid, and the last word is that it failed, whatever became of the alert:
      // staff check it with the provider beside that refund
      if (
        payment !== undefined &&
        refund !== undefined &&
        (await isRecordedRefundSaidFailed(runtime, tx, payment, refund, intent))
      ) {
        return 'EARLIER_REFUND_NOT_CHECKED';
      }
      // G-COM-005-13: a refund that does not count any more (sent again, or withdrawn) and that a report
      // which joined no call says was paid: the money may be gone, so nothing more is refunded
      if (
        refund?.status === 'FAILED' &&
        (await wasRefundSaidPaid(runtime, tx, intent.operationId))
      ) {
        return 'EARLIER_REQUEST_UNDECIDED';
      }
      if (await isShownDoneOnly(runtime, tx, intent)) return 'EARLIER_REQUEST_UNDECIDED';
      // the provider's record showed it as still pending, and does not show it as not paid yet
      const items = await runtime.reconciliation.listItemsOfOperation(tx, intent.operationId);
      for (const item of items) {
        if (item.status === 'OPEN' && (await mayStillBePaid(runtime, tx, intent, item))) {
          return 'EARLIER_REQUEST_UNDECIDED';
        }
      }
      // a report that an ended refund was paid, not looked at yet by the sweep or by a person
      if (operation === 'refund' && (await readRefundNews(runtime, tx, intent)).unsettled) {
        return 'EARLIER_REQUEST_UNDECIDED';
      }
      // G-COM-005-15: a hold Fixora never recorded was reported as charged: a new card could be
      // charged a second time, whatever became of the item
      if (await isHoldReportedCharged(runtime, tx, intent)) return 'EARLIER_REQUEST_UNDECIDED';
    }
  }
  // G-COM-005-14, G-COM-005-24: an ended payment of this job, reported as charged after all
  if (
    operation === 'authorize' &&
    (await isEndedPaymentCharged(runtime, tx, { id: of.id ?? '', workOrderId: of.workOrderId }))
  ) {
    return 'EARLIER_REQUEST_UNDECIDED';
  }
  return undefined;
}

/**
 * Whether another hold than the one this request ended with is named for it, and the item that tells of it is still
 * open: that one may stand on the card, also when the request itself was declined (G-COM-005-51).
 */
async function isOtherHoldOpen(
  runtime: Pick<CommerceRuntime, 'reconciliation' | 'providerEvents' | 'payments' | 'intents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (!makesHold(intent)) return false;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, intent.operationId);
  if (!items.some((item) => item.status === 'OPEN')) return false;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  return payment !== undefined && isOtherHoldNamed(runtime, tx, payment, intent);
}

/** Refuses a new request of this kind while an earlier one is in the way. */
export async function requireNoEarlierRequest(
  ...args: Parameters<typeof earlierRequestInTheWay>
): Promise<void> {
  const reason = await earlierRequestInTheWay(...args);
  if (reason !== undefined) throw precondition(reason);
}

/**
 * The refunds of a payment that ended and took nothing (G-COM-002-23), so they no longer count against
 * what may still be refunded: the request is closed, which stops any later send (`intentStillOpen`); it
 * was never sent, or its only attempt was refused by the provider; no report says anything but declined
 * (G-COM-002-25: a report that says "declined" takes no money either); and the provider's own record
 * never showed it paid, for whatever amount. A declined refund still counts: it has rules of its own (OD-COM-003-03, `refundsNotCounted`). So does
 * one that is open, unclear, was tried more than once, or whose provider could not be reached. `andDeclined`:
 * those that were declined as well, for what people read; never for what may be refunded.
 */
export async function refundsThatTookNothing(
  runtime: Pick<CommerceRuntime, 'intents' | 'providerEvents'>,
  tx: Transaction,
  paymentId: string,
  { andDeclined = false } = {},
): Promise<ReadonlySet<string>> {
  const ids = new Set<string>();
  for (const intent of await runtime.intents.listIntentsForPayment(tx, paymentId)) {
    if (intent.refundId === null || intent.resolution !== 'RECONCILIATION') continue;
    const neverSent = (await readPaymentCallStanding(tx, intent.operationId)) === undefined;
    const ended = neverSent ? 'REJECTED' : await tookNothing(tx, intent);
    if (ended !== 'REJECTED' && !(andDeclined && ended === 'DECLINED')) continue;
    // it counts, also once a person recorded it
    if (await wasRefundSaidPaid(runtime, tx, intent.operationId)) continue;
    ids.add(intent.refundId);
  }
  return ids;
}
