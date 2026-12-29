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
 * page, the items and the commands all ask it. A refund that is asked for while others are owed is asked for in
 * their place: it goes against them, the oldest first, and no amount counts for two of them. So one is owed no
 * more when
 *
 * - refunds that were asked for since, and are paid or on their way, give back all of it, together with `asking`,
 *   the one that is asked for now;
 * - or at least as much was asked for again and that one was not paid either: then that one is owed;
 * - or it was asked for in place of an earlier one that turned out to be paid after all.
 *
 * A refund that failed after it was recorded as paid (G-COM-005-37) is owed since two people took the record back.
 * One that was asked for before that was asked for beside it, not in its place.
 */
export function isRefundCovered(
  owed: Refund,
  { refunds, notPaid }: RefundsNow,
  asking = 0n,
): boolean {
  const isUnpaid = (r: Refund): boolean => r.status === 'REQUESTED' && notPaid.has(r.id);
  const inOrder = refunds
    .filter((r) => r.status !== 'FAILED')
    .sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime());
  const left = new Map(inOrder.map((r) => [r.id, r.amount.amountMinor]));
  // whether nothing had been paid for `r` when a refund was asked for at `at`
  const wasOwed = (r: Refund, at: Date): boolean =>
    (r.takenBackAt ?? r.requestedAt) < at &&
    (isUnpaid(r) || (r.completedAt !== null && r.completedAt > at));
  for (const later of inOrder) {
    let gives = refundedAmount(later).amountMinor;
    for (const earlier of inOrder) {
      if (earlier.id === later.id || !wasOwed(earlier, later.requestedAt)) continue;
      const before = left.get(earlier.id) ?? 0n;
      // one that was not paid either takes the place of an earlier one only as a whole
      if (isUnpaid(later) && gives < before) continue;
      const goes = before < gives ? before : gives;
      left.set(earlier.id, before - goes);
      gives -= goes;
      // that one was paid after all, so as much less is owed for the one that was to replace it. A smaller one
      // did not replace it
      if (!isUnpaid(earlier) && earlier.amount.amountMinor <= later.amount.amountMinor)
        left.set(later.id, (left.get(later.id) ?? 0n) - goes);
    }
  }
  let rest = asking;
  for (const r of inOrder.filter(isUnpaid)) {
    const before = left.get(r.id) ?? 0n;
    const goes = before < rest ? before : rest;
    left.set(r.id, before - goes);
    rest -= goes;
  }
  return (left.get(owed.id) ?? 0n) <= 0n;
}
