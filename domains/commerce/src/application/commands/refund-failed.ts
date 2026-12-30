import type { Transaction } from '@fixora/platform-database';
import { type ClosedCallRead, latestClosedCallRead } from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent, Refund } from '../../domain/aggregates/model.js';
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
  const reported = await runtime.providerEvents.latestRefundDeclineAt(tx, {
    provider: payment.provider,
    providerReference: refund.providerReference,
  });
  if (reported === null) return false;
  const shownPaid = paidRefundOf(read)?.providerReference === refund.providerReference;
  return !(shownPaid && read !== undefined && read.readAt > reported);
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
  const reported = await runtime.providerEvents.latestRefundDeclineAt(tx, {
    provider: payment.provider,
    providerReference: refund.providerReference,
  });
  if (reported === null) return false;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, request.operationId);
  return items.some((i) => i.status === 'OPEN' && i.kind === 'PROVIDER_ANSWER_CONFLICT');
}
