import type { Transaction } from '@fixora/platform-database';
import {
  closedCallDoubts,
  closedCallLastShown,
  listOwnAnswers,
  readPaymentCall,
} from '@fixora/platform-payments';

import type { ProviderCallIntent, Refund } from '../../domain/aggregates/model.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * Whether a refund was paid, by everything that ever said so: the one place that answers it (G-COM-002-33).
 * The table of who asks, and what each does with the answer, is in
 * `docs/implementation/G-COM-002-23-refund-news-plan.md`, section 1.3. A source test keeps every other
 * module from reading the provider's record of a refund by itself.
 */

/** What the kept reads of the provider's record say about one refund, all of them together. */
export interface RefundRecord {
  /**
   * It was shown as paid, and no newer read showed that same refund as not paid: exactly as asked, which one
   * person can confirm, or otherwise, which takes two (another amount; `refund-paid.ts`) or cannot be confirmed
   * (another reference). Money went back in both.
   */
  readonly paid: 'AS_ASKED' | 'OTHERWISE' | null;
  /** It was shown as pending, or a row does not say what was shown, and nothing newer settled it. */
  readonly mayStillBePaid: boolean;
  /** It was shown as pending, and nothing newer settled it. */
  readonly shownPending: boolean;
  /** Anything it showed that proves nothing and is not cleared: paid otherwise, pending, unreadable. */
  readonly unclear: boolean;
  /** It was shown as not paid, and nothing says that it was paid as asked. */
  readonly shownUnpaid: boolean;
}

/**
 * The provider's names of the other refunds of the payment that are recorded as paid, and of those that were
 * recorded from its list and taken back since (G-COM-005-42). One refund at the provider is one refund here, so what
 * is said under such a name is about that other one.
 */
export const recordedForOthers = (
  refunds: readonly Refund[],
  refundId: ProviderCallIntent['refundId'],
): readonly string[] =>
  refunds.flatMap((r) =>
    r.id !== refundId &&
    (r.status === 'COMPLETED' || r.isTakenOut === true) &&
    r.providerReference !== null
      ? [r.providerReference]
      : [],
  );

/**
 * Plain `SELECT`s, so the claim of another call may ask it too. `aboutOthers`: names that say nothing about this
 * refund; by default those of `recordedForOthers`, but only once two people confirmed that this one took nothing
 * (G-COM-005-13 point 6). Until then every doubt counts.
 */
export async function readRefundRecord(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  operationId: string,
  aboutOthers?: readonly string[],
): Promise<RefundRecord> {
  const except = aboutOthers ?? (await runtime.providerEvents.refundsSetAside(tx, operationId));
  const last = await closedCallLastShown(tx, operationId, except);
  const doubts = await closedCallDoubts(tx, operationId, except);
  const otherwise = doubts.includes('PAID_OTHERWISE') ? 'OTHERWISE' : null;
  return Object.freeze({
    paid: last === 'SUCCEEDED' ? 'AS_ASKED' : otherwise,
    mayStillBePaid: doubts.includes('PENDING') || doubts.includes('UNKNOWN'),
    shownPending: doubts.includes('PENDING'),
    unclear: doubts.length > 0,
    shownUnpaid: last === 'DECLINED',
  });
}

/** Every provider object a call named: in each of its own answers, and in its record. */
export async function referencesOfCall(tx: Transaction, operationId: string): Promise<string[]> {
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
 * looked for as well (review of #795). Only `wasRefundSaidPaid` asks it: a report is half of the answer.
 */
export async function wasRefundReported(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  operationId: string,
  aboutOthers?: readonly string[],
): Promise<boolean> {
  const references = await referencesOfCall(tx, operationId);
  const except = aboutOthers ?? (await runtime.providerEvents.refundsSetAside(tx, operationId));
  return runtime.providerEvents.hasReportedRefund(tx, { operationId, references, except });
}

/**
 * Whether anything says that money went back for this refund: a report that is not "declined", or the
 * provider's record, for whatever amount. Whoever may give the same money back again asks this.
 */
export async function wasRefundSaidPaid(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  operationId: string,
  aboutOthers?: readonly string[],
): Promise<boolean> {
  return (
    (await wasRefundReported(runtime, tx, operationId, aboutOthers)) ||
    (await readRefundRecord(runtime, tx, operationId, aboutOthers)).paid !== null
  );
}
