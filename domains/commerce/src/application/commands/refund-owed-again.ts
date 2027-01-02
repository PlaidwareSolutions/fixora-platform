import type { Transaction } from '@fixora/platform-database';

import type { ProviderCallIntent } from '../../domain/aggregates/model.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { closeItem, openUnlinkedItem } from './advance.js';
import { tookNothing } from './capture-attempts.js';
import {
  type RefundsNow,
  SAYS_ONLY_OWED,
  isRefundCovered,
  owedWithoutItem,
  refundsNotPaidOf,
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

/**
 * Opens an item for every refund of the payment of which something is owed while no item says so (G-COM-005-50): what
 * had covered it counts no more, or it came out later what another one was for. What a person closed as not owed stays
 * closed. Every step that records something about a refund ends with this. The caller holds the payment's lock.
 */
export async function openOwedItems(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  actor: CommerceEventActor,
  options: { readonly despiteConflict?: boolean } = {},
): Promise<readonly string[]> {
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  const opened: string[] = [];
  for (;;) {
    // one that is owed again can stand for another one, so each is looked at after the one before
    const missing = owedWithoutItem(await refundsNow(runtime, tx, paymentId, options));
    const intent = intents.find(({ refundId }) => refundId !== null && missing.has(refundId));
    if (intent === undefined) return Object.freeze(opened);
    const kind =
      (await tookNothing(tx, intent)) === 'DECLINED' ? 'PROVIDER_DECLINED' : 'PROVIDER_NOT_APPLIED';
    opened.push(await openUnlinkedItem(runtime, tx, intent, kind, { actor }));
  }
}

/**
 * Runs `close`, which closes the item of a refund as not owed, or withdraws one that was never sent (RS-17). An earlier
 * refund whose place that one had taken is owed again then, and gets an item when its own was closed meanwhile.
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
  const closed = await close();
  const openedItemIds = await openOwedItems(runtime, tx, paymentId, actor);
  return Object.freeze({ closed, openedItemIds });
}

/**
 * Runs `takeBack`, which takes a refund out that Fixora never asked for (G-COM-005-42). What it covered is owed again:
 * each such refund gets an item that says so, also when only a part of it was covered. An alert that two answers
 * disagree is no such item: it often stands under the same request, because the list was asked for there. The caller
 * holds the payment's lock.
 */
export async function takeOutRefund<T>(
  runtime: CommerceRuntime,
  tx: Transaction,
  { paymentId }: { readonly paymentId: string },
  actor: CommerceEventActor,
  takeBack: () => Promise<T>,
): Promise<{ readonly done: T; readonly openedItemIds: readonly string[] }> {
  const done = await takeBack();
  const openedItemIds = await openOwedItems(runtime, tx, paymentId, actor, {
    despiteConflict: true,
  });
  return Object.freeze({ done, openedItemIds });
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
      if (item.status !== 'OPEN' || !SAYS_ONLY_OWED.has(item.kind)) continue;
      await closeItem(runtime, tx, item.id, userId);
      closed.push(item.id);
    }
  }
  await openOwedItems(runtime, tx, paymentId, { type: 'user', id: userId }, options);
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
