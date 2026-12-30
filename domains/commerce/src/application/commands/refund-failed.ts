import type { Transaction } from '@fixora/platform-database';
import {
  type ClosedCallRead,
  type EventOrder,
  latestClosedCallRead,
} from '@fixora/platform-payments';

import type {
  RecordedFoundRefund,
  Payment,
  ProviderCallIntent,
  Refund,
} from '../../domain/aggregates/model.js';
import { paidRefundOf } from './refund-paid.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * A refund that is recorded as paid and failed at the provider afterwards (G-COM-005-37). The customer never got
 * the money, so Fixora must not go on saying that it was refunded, and must be able to refund it again:
 *
 * - while nobody settled it, the payer reads that the refund is being checked (`isRefundInQuestion`);
 * - a staff member asks for the provider's own record of exactly that refund; when it shows it as failed, another
 *   one confirms that read, and only then the record is taken back (`reconcile.ts`). A report alone moves nothing;
 * - from then on it is a refund that took nothing (`ProviderCallIntent.notTakenAt`): owed, asked for again under
 *   the same checks as any other, and a report that it was paid after all reaches a person.
 *
 * One that Fixora never asked for (`recordFoundRefund`) has no request, so the provider's whole list of refunds
 * answers for it (`foundRefundsSaidFailed`). When that shows it as failed, somebody else than whoever looked and whoever
 * recorded it takes the record back (G-COM-005-42). It then has failed for good, and none of these rules is about it.
 */
type Records = Pick<CommerceRuntime, 'providerEvents'>;
type OfPayment = Pick<Payment, 'provider'>;
type Request = Pick<ProviderCallIntent, 'operationId'>;

/** Whether this read shows as failed the very refund that is recorded as paid. */
export const showsRecordedFailed = (read: ClosedCallRead | undefined, refund: Refund): boolean =>
  refund.status === 'COMPLETED' &&
  refund.providerReference !== null &&
  read?.finding === 'DECLINED' &&
  read.fact?.providerReference === refund.providerReference;

/**
 * Whether the last word about a refund that is recorded as paid is that it failed: the newest read of the
 * provider's record shows that, or a report said so and no newer read shows it as paid.
 */
export async function isRecordedRefundSaidFailed(
  runtime: Records,
  tx: Transaction,
  payment: OfPayment,
  refund: Refund,
  { operationId }: Request,
): Promise<boolean> {
  if (refund.status !== 'COMPLETED' || refund.providerReference === null) return false;
  const read = await latestClosedCallRead(tx, operationId);
  if (showsRecordedFailed(read, refund)) return true;
  const reported = await runtime.providerEvents.latestRefundDecline(tx, {
    provider: payment.provider,
    providerReference: refund.providerReference,
  });
  if (reported === null) return false;
  const shownPaid = paidRefundOf(read)?.providerReference === refund.providerReference;
  return !(shownPaid && read !== undefined && read.readOrder > reported);
}

/**
 * A refund that Fixora never asked for, that was recorded as paid, and of which something said later that it is not:
 * a report of the provider that it failed, or a look at the whole list that does not show it as paid.
 */
export interface FailedFoundRefund extends RecordedFoundRefund {
  /** The order of the newest of these (G-COM-005-39). */
  readonly failedOrder: EventOrder;
}

/** Every one of the payment, also when the list showed it as paid again since. */
export async function foundRefundsEverFailed(
  runtime: Records,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
): Promise<readonly FailedFoundRefund[]> {
  const failed: FailedFoundRefund[] = [];
  for (const one of await runtime.providerEvents.listFoundRefundRecords(tx, payment.id)) {
    const reported = await runtime.providerEvents.latestRefundDecline(tx, {
      provider: payment.provider,
      providerReference: one.providerReference,
    });
    // a report before the look that found it says nothing: that look showed it as paid
    const since = reported !== null && reported >= one.startedOrder ? [reported] : [];
    if (one.notShownPaidOrder !== null) since.push(one.notShownPaidOrder);
    if (since.length > 0) failed.push({ ...one, failedOrder: Math.max(...since) });
  }
  return failed;
}

