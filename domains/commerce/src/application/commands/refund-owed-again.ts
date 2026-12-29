import type { Transaction } from '@fixora/platform-database';

import type { ProviderCallIntent } from '../../domain/aggregates/model.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { closeItem, openUnlinkedItem } from './advance.js';
import { tookNothing } from './capture-attempts.js';
import { isRefundCovered, refundsNotPaidOf } from './refund-cover.js';
import type { CommerceRuntime } from './runtime.js';

/** The refunds that need nothing more, by their request: another one gave them back or took their place. */
async function coveredRequests(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<ReadonlySet<string>> {
  const refunds = await runtime.payments.listRefunds(tx, paymentId);
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  const notPaid = await refundsNotPaidOf(runtime, tx, intents);
  return new Set(
    intents
      .filter(
        (i) => i.refundId !== null && isRefundCovered({ id: i.refundId }, { refunds, notPaid }),
      )
      .map((i) => i.operationId),
  );
}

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
    const isDeclined = (await tookNothing(tx, intent)) === 'DECLINED';
    openedItemIds.push(
      await openUnlinkedItem(
        runtime,
        tx,
        intent,
        isDeclined ? 'PROVIDER_DECLINED' : 'PROVIDER_NOT_APPLIED',
        { actor },
      ),
    );
  }
  return Object.freeze({ closed, openedItemIds: Object.freeze(openedItemIds) });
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
