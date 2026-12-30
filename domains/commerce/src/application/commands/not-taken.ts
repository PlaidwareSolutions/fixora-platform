import type { Transaction } from '@fixora/platform-database';
import {
  type NotTakenScope,
  closedCallDoubts,
  closedCallLastShown,
  isPaymentCallInRepeatWindow,
  latestClosedCallRead,
  listOwnAnswers,
  paymentCallRepeatableUntil,
  readPaymentCall,
  readPaymentCallStanding,
  readUncomparedAnswer,
} from '@fixora/platform-payments';

import type { NotTakenCheck, Payment, ProviderCallIntent } from '../../domain/aggregates/model.js';
import {
  isCaptureAttempt,
  isChargeReported,
  itemsAbout,
  neverTaken,
  tookNothing,
} from './capture-attempts.js';
import { isEverSaidCharged } from './ended-payments.js';
import { isHoldNewsSince, needsEveryHold, showsOwnHoldGone } from './every-hold.js';
import { holdInDoubt, isHoldReportedCharged, isHoldUnnamed } from './provider-record.js';
import { namedHolds } from './holds.js';
import { paidRefundOf } from './refund-paid.js';
import { readRefundRecord, recordedForOthers, wasRefundSaidPaid } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * The way out for a request that never arrived (FIX-COM-005 box 2; G-COM-002-16). The answer to a first hold,
 * a raise, a new hold, a charge or a refund was lost, and the provider knows nothing about it. "Not found" is no proof while
 * the request may still arrive, so nobody could end it: the homeowner could not enter another card, and the job
 * was never paid. The way out needs three things:
 *
 * - time: nothing of Fixora sends the request any more, and the provider forgets its id soon after
 *   (`paymentCallRepeatableUntil`). A read from before that moment proves nothing;
 * - the provider's own record, read by one staff member, that shows that nothing was taken
 *   (`readNothingTaken`);
 * - another staff member who confirms exactly that read (`confirmNotTaken`), while nothing says otherwise.
 *
 * The same way ends two refunds that did arrive and took nothing of their own:
 *
 * - one that was sent more than once and then declined (G-COM-005-17). The decline says nothing about the first
 *   try, so the provider's own record has to;
 * - one that the provider shows as paid under the name of another refund that Fixora recorded (G-COM-005-13
 *   point 6). Money went back once, and it is recorded.
 *
 * A charge that was sent more than once and then declined is in the same position (G-COM-005-12 d): the decline
 * answers the last try only, and an earlier one that nobody answered may have charged the card. It did reach the
 * provider, so what the two people establish is that the hold still stands and was not charged. A hold is
 * charged at most once, so that answers for every try.
 *
 * A raise that the provider answered with "pending" and never reported on did arrive (G-COM-002-16). The amount of
 * the hold proves nothing about it while it is pending; only a hold that is gone and was never charged ends it.
 *
 * The request is then closed as one that took nothing (`ProviderCallIntent.notTakenAt`). News that comes later
 * all the same opens an item and stands in the way again, as for any other request that took nothing.
 */

/**
 * `ASK`: this request can be read, and the read counts. `TOO_EARLY`: it may still arrive. `NO`: every other
 * request; its outcome is known, or it has a way of its own.
 */
export type NotTakenStanding = 'ASK' | 'TOO_EARLY' | 'NO';

type StandingRecords = Pick<
  CommerceRuntime,
  'payments' | 'providerEvents' | 'reconciliation' | 'intents' | 'keptHolds'
>;

/**
 * Whether the number of this request for a first hold had already carried another request for a hold, and nothing
 * names the hold of that one (G-COM-005-29). This request was never sent. What must be shown is that no hold
 * under its number is on the homeowner's card. One that something names is read itself (`holdReadForGone`).
 */
export async function isNumberUsedForUnknownHold(
  runtime: StandingRecords,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if ((await holdInDoubt(runtime, tx, intent)) !== 'NUMBER_USED') return false;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined || (await isHoldUnnamed(runtime, tx, payment, intent))) return false;
  return (await namedHolds(runtime, tx, payment, intent)).length === 0;
}