/**
 * Those of them for which that is the last word: nobody asked for the provider's whole list since and saw it agree
 * with Fixora's records, this refund among them. Whoever closes an item changes nothing about it.
 */
export async function foundRefundsSaidFailed(
  runtime: Records,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
): Promise<readonly FailedFoundRefund[]> {
  const failed = await foundRefundsEverFailed(runtime, tx, payment);
  if (failed.length === 0) return failed;
  const checks = await runtime.providerEvents.listRefundChecks(tx, payment.id);
  return failed.filter(
    ({ failedOrder }) =>
      !checks.some(
        (c) =>
          c.refundsShown === 'AS_RECORDED' &&
          c.startedOrder !== null &&
          c.startedOrder > failedOrder,
      ),
  );
}

/**
 * The alerts that are, each, the only open one about a refund that is said to have failed (`foundRefundsSaidFailed`):
 * an alert about such a refund is under the request that was asked about when it was found.
 */
export async function lastAlertsOfFoundRefunds(
  runtime: Records & Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
): Promise<ReadonlySet<string>> {
  const last = new Set<string>();
  for (const { operationId } of await foundRefundsSaidFailed(runtime, tx, payment)) {
    const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
    const [alert, ...others] = items.filter(
      (i) => i.status === 'OPEN' && i.kind === 'PROVIDER_ANSWER_CONFLICT',
    );
    if (alert !== undefined && others.length === 0) last.add(alert.id);
  }
  return last;
}

/**
 * Those whose record was taken back because they had failed, and that the provider calls paid since (G-COM-005-42).
 * Until a whole list shows them as not paid once more, nobody can say that this money is still there.
 */
export async function paidOnceMore(
  runtime: Records,
  tx: Transaction,
  payment: Pick<Payment, 'id'>,
  refunds: readonly Refund[],
): Promise<ReadonlySet<string>> {
  if (!refunds.some((r) => r.isTakenOut)) return new Set();
  const paid = await runtime.providerEvents.listPaidOnceMore(tx, payment.id);
  return new Set(paid.map((one) => one.refundId));
}

/** Those that are said to have failed, or a person has not yet closed the alert that told of it. */
export async function foundRefundsInQuestion(
  runtime: Records & Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
): Promise<readonly string[]> {
  const last = new Set(
    (await foundRefundsSaidFailed(runtime, tx, payment)).map((one) => one.refundId),
  );
  for (const { refundId, operationId } of await foundRefundsEverFailed(runtime, tx, payment)) {
    if (last.has(refundId)) continue;
    const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
    if (items.some((i) => i.status === 'OPEN' && i.kind === 'PROVIDER_ANSWER_CONFLICT')) {
      last.add(refundId);
    }
  }
  return [...last];
}

/** The refunds that are recorded as paid and said to have failed since: nobody can count on that money. */
export async function refundsSaidFailed(
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'intents'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
  refunds: readonly Refund[],
): Promise<ReadonlySet<string>> {
  const found = new Set<string>();
  if (!refunds.some((r) => r.status === 'COMPLETED')) return found;
  for (const { refundId } of await foundRefundsSaidFailed(runtime, tx, payment))
    found.add(refundId);
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  for (const refund of refunds) {
    const intent = intents.find((i) => i.refundId === refund.id);
    if (intent === undefined) continue;
    if (await isRecordedRefundSaidFailed(runtime, tx, payment, refund, intent))
      found.add(refund.id);
  }
  return found;
}

/** The same, or a person has not yet closed the alert that told of it. */
export async function isRefundInQuestion(
  runtime: Records & Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  payment: OfPayment,
  refund: Refund,
  request: Request,
): Promise<boolean> {
  if (await isRecordedRefundSaidFailed(runtime, tx, payment, refund, request)) return true;
  if (refund.status !== 'COMPLETED' || refund.providerReference === null) return false;
  const reported = await runtime.providerEvents.latestRefundDecline(tx, {
    provider: payment.provider,
    providerReference: refund.providerReference,
  });
  if (reported === null) return false;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, request.operationId);
  return items.some((i) => i.status === 'OPEN' && i.kind === 'PROVIDER_ANSWER_CONFLICT');
}
