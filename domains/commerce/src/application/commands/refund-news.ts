import type { Transaction } from '@fixora/platform-database';
import type { EventOrder } from '@fixora/platform-payments';

import type { ProviderCallIntent } from '../../domain/aggregates/model.js';
import { UNPAID_REFUND_ITEM_KINDS } from './advance.js';
import { referencesOfCall } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * What says something else about an earlier refund than Fixora knew, and whether a person dealt with it:
 * one that ended without a result may have been paid after all, or one recorded as paid was paid for
 * another amount. A second refund is asked for on what was known of the first. When that is doubted
 * after the second was asked for, the second one answers a question nobody asks any more: it is never
 * sent, whatever a person then finds. Staff ask for it again, knowing the news.
 */
export interface RefundNews {
  /** A report that nobody dealt with yet: not looked at by the sweep, or its item is open. */
  readonly unsettled: boolean;
  /** When a person last dealt with news about it, by the database's clock. */
  readonly settledAt: Date | null;
  /** The same by the database's counter, which a clock that is set back does not disturb (G-COM-005-39). */
  readonly settledOrder: EventOrder | null;
}

const latest = <T extends Date | EventOrder>(times: readonly (T | null)[]): T | null =>
  times.reduce<T | null>((a, b) => (a === null || (b !== null && b > a) ? b : a), null);

export async function readRefundNews(
  runtime: Pick<CommerceRuntime, 'reconciliation' | 'providerEvents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<RefundNews> {
  const { operationId } = intent;
  // one that is still open is in the way itself
  if (intent.resolution === null) return { unsettled: false, settledAt: null, settledOrder: null };
  const items = (await runtime.reconciliation.listItemsOfOperation(tx, operationId)).filter(
    (item) => item.status === 'RESOLVED' && !UNPAID_REFUND_ITEM_KINDS.has(item.kind),
  );
  const reports = await runtime.providerEvents.refundReportStanding(tx, {
    operationId,
    references: await referencesOfCall(tx, operationId),
  });
  return Object.freeze({
    unsettled: reports.unsettled,
    settledAt: latest([reports.settledAt, ...items.map((item) => item.updatedAt)]),
    settledOrder: latest([reports.settledOrder, ...items.map((item) => item.closedOrder)]),
  });
}

/**
 * The claim's check of every refund, after `refundsFitTheCharge`, which holds the payment's lock to the
 * end of the claim: nobody had to deal with news about another refund of the payment since this one was
 * asked for. News that is still open holds it back before this (`earlierRequestInTheWay`); this looks at
 * what a person closed meanwhile.
 *
 * Both times are the start of a transaction, by the database's clock. An item can be closed only by
 * somebody who saw it, so after the transaction that opened it: news that this refund's asking did not
 * see was closed later than that asking began. Returns the request the news was about: nothing may be
 * sent then.
 */
export async function refundNewsSinceAsked(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<string | undefined> {
  const own = await runtime.intents.loadIntent(tx, operationId);
  if (own?.providerOperation !== 'refund') return undefined;
  for (const intent of await runtime.intents.listIntentsForPayment(tx, own.paymentId)) {
    if (intent.providerOperation !== 'refund' || intent.operationId === operationId) continue;
    const { settledAt, settledOrder } = await readRefundNews(runtime, tx, intent);
    if (settledAt !== null && settledAt >= own.createdAt) return intent.operationId;
    // the clock may have been set back in between
    if (settledOrder !== null && settledOrder > own.askedOrder) return intent.operationId;
  }
  return undefined;
}
