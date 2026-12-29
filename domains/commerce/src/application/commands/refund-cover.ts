import type { Transaction } from '@fixora/platform-database';

import type { ProviderCallIntent, Refund } from '../../domain/aggregates/model.js';
import { refundedAmount } from '../../domain/state-machines/payment-operations.js';
import type { NotPaid } from '../queries/dto.js';
import { refundsThatTookNothing } from './earlier-requests.js';
import { readRefundRecord } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * The refunds whose requests ended while the provider paid nothing, a declined one included. Not one about which
 * two answers disagree now, or that the provider last showed as still on its way: nobody can say then that it is
 * still owed.
 */
export async function refundsNotPaidOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intents: readonly ProviderCallIntent[],
): Promise<ReadonlyMap<string, NotPaid>> {
  const [paymentId] = intents.map((i) => i.paymentId);
  const found = new Map<string, NotPaid>();
  if (paymentId === undefined) return found;
  const tookNothing = await refundsThatTookNothing(runtime, tx, paymentId, { andDeclined: true });
  for (const { refundId, operationId } of intents) {
    if (refundId === null || !tookNothing.has(refundId)) continue;
    if ((await readRefundRecord(runtime, tx, operationId)).mayStillBePaid) continue;
    const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
    const open = items.filter((item) => item.status === 'OPEN');
    if (open.some((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT')) continue;
    found.set(refundId, open.length > 0 ? 'OWED' : 'CLOSED');
  }
  return found;
}

/** The refunds of one payment, and those of them that were not paid. */
export interface RefundsNow {
  readonly refunds: readonly Refund[];
  readonly notPaid: Pick<ReadonlyMap<string, NotPaid>, 'has'>;
}

/**
 * The one rule for money that is still owed for a refund that was not paid (RS-12): the payer's page, the staff
 * page, the items and the commands all ask it. It is owed no more when
 *
 * - refunds that were asked for later, and are paid or on their way, give back at least as much, together with
 *   `asking`, the one that is asked for now;
 * - or it was asked for again and that one was not paid either: then that one is owed;
 * - or it was asked for in place of an earlier one that turned out to be paid after all.
 */
export function isRefundCovered(
  owed: Refund,
  { refunds, notPaid }: RefundsNow,
  asking = 0n,
): boolean {
  const others = refunds.filter((r) => r.id !== owed.id && r.status !== 'FAILED');
  const isUnpaid = (r: Refund): boolean => r.status === 'REQUESTED' && notPaid.has(r.id);
  const later = others.filter((r) => r.requestedAt > owed.requestedAt);
  // an earlier one has to have ended before another is asked for (`requireNoEarlierRequest`), so one that was
  // paid only afterwards is one that this one was asked for in place of
  const paidAfterAll = others.filter(
    (r) =>
      r.requestedAt <= owed.requestedAt &&
      r.completedAt !== null &&
      r.completedAt > owed.requestedAt &&
      r.amount.amountMinor <= owed.amount.amountMinor,
  );
  const given = [...later.filter((r) => !isUnpaid(r)), ...paidAfterAll].reduce(
    (sum, r) => sum + refundedAmount(r).amountMinor,
    asking,
  );
  return (
    given >= owed.amount.amountMinor ||
    later.some((r) => isUnpaid(r) && r.amount.amountMinor >= owed.amount.amountMinor)
  );
}