async function waitsForOutcome(
  runtime: StandingRecords,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  switch (intent.providerOperation) {
    case 'authorize':
      // once it is closed its payment ended, and a person's look at the provider lets another card through
      if (intent.resolution !== null) return isNumberUsedForUnknownHold(runtime, tx, intent);
      return (
        (await runtime.payments.loadPayment(tx, intent.paymentId))?.state ===
        'AUTHORIZATION_PENDING'
      );
    case 'capture':
      return (
        isCaptureAttempt(intent) &&
        (await runtime.payments.loadPayment(tx, intent.paymentId))?.state === 'CAPTURE_PENDING'
      );
    case 'refund': {
      const refunds = await runtime.payments.listRefunds(tx, intent.paymentId);
      return refunds.find((r) => r.id === intent.refundId)?.status === 'REQUESTED';
    }
    case 'adjustAuthorization':
    case 'replaceAuthorization':
      return true;
    default:
      // freeing a hold twice moves nothing, so it is simply sent again (G-COM-004-1)
      return false;
  }
}

/**
 * The refunds Fixora recorded for others, when the newest read shows this request's refund as paid under one of
 * their names; else none.
 */
async function paidForOthers(
  runtime: Pick<CommerceRuntime, 'payments'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<readonly string[]> {
  if (intent.providerOperation !== 'refund' || intent.resolution === null) return [];
  const others = recordedForOthers(
    await runtime.payments.listRefunds(tx, intent.paymentId),
    intent.refundId,
  );
  if (others.length === 0) return others;
  const shown =
    paidRefundOf(await latestClosedCallRead(tx, intent.operationId))?.providerReference ?? null;
  return shown !== null && others.includes(shown) ? others : [];
}

/**
 * The provider's refunds that this request's own answers called paid or pending, and that the provider then said
 * had failed: in a report, or in its record when a person asked. A repeat under the same id gives the first answer
 * back unchanged, so such an answer may be older than the failure (seen in the sandbox on 2026-12-29). It proves
 * nothing by itself; the read and the second person do.
 */
async function failedAfterAnswer(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<readonly string[]> {
  if (intent.providerOperation !== 'refund' || intent.resolution !== 'RECONCILIATION') return [];
  const answers = await listOwnAnswers(tx, intent.operationId);
  const named = new Set(
    answers.flatMap((own) =>
      (own.state === 'SUCCEEDED' || own.state === 'PENDING') && own.providerReference !== null
        ? [own.providerReference]
        : [],
    ),
  );
  if (named.size === 0) return [];
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('failedAfterAnswer: the intent names no payment');
  const read = await latestClosedCallRead(tx, intent.operationId);
  const shownFailed = read?.finding === 'DECLINED' ? read.fact?.providerReference : undefined;
  const failed: string[] = [];
  for (const providerReference of named) {
    const input = { provider: payment.provider, providerReference };
    if (
      providerReference === shownFailed ||
      (await runtime.providerEvents.latestRefundDecline(tx, input)) !== null
    ) {
      failed.push(providerReference);
    }
  }
  return failed;
}

/**
 * A charge whose own last answer was "declined", after a try that nobody answered (G-COM-005-12 d). One that a
 * report or a read declined is not: that says nothing about the request itself.
 */
async function isDeclinedAfterDoubt(tx: Transaction, intent: ProviderCallIntent): Promise<boolean> {
  if (intent.providerOperation !== 'capture' || intent.resolution !== 'RECONCILIATION')
    return false;
  const call = await readPaymentCallStanding(tx, intent.operationId);
  return call?.ownAnswer === 'DECLINED' && (await tookNothing(tx, intent)) === null;
}

/** A raise that the provider answered with "pending": only its hold being gone ends it here. */
export async function isRaisePending(
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  return (
    intent.providerOperation === 'adjustAuthorization' &&
    intent.resolution === null &&
    (await readPaymentCall(tx, intent.operationId))?.status === 'PENDING'
  );
}

export async function notTakenStanding(
  runtime: StandingRecords,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<NotTakenStanding> {
  if (intent.resolution === 'APPLIED' || intent.notTakenAt !== null) return 'NO';
  const everyHold = await needsEveryHold(runtime, tx, intent);
  if (!everyHold && !(await waitsForOutcome(runtime, tx, intent))) return 'NO';
  const { operationId } = intent;
  const call = await readPaymentCallStanding(tx, operationId);
  // never sent: it took nothing, and other rules end it
  if (call === undefined) return 'NO';
  const mayArrive = async (): Promise<boolean> =>
    call.answerExpected || isPaymentCallInRepeatWindow(tx, operationId);
  if (everyHold) return (await mayArrive()) ? 'TOO_EARLY' : 'ASK';
  const others = [
    ...(await paidForOthers(runtime, tx, intent)),
    ...(await failedAfterAnswer(runtime, tx, intent)),
  ];
  const isRefund = intent.providerOperation === 'refund';
  const recorded = await readPaymentCall(tx, operationId);
  // its number carried a request of another kind: what proves that one untaken says nothing about this one
  if (recorded?.operation !== intent.providerOperation) return 'NO';
  // a closed first hold is here only because its number had carried another one: whatever that one was answered
  // is no answer to this request
  const otherHold = intent.providerOperation === 'authorize' && intent.resolution !== null;
  const declined = otherHold || (await isDeclinedAfterDoubt(tx, intent));
  const pending = await isRaisePending(tx, intent);
  if (others.length > 0) {
    // the money it is said to have moved is recorded for another refund, or did not move after all, whatever its
    // own call answered
  } else if (otherHold) {
    if (recorded.status === 'SUCCEEDED' || recorded.status === 'PENDING') return 'NO';
  } else if (recorded.status === 'NOT_APPLIED' || (isRefund && recorded.status === 'DECLINED')) {
    // open, it is sent again, or closed by the question itself; closed, it may be proven already
    if (intent.resolution === null) return 'NO';
    if ((await tookNothing(tx, intent)) !== null) return 'NO';
    if (
      (intent.providerOperation === 'adjustAuthorization' ||
        intent.providerOperation === 'replaceAuthorization') &&
      (await neverTaken(tx, operationId))
    ) {
      return 'NO';
    }
  } else if (recorded.status !== 'UNKNOWN' && !declined && !pending) return 'NO';
  // the provider answered one of its attempts: it did arrive. A decline leaves the other attempts open, of a
  // refund, and of a charge only by the last own answer (`isDeclinedAfterDoubt`)
  const saysNothingMoved = (own: Awaited<ReturnType<typeof listOwnAnswers>>[number]): boolean =>
    own.state === 'NOT_APPLIED' ||
    ((isRefund || declined) && own.state === 'DECLINED') ||
    (pending && own.state === 'PENDING') ||
    (own.providerReference !== null && others.includes(own.providerReference));
  if (!(await listOwnAnswers(tx, operationId)).every(saysNothingMoved)) return 'NO';
  return (await mayArrive()) ? 'TOO_EARLY' : 'ASK';
}

/** What the provider's record is read by, besides what every status read of the request is bound to. */
export async function notTakenScopeOf(
  runtime: Pick<CommerceRuntime, 'payments'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<Pick<NotTakenScope, 'holdReference' | 'heldAmount' | 'recordedElsewhere'>> {
  if (intent.providerOperation === 'refund') {
    const refunds = await runtime.payments.listRefunds(tx, intent.paymentId);
    return { recordedElsewhere: recordedForOthers(refunds, intent.refundId) };
  }
  // a new hold is looked for among the customer's holds, as a first one; the one it replaces proves nothing
  if (
    intent.paymentAuthorizationId === null ||
    intent.providerOperation === 'replaceAuthorization'
  ) {
    return {};
  }
  const hold = (await runtime.payments.listAuthorizations(tx, intent.paymentId)).find(
    (a) => a.id === intent.paymentAuthorizationId,
  );
  const holdReference = hold?.providerReference ?? null;
  if (hold === undefined || holdReference === null) {
    throw new Error('notTakenScopeOf: the hold the intent names has no provider reference');
  }
  return {
    holdReference,
    ...(intent.providerOperation === 'adjustAuthorization' ? { heldAmount: hold.amount } : {}),
  };
}

/** Whether the read was made when the request could not arrive any more. */
export async function isReadLateEnough(
  tx: Transaction,
  operationId: string,
  read: Pick<NotTakenCheck, 'startedAt'>,
): Promise<boolean> {
  const until = await paymentCallRepeatableUntil(tx, operationId);
  const call = await readPaymentCallStanding(tx, operationId);
  return (
    until !== undefined &&
    call !== undefined &&
    read.startedAt >= until &&
    read.startedAt > call.answerPossibleUntil
  );
}

async function wasAboutRefundList(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  { paymentId, operationId }: ProviderCallIntent,
): Promise<boolean> {
  const checks = await runtime.providerEvents.listRefundChecks(tx, paymentId);
  return checks.some((c) => c.operationId === operationId && c.refundsShown === 'DIFFERENT');
}

/**
 * Whether anything said that a refund gave money back that is not recorded for another refund. That it was
 * declined says the opposite, so such a report or read does not count.
 */
async function isRefundSaidToHavePaid(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  read: Pick<NotTakenCheck, 'startedOrder'>,
): Promise<boolean> {
  const { operationId } = intent;
  const others = recordedForOthers(
    await runtime.payments.listRefunds(tx, payment.id),
    intent.refundId,
  );
  if (await wasRefundSaidPaid(runtime, tx, operationId, others)) return true;
  // an answer nobody could read says nothing, and the read to confirm is a clear one
  if ((await readRefundRecord(runtime, tx, operationId, others)).shownPending) return true;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
  // a conflict may have been another refund in the provider's list, or the name that another refund has: with
  // this newer list that agrees with the records it says nothing about this request
  if (
    items.some((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT') &&
    !(await wasAboutRefundList(runtime, tx, intent)) &&
    (await paidForOthers(runtime, tx, intent)).length === 0 &&
    // or an answer that was older than the failure
    (await failedAfterAnswer(runtime, tx, intent)).length === 0
  ) {
    return true;
  }
  // a report of a refund that no request is known for may be about this one
  const reported = await runtime.providerEvents.latestUnplacedRefundReport(tx, payment.provider);
  return reported !== null && reported >= read.startedOrder;
}

/**
 * Whether anything ever said that the request, or the money it is about, moved all the same: a report, an
 * answer, or another read. Whoever closed the item about it does not change that. The caller holds the
 * request's lock and the payment's, so no report joins the request meanwhile.
 */
export async function isSaidToHaveArrived(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  read: Pick<NotTakenCheck, 'startedOrder' | 'nothingTaken' | 'holdGone' | 'shownHolds'>,
): Promise<boolean> {
  const { operationId } = intent;
  // that a hold was told of is what the question was about: only what came since the read counts
  if (intent.providerOperation === 'authorize' && read.holdGone) {
    return isHoldNewsSince(runtime, tx, payment, intent, read);
  }
  if ((await readUncomparedAnswer(tx, operationId))?.conflict === true) return true;
  if (intent.providerOperation === 'refund') {
    return isRefundSaidToHavePaid(runtime, tx, payment, intent, read);
  }
  if (await runtime.providerEvents.hasReportOfCall(tx, operationId)) return true;
  // without the key of its request a new hold is reported as any other: one reported since the read, and that the
  // read did not show as gone, may be of this request
  if (
    intent.providerOperation === 'replaceAuthorization' &&
    (await runtime.providerEvents.hasUnplacedHoldReport(tx, {
      provider: payment.provider,
      since: read.startedOrder,
      except: read.shownHolds,
    }))
  ) {
    return true;
  }
  // a hold that is gone keeps nothing, whether the raise was made or not
  const raiseOver = intent.providerOperation === 'adjustAuthorization' && read.holdGone;
  if (!raiseOver && (await closedCallLastShown(tx, operationId)) !== null) return true;
  // an answer nobody could read says nothing, and this read is a clear one
  if (
    (await closedCallDoubts(tx, operationId)).some((d) => d !== 'UNREADABLE' && d !== 'UNKNOWN')
  ) {
    return true;
  }
  const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
  if (items.some((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT')) return true;
  if (intent.providerOperation === 'authorize') return isHoldReportedCharged(runtime, tx, intent);
  // the hold of a raise is gone, and something says that it was charged before
  if (showsOwnHoldGone(intent, read) && (await isEverSaidCharged(runtime, tx, payment)))
    return true;
  if (intent.providerOperation !== 'capture') return false;
  const attempts = (await runtime.intents.listIntentsForPayment(tx, payment.id)).filter(
    isCaptureAttempt,
  );
  const all = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  return isChargeReported(
    runtime,
    tx,
    payment,
    attempts,
    await itemsAbout(runtime, tx, attempts, all),
    false,
    // what is said about another hold of the payment does not say that this charge arrived
    intent,
  );
}
