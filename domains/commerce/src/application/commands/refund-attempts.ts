import { equals, isZero } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { latestClosedCallRead, readPaymentCall } from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent, Refund } from '../../domain/aggregates/model.js';
import {
  type RefundStanding,
  outsideTotal,
  outsideWaiting,
  refundsExceedCapture,
  replacedRefunds,
} from '../../domain/state-machines/payment-operations.js';
import { precondition } from '../../domain/state-machines/common.js';
import { listMoneyItems } from './customer-items.js';
import { tookNothing } from './capture-attempts.js';
import { refundsThatTookNothing } from './earlier-requests.js';
import { CHARGED_JOB_ITEM } from './ended-job-charge.js';
import { amountsStillOwed, isRefundCovered, refundsNotPaidOf } from './refund-cover.js';
import {
  dealtWithRefusedDispute,
  isDisputeUndecided,
  leftAsideForDisputes,
  returnedOf,
} from './given-back.js';
import { hasJudged } from './judged.js';
import { paidOnceMore } from './refund-failed.js';
import { readRefundRecord, wasRefundSaidPaid } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';
import { isUndecidedPayItem } from './undecided-pay-item.js';

/**
 * What Fixora knows about a refund the provider declined (FIX-COM-005, a declined refund may be sent
 * again; plan F-2 to F-6). `RetryDeclinedRefund` reads it under the payment's lock, and the advance
 * reads it again in the transaction that claims the new call. Plain reads only, except
 * `countFailedRefundAgain` and `failCountedRefundAgain`.
 */

/** The one request of a refund. */
export async function intentOfRefund(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  refundId: string,
): Promise<ProviderCallIntent> {
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  const intent = intents.find((i) => i.refundId === refundId);
  // one that Fixora never asked for and two people recorded has none (FIX-COM-005 box 4): it is paid already
  if (intent === undefined) throw precondition('REFUND_NOT_REQUESTED');
  return intent;
}

/** Whether this person closed an item in which two answers about one of these requests disagreed. */
export async function closedConflictAbout(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  intents: readonly Pick<ProviderCallIntent, 'operationId' | 'reconciliationItemId'>[],
  userId: string,
): Promise<boolean> {
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId);
  for (const item of items) {
    if (item.kind !== 'PROVIDER_ANSWER_CONFLICT' || !hasJudged(item, userId)) continue;
    const about = await runtime.reconciliation.operationOfItem(tx, item.id);
    if (intents.some((i) => i.reconciliationItemId === item.id || i.operationId === about)) {
      return true;
    }
  }
  return false;
}

/** The standing of the refund `refundId` and of every failed refund it replaced. */
export async function readRefundStanding(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: {
    readonly paymentId: string;
    readonly refunds: readonly Refund[];
    readonly refundId: string;
    /** The person who asks; none when the claim checks again. */
    readonly userId?: string;
  },
): Promise<RefundStanding> {
  const { paymentId, refunds, refundId, userId } = input;
  const replaced = replacedRefunds(refunds, refundId);
  const intents: ProviderCallIntent[] = [];
  for (const id of [refundId, ...replaced.map((r) => r.id)]) {
    intents.push(await intentOfRefund(runtime, tx, paymentId, id));
  }
  let declineProven = true;
  /** The items that only say what is proven: the refund paid nothing. */
  const settled = new Set<string>();
  // a replaced refund that is not failed any more was reopened because something said it was paid
  let paidReported = replaced.some((r) => r.status !== 'FAILED');
  for (const intent of intents) {
    const proven = await tookNothing(tx, intent);
    if (proven === null) declineProven = false;
    if (proven === 'REJECTED') {
      for (const item of await runtime.reconciliation.listItemsOfOperation(
        tx,
        intent.operationId,
      )) {
        settled.add(item.id);
      }
    }
    if (await wasRefundSaidPaid(runtime, tx, intent.operationId)) paidReported = true;
  }
  const items = await listMoneyItems(runtime, tx, paymentId);
  return Object.freeze({
    declineProven,
    paidReported,
    otherItemOpen: items.some(
      (i) =>
        i.status === 'OPEN' &&
        i.kind !== 'PROVIDER_DECLINED' &&
        // that the company's pay waits for a rule says nothing about this refund
        !isUndecidedPayItem(i) &&
        // G-COM-002-27: it says nothing about this refund, and giving the money back is what ends it
        i.kind !== CHARGED_JOB_ITEM &&
        !(i.kind === 'PROVIDER_NOT_APPLIED' && settled.has(i.id)),
    ),
    conflictClosedByActor:
      userId !== undefined && (await closedConflictAbout(runtime, tx, paymentId, intents, userId)),
  });
}

