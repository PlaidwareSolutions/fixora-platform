import type { Transaction } from '@fixora/platform-database';

import type { ProviderCallIntent } from '../../domain/aggregates/model.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { closeItem, openUnlinkedItem } from './advance.js';
import { tookNothing } from './capture-attempts.js';
import {
  type RefundsNow,
  coveredByHand,
  isRefundCovered,
  refundsNotPaidOf,
  saysOwed,
} from './refund-cover.js';
import type { CommerceRuntime } from './runtime.js';

async function refundsNow(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  options: { readonly despiteConflict?: boolean } = {},
): Promise<RefundsNow> {
  const refunds = await runtime.payments.listRefunds(tx, paymentId);
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  return { refunds, ...(await refundsNotPaidOf(runtime, tx, intents, options)) };
}

/** The refunds that need nothing more, by their request: another one gave them back or took their place. */
async function coveredRequests(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  options: { readonly despiteConflict?: boolean } = {},
): Promise<ReadonlySet<string>> {
  const now = await refundsNow(runtime, tx, paymentId, options);
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  return new Set(
    intents
      .filter((i) => i.refundId !== null && isRefundCovered({ id: i.refundId }, now))
      .map((i) => i.operationId),
  );
}

/** The items that say only that a refund was not paid. */
const SAYS_OWED: ReadonlySet<string> = new Set(['PROVIDER_DECLINED', 'PROVIDER_NOT_APPLIED']);

/** Says that this refund is owed again. */
const openOwedItem = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  actor: CommerceEventActor,
): Promise<string> =>
  openUnlinkedItem(
    runtime,
    tx,
    intent,
    (await tookNothing(tx, intent)) === 'DECLINED' ? 'PROVIDER_DECLINED' : 'PROVIDER_NOT_APPLIED',
    { actor },
  );

/**
 * Runs `close`, which closes the item of a refund as not owed, or withdraws one that was never sent (RS-17). An earlier refund whose place that one
 * had taken is owed again then. When its own item was closed meanwhile, a new one says so: nothing else would.
 * The caller holds the intent's lock; the payment is locked here, so no other refund is asked for in between.
 */
export async function closeRefundItem<T>(
  runtime: CommerceRuntime,
  tx: Transaction,
  { paymentId }: Pick<ProviderCallIntent, 'paymentId'>,
  actor: CommerceEventActor,
  close: () => Promise<T>,
): Promise<{ readonly closed: T; readonly openedItemIds: readonly string[] }> {
  await runtime.payments.lockPayment(tx, paymentId);
  const before = await coveredRequests(runtime, tx, paymentId);
  const closed = await close();
  const after = await coveredRequests(runtime, tx, paymentId);
  // one that was withdrawn is given up: nothing is owed for it
  const requested = new Set(
    (await runtime.payments.listRefunds(tx, paymentId))
      .filter((r) => r.status === 'REQUESTED')
      .map((r) => r.id),
  );
  const openedItemIds: string[] = [];
  for (const intent of await runtime.intents.listIntentsForPayment(tx, paymentId)) {
    const { operationId, refundId } = intent;
    if (!before.has(operationId) || after.has(operationId)) continue;
    if (refundId === null || !requested.has(refundId)) continue;
    const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
    if (items.some((item) => item.status === 'OPEN')) continue;
    openedItemIds.push(await openOwedItem(runtime, tx, intent, actor));
  }
  return Object.freeze({ closed, openedItemIds: Object.freeze(openedItemIds) });
}

/**
 * Runs `takeBack`, which takes a refund out that Fixora never asked for (G-COM-005-42). What it covered is owed again:
 * each such refund gets an item that says so, also when only a part of it was covered, unless it still has one, or a
 * person had closed it as not owed before that refund covered it. An alert that two answers disagree is no such item:
 * it often stands under the same request, because the list was asked for there. The caller holds the payment's lock.
 */
export async function takeOutRefund<T>(
  runtime: CommerceRuntime,
  tx: Transaction,
  {
    paymentId,
    refundId,
    recordedAt,
  }: { readonly paymentId: string; readonly refundId: string; readonly recordedAt: Date },
  actor: CommerceEventActor,
  takeBack: () => Promise<T>,
): Promise<{ readonly done: T; readonly openedItemIds: readonly string[] }> {
  const options = { despiteConflict: true };
  const before = await coveredRequests(runtime, tx, paymentId, options);
  const lost = coveredByHand(await refundsNow(runtime, tx, paymentId, options), refundId);
  const done = await takeBack();
  const after = await coveredRequests(runtime, tx, paymentId, options);
  const openedItemIds: string[] = [];
  for (const intent of await runtime.intents.listIntentsForPayment(tx, paymentId)) {
    const { operationId } = intent;
    const since = intent.refundId === null ? undefined : lost.get(intent.refundId);
    if (after.has(operationId) || (since === undefined && !before.has(operationId))) continue;
    const items = (await runtime.reconciliation.listItemsOfOperation(tx, operationId)).filter(
      saysOwed,
    );
    const wasClosedBefore =
      items.length > 0 &&
      items.every(({ resolvedAt }) => resolvedAt !== null && resolvedAt < (since ?? recordedAt));
    if (wasClosedBefore || items.some((item) => item.status === 'OPEN')) continue;
    openedItemIds.push(await openOwedItem(runtime, tx, intent, actor));
  }
  return Object.freeze({ done, openedItemIds: Object.freeze(openedItemIds) });
}

/**
 * Runs `record`, which records a refund that Fixora never asked for. The items that say only that a refund is owed
 * which this one covers whole are closed with it: nothing is owed there any more. An alert that two answers disagree
 * stays. The caller holds the payment's lock.
 */
export async function coverOwedRefunds(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  userId: string,
  record: () => Promise<void>,
): Promise<readonly string[]> {
  const options = { despiteConflict: true };
  const before = await coveredRequests(runtime, tx, paymentId, options);
  await record();
  const closed: string[] = [];
  for (const operationId of await coveredRequests(runtime, tx, paymentId, options)) {
    if (before.has(operationId)) continue;
    for (const item of await runtime.reconciliation.listItemsOfOperation(tx, operationId)) {
      if (item.status !== 'OPEN' || !SAYS_OWED.has(item.kind)) continue;
      await closeItem(runtime, tx, item.id, userId);
      closed.push(item.id);
    }
  }
  return Object.freeze(closed);
}

/** Closes every open item that says that this refund was declined, once it is sent again or withdrawn. */
export async function closeDeclinedItems(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  userId: string,
): Promise<readonly string[]> {
  const closed: string[] = [];
  for (const item of await runtime.reconciliation.listItemsOfOperation(tx, operationId)) {
    if (item.status !== 'OPEN' || item.kind !== 'PROVIDER_DECLINED') continue;
    await closeItem(runtime, tx, item.id, userId);
    closed.push(item.id);
  }
  return Object.freeze(closed);
}
