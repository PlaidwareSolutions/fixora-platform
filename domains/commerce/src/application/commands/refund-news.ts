import type { Transaction } from '@fixora/platform-database';

import type { ProviderCallIntent } from '../../domain/aggregates/model.js';
import { UNPAID_REFUND_ITEM_KINDS } from './advance.js';
import { referencesOfCall } from './refund-attempts.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * What says that a refund which ended without a result may have been paid after all, and whether a
 * person dealt with it. A second refund is asked for on the word that the first took nothing. When that
 * word is doubted after the second was asked for, the second one answers a question nobody asks any
 * more: it is never sent, whatever a person then finds. Staff ask for it again, knowing the news.
 */
export interface RefundNews {
  /** A report that nobody dealt with yet: not looked at by the sweep, or its item is open. */
  readonly unsettled: boolean;
  /** When a person last dealt with news about it, by the database's clock. */
  readonly settledAt: Date | null;
}

const latest = (times: readonly (Date | null)[]): Date | null =>
  times.reduce((a, b) => (a === null || (b !== null && b > a) ? b : a), null);

export async function readRefundNews(
  runtime: Pick<CommerceRuntime, 'reconciliation' | 'providerEvents' | 'payments'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<RefundNews> {
  const { operationId, paymentId, refundId } = intent;
  // an answer or a report applied it: it was never thought to have taken nothing
  if (intent.resolution !== 'RECONCILIATION') return { unsettled: false, settledAt: null };
  const items = (await runtime.reconciliation.listItemsOfOperation(tx, operationId)).filter(
    (item) => item.status === 'RESOLVED' && !UNPAID_REFUND_ITEM_KINDS.has(item.kind),
  );
  const reports = await runtime.providerEvents.refundReportStanding(tx, {
    operationId,
    references: await referencesOfCall(tx, operationId),
  });
  // one a person recorded as paid counts in full: a report that still waits says nothing new
  const refund = (await runtime.payments.listRefunds(tx, paymentId)).find((r) => r.id === refundId);
  return Object.freeze({
    unsettled: reports.unsettled && refund?.status !== 'COMPLETED',
    settledAt: latest([reports.settledAt, ...items.map((item) => item.updatedAt)]),
  });
}

/**
 * The claim's check of every refund, under the payment's lock: nobody had to deal with news about
 * another refund of the payment since this one was asked for. News that is still open holds it back
 * before this (`earlierRequestInTheWay`); this looks at what a person closed meanwhile.
 *
 * Both times are the start of a transaction, by the database's clock. An item can be closed only by
 * somebody who saw it, so after the transaction that opened it: news that this refund's asking did not
 * see was closed later than that asking began. `false` means that nothing may be sent.
 */
export async function noRefundNewsSinceAsked(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<boolean> {
  const own = await runtime.intents.loadIntent(tx, operationId);
  if (own?.providerOperation !== 'refund') return true;
  await runtime.payments.lockPayment(tx, own.paymentId);
  for (const intent of await runtime.intents.listIntentsForPayment(tx, own.paymentId)) {
    if (intent.providerOperation !== 'refund' || intent.operationId === operationId) continue;
    const { settledAt } = await readRefundNews(runtime, tx, intent);
    if (settledAt !== null && settledAt >= own.createdAt) return false;
  }
  return true;
}