/**
 * The refunds that do not count against what can still be refunded: those that took nothing
 * (`refundsThatTookNothing`), and each declined one of which paid refunds gave back all, or a part and `asking`,
 * the one that is asked for now, gives the rest (RS-16), or whose items a person closed as not owed
 * (G-COM-002-29). Any other one of which nothing was given back counts: it is sent
 * again instead. A declined one needs the proof that sending it again needs: declined at its only try,
 * nothing said that it was paid, and `userId` closed no item in which two answers about it disagreed. Its record
 * does not change: a refund that was sent is never withdrawn. The payment's lock or version guards what is read.
 */
export async function refundsNotCounted(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  refunds: readonly Refund[],
  { asking, userId }: { readonly asking?: bigint; readonly userId?: string } = {},
): Promise<{
  readonly tookNothing: ReadonlySet<string>;
  readonly givenBack: ReadonlySet<string>;
}> {
  const tookNothing = await refundsThatTookNothing(runtime, tx, paymentId);
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  const notPaid = await refundsNotPaidOf(runtime, tx, intents);
  const afterPaid = amountsStillOwed({ refunds, notPaid }, { paidOnly: true });
  const givenBack = new Set<string>();
  for (const refund of refunds) {
    const left = afterPaid.get(refund.id);
    if (tookNothing.has(refund.id) || left === undefined) continue;
    const isCovered =
      !equals(left, refund.amount) &&
      isRefundCovered(refund, { refunds, notPaid }, asking === undefined ? {} : { asking });
    if (!isCovered && notPaid.get(refund.id) !== 'CLOSED') continue;
    const standing = await readRefundStanding(runtime, tx, {
      paymentId,
      refunds,
      refundId: refund.id,
      ...(userId === undefined ? {} : { userId }),
    });
    if (!standing.declineProven || standing.paidReported || standing.conflictClosedByActor) {
      continue;
    }
    givenBack.add(refund.id);
  }
  return { tookNothing, givenBack };
}

/**
 * The claim's check of a refund that replaces failed ones, under the payment's lock (after the
 * intent's, as everywhere): each of them is still failed and proven declined, and nothing reported one
 * paid. A report that joins its call locks the payment before it is recorded, so it is seen here or
 * comes after the claim. `false` means that nothing may be sent.
 */
export async function replacedRefundsStillFailed(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<boolean> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (typeof intent?.refundId !== 'string') return true;
  const { paymentId, refundId } = intent;
  const own = (await runtime.payments.listRefunds(tx, paymentId)).find((r) => r.id === refundId);
  const replaces = own?.replacesRefundId ?? null;
  if (replaces === null) return true;
  await runtime.payments.lockPayment(tx, paymentId);
  const refunds = await runtime.payments.listRefunds(tx, paymentId);
  if (refunds.find((r) => r.id === replaces)?.status !== 'FAILED') return false;
  const standing = await readRefundStanding(runtime, tx, {
    paymentId,
    refunds,
    refundId: replaces,
  });
  return standing.declineProven && !standing.paidReported;
}

/**
 * The claim's check of every refund, under the payment's lock (G-COM-002-23): this one and every other
 * that was paid, or may be, still fit in the captured amount. When staff asked, an earlier refund may
 * have been left out because it took nothing (`refundsNotCounted`). A report about it counts it again, and a report locks
 * the payment before it is recorded: it is seen here or comes after the claim. A refund marked failed
 * counts when anything says that it was paid. `false` means that nothing may be sent.
 */
