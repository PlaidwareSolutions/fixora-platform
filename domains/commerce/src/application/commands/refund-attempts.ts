import type { Transaction } from '@fixora/platform-database';
import {
  listOwnAnswers,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type { ProviderCallIntent, Refund } from '../../domain/aggregates/model.js';
import {
  type RefundStanding,
  refundsExceedCapture,
  replacedRefunds,
} from '../../domain/state-machines/payment-operations.js';
import { isShownPaidOnly } from './closed-refund.js';
import { refundsThatTookNothing } from './earlier-requests.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * What Fixora knows about a refund the provider declined (FIX-COM-005, a declined refund may be sent
 * again; plan F-2 to F-6). `RetryDeclinedRefund` reads it under the payment's lock, and the advance
 * reads it again in the transaction that claims the new call. Plain reads only, except
 * `countFailedRefundAgain`.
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
  if (intent === undefined) throw new Error('a refund without its request');
  return intent;
}

/**
 * The provider spoke about this very request, and it was sent once. After an attempt that failed as
 * unavailable, the answer to the next one says nothing about the first (the lesson of the release
 * retry, ADR-0019), so a second attempt is never proof. Neither is a report or a status read.
 */
async function isProvenDecline(tx: Transaction, intent: ProviderCallIntent): Promise<boolean> {
  const call = await readPaymentCallStanding(tx, intent.operationId);
  return (
    intent.resolution === 'RECONCILIATION' && call?.ownAnswer === 'DECLINED' && call.attempts === 1
  );
}

/** Every provider object a call named: in each of its own answers, and in its record. */
async function referencesOfCall(tx: Transaction, operationId: string): Promise<string[]> {
  const answers = await listOwnAnswers(tx, operationId);
  const call = await readPaymentCall(tx, operationId);
  let recorded: string | null = null;
  if (call?.status === 'DECLINED') recorded = call.fact.providerReference;
  if (call?.status === 'SUCCEEDED' || call?.status === 'PENDING') recorded = call.providerReference;
  return [...answers.map((answer) => answer.providerReference), recorded].filter(
    (reference) => reference !== null,
  );
}

/**
 * Whether the provider ever reported this refund as anything but declined. A report may have come
 * before the call answered and name only the provider's reference, so the ones the call named are
 * looked for as well (review of #795). Every question about a paid refund goes through here.
 */
export async function wasRefundReported(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  operationId: string,
): Promise<boolean> {
  const references = await referencesOfCall(tx, operationId);
  return runtime.providerEvents.hasReportedRefund(tx, { operationId, references });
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
    if (item.kind !== 'PROVIDER_ANSWER_CONFLICT' || item.resolvedByUserId !== userId) continue;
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
  // a replaced refund that is not failed any more was reopened because something said it was paid
  let paidReported = replaced.some((r) => r.status !== 'FAILED');
  for (const intent of intents) {
    if (!(await isProvenDecline(tx, intent))) declineProven = false;
    if (await wasRefundReported(runtime, tx, intent.operationId)) paidReported = true;
    // G-COM-005-13: the provider's own record shows it paid, and nobody recorded that yet
    if (await isShownPaidOnly(runtime, tx, intent)) paidReported = true;
  }
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId);
  return Object.freeze({
    declineProven,
    paidReported,
    otherItemOpen: items.some((i) => i.status === 'OPEN' && i.kind !== 'PROVIDER_DECLINED'),
    conflictClosedByActor:
      userId !== undefined && (await closedConflictAbout(runtime, tx, paymentId, intents, userId)),
  });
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
 * have been left out because it took nothing. A report about it counts it again, and a report locks
 * the payment before it is recorded: it is seen here or comes after the claim. A refund marked failed
 * counts when anything reported it as not declined. `false` means that nothing may be sent.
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
  const tookNothing = await refundsThatTookNothing(runtime, tx, paymentId);
  const counted: Refund[] = [];
  for (const refund of await runtime.payments.listRefunds(tx, paymentId)) {
    if (tookNothing.has(refund.id)) continue;
    if (refund.status === 'FAILED') {
      const failed = await intentOfRefund(runtime, tx, paymentId, refund.id);
      if (!(await wasRefundReported(runtime, tx, failed.operationId))) continue;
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
 * Something says that a refund marked failed was paid: it counts again against what can still be
 * refunded. Every other refund is left as it is. The caller opens the item for a person and holds the
 * intent's lock; the payment is locked here.
 */
export async function countFailedRefundAgain(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<void> {
  if (intent.refundId === null) return;
  const payment = await runtime.payments.lockPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('countFailedRefundAgain: the intent names no payment');
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  if (refunds.find((r) => r.id === intent.refundId)?.status !== 'FAILED') return;
  await runtime.payments.reopenRefund(tx, payment.id, payment.version, {
    refundId: intent.refundId,
  });
}