export async function refundsFitTheCharge(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<boolean> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (typeof intent?.refundId !== 'string') return true;
  const { paymentId } = intent;
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (payment === undefined) throw new Error('refundsFitTheCharge: the intent names no payment');
  const refunds = await runtime.payments.listRefunds(tx, paymentId);
  const { tookNothing, givenBack } = await refundsNotCounted(runtime, tx, paymentId, refunds);
  // what a lost dispute gave back leaves no second time (G-COM-005-16)
  const { returned } = await returnedOf(runtime, tx, payment);
  const counted: Pick<Refund, 'amount' | 'confirmedAmount'>[] =
    returned === undefined ? [] : [{ amount: returned, confirmedAmount: null }];
  // nor does what people gave back outside the provider (G-COM-005-40), whatever became of its refund
  const outside = outsideTotal(payment.currency, refunds);
  if (!isZero(outside)) counted.push({ amount: outside, confirmedAmount: null });
  const oncePaid = await paidOnceMore(runtime, tx, payment, refunds);
  for (const refund of refunds) {
    if (tookNothing.has(refund.id) || givenBack.has(refund.id)) continue;
    if (refund.isTakenOut) {
      // it has no request: only what the provider said of it since its record was taken back counts it again
      if (!oncePaid.has(refund.id)) continue;
    } else if (refund.status === 'FAILED') {
      const failed = await intentOfRefund(runtime, tx, paymentId, refund.id);
      if (!(await wasRefundSaidPaid(runtime, tx, failed.operationId))) continue;
    }
    counted.push(refund);
  }
  return !refundsExceedCapture(
    payment,
    await runtime.payments.listCaptures(tx, paymentId),
    counted,
  );
}

/**
 * G-COM-005-40: a colleague wrote down that money of a refund of this payment was given back another way, and
 * nobody confirmed or withdrew that yet. Until then no refund of the payment is asked for, sent again or sent,
 * whatever its amount and whatever became of that refund. Under the payment's lock: a record is written under it.
 */
export const hasOutsideRecordWaiting = async (
  runtime: Pick<CommerceRuntime, 'payments'>,
  tx: Transaction,
  paymentId: string,
): Promise<boolean> =>
  (await runtime.payments.listRefunds(tx, paymentId)).some((r) => outsideWaiting(r) !== undefined);

export async function requireNoOutsideRecord(
  runtime: Pick<CommerceRuntime, 'payments'>,
  tx: Transaction,
  payment: Pick<Payment, 'id'>,
): Promise<void> {
  if (await hasOutsideRecordWaiting(runtime, tx, payment.id)) {
    throw precondition('OUTSIDE_RECORD_WAITING');
  }
}

/** The claim's check of the same, just before a refund is sent. `false` means that nothing may be sent. */
export async function noOutsideRecordOfRefund(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<boolean> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (typeof intent?.refundId !== 'string') return true;
  await runtime.payments.lockPayment(tx, intent.paymentId);
  return !(await hasOutsideRecordWaiting(runtime, tx, intent.paymentId));
}

/**
 * Whether the provider reported a dispute that this payment does not show as `DISPUTED`, and that
 * nobody has dealt with (G-COM-002-26): one still to be joined, or one the rules refused, such as any
 * dispute of a partly refunded payment. It may be real, and the bank may take the money back itself.
 * Closing the item of one that was refused is not enough (G-COM-005-16, G-COM-005-34): only a check at the
 * provider says what the bank gave back. While its list lacks a dispute that Fixora knows, only the part of the
 * charge that is in no dispute can be refunded (`leftAsideForDisputes`).
 */
export async function isDisputeOnlyReported(
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'payments' | 'keptHolds' | 'intents'>,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  return (
    payment.state !== 'DISPUTED' &&
    ((await runtime.providerEvents.hasReportedDispute(tx, payment.id)) ||
      ((await isDisputeUndecided(runtime, tx, payment)) &&
        (await leftAsideForDisputes(runtime, tx, payment)) === null))
  );
}

/**
 * The claim's check of every refund, under the payment's lock (G-COM-002-26): the payment is not
 * disputed, and no dispute of it was reported. A report about a recorded charge locks the payment
 * before it is recorded: it is seen here or comes after the claim. The answer says why nothing may be
 * sent, or is `undefined`. The one refund of a disputed payment is that of a recorded charge whose disputes have ended (`returnedOf`).
 *
 * Whoever asked for the refund may since have closed an item about the dispute, or asked the provider for the
 * check. One person would then decide everything, so nothing is sent, unless another person sent it again:
 * `sentAgainBy`, whom `ReconcilePayment` let send it.
 */
export async function disputeStopsRefund(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  sentAgainBy?: string,
): Promise<'DISPUTE' | 'SAME_PERSON' | undefined> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (typeof intent?.refundId !== 'string') return undefined;
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('disputeStopsRefund: the intent names no payment');
  const isClear =
    payment.state === 'DISPUTED'
      ? (await returnedOf(runtime, tx, payment)).returned !== undefined
      : !(await isDisputeOnlyReported(runtime, tx, payment));
  if (!isClear) return 'DISPUTE';
  const sender = sentAgainBy ?? intent.askedByUserId;
  return sender !== null && (await dealtWithRefusedDispute(runtime, tx, payment, sender))
    ? 'SAME_PERSON'
    : undefined;
}

/**
 * Whether a refund stopped by a dispute stays open instead of being closed (G-COM-002-26): it was tried
 * before, and the payment does not read `DISPUTED`, so the report may be a mistake. Once closed, a tried
 * refund could neither be sent again nor withdrawn. Open, it keeps its item, and a staff `SEND_AGAIN` sends
 * the same request again after a check at the provider settled the dispute and its item is closed. The same for a recorded charge that reads
 * `DISPUTED`: what is owed may leave once the dispute has ended. The caller holds the intent's lock.
 */
export async function triedRefundWaits(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: Pick<ProviderCallIntent, 'operationId' | 'paymentId'>,
): Promise<boolean> {
  if ((await readPaymentCall(tx, intent.operationId)) === undefined) return false;
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('triedRefundWaits: the intent names no payment');
  return (
    payment.state !== 'DISPUTED' ||
    (await runtime.keptHolds.recordedChargeJob(tx, payment.id)) !== null
  );
}

/**
 * Something says that a refund marked failed was paid: it counts again against what can still be
 * refunded; answers whether it did. Every other refund is left as it is. The caller opens the item for a person and holds the
 * intent's lock; the payment is locked here.
 */
export async function countFailedRefundAgain(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (intent.refundId === null) return false;
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('countFailedRefundAgain: the intent names no payment');
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  if (refunds.find((r) => r.id === intent.refundId)?.status !== 'FAILED') return false;
  await runtime.payments.reopenRefund(tx, payment.id, payment.version, {
    refundId: intent.refundId,
  });
  return true;
}

/**
 * The way back: a refund that another one replaced counted again because the provider's record showed it
 * as paid, and the newest read of that record shows it as not paid. It is failed again, as its own
 * answer said, so what is still owed can be given back; the answer says whether it was. Nothing else may have said that it was paid. The
 * caller holds the intent's lock; the payment is locked here.
 */
export async function failCountedRefundAgain(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  readId: string,
): Promise<boolean> {
  if (intent.providerOperation !== 'refund') return false;
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('failCountedRefundAgain: the intent names no payment');
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const own = refunds.find((r) => r.id === intent.refundId);
  // only a refund that was failed once has another one in its place
  if (own?.status !== 'REQUESTED' || !refunds.some((r) => r.replacesRefundId === own.id))
    return false;
  if ((await tookNothing(tx, intent)) !== 'DECLINED') return false;
  const latest = await latestClosedCallRead(tx, intent.operationId);
  if (latest?.id !== readId) return false;
  if (await wasRefundSaidPaid(runtime, tx, intent.operationId)) return false;
  // another refund object that was not paid says nothing about the one that was shown as paid, nor does
  // it clear what an earlier read showed about another one
  const record = await readRefundRecord(runtime, tx, intent.operationId);
  if (!record.shownUnpaid || record.unclear) return false;
  await runtime.payments.failRefund(tx, payment.id, payment.version, {
    refundId: own.id,
    failedAt: runtime.clock(),
  });
  return true;
}
