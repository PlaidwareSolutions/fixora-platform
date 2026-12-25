import type { Transaction } from '@fixora/platform-database';
import {
  type PaymentCallStanding,
  closedCallLastShown,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  Payment,
  PaymentAuthorization,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import type { CaptureStanding } from '../../domain/state-machines/payment-operations.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * What Fixora knows about a payment's earlier capture attempts (FIX-COM-005, a declined charge may be
 * tried again; plan R-4 to R-6). `RetryDeclinedCapture` reads it under the payment's lock, and the
 * advance reads it again in the transaction that claims the second call. Plain reads only: the
 * claim's handle runs nothing but a `SELECT`.
 */
export type { CaptureStanding };

export const isCaptureAttempt = (intent: ProviderCallIntent): boolean =>
  intent.providerOperation === 'capture';

/**
 * True only for the call's own answer that this capture took no money (`ownAnswer`). By who settled
 * the call's record:
 * - its own answer, also one that agrees with an earlier report: proof. The provider spoke about this
 *   very request, and the call is over;
 * - a report ahead of the answer: no. The call is still out and may yet answer that it charged;
 * - a report or a status read after the answer was lost: no. What the request did is still unknown,
 *   and at the chosen provider a declined read means that the hold was cancelled;
 * - its own answer to a request that was sent more than once: no. An earlier send failed as
 *   unavailable and may have reached the provider, and the last answer says nothing about it.
 */
const isProvenDecline = (
  intent: ProviderCallIntent,
  call: PaymentCallStanding | undefined,
): boolean =>
  intent.resolution === 'RECONCILIATION' && call?.ownAnswer === 'DECLINED' && call.attempts === 1;

/** The items about one of these attempts: the one it names, and those recorded for it later. */
export async function itemsAbout(
  runtime: CommerceRuntime,
  tx: Transaction,
  attempts: readonly ProviderCallIntent[],
  items: readonly ReconciliationItem[],
): Promise<readonly ReconciliationItem[]> {
  const about: ReconciliationItem[] = [];
  for (const item of items) {
    const operationId =
      attempts.find((a) => a.reconciliationItemId === item.id)?.operationId ??
      (await runtime.reconciliation.operationOfItem(tx, item.id));
    if (attempts.some((a) => a.operationId === operationId)) about.push(item);
  }
  return about;
}

/** The standing of `attempts`, the payment's capture asks without the one being sent. */
export async function readCaptureStanding(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  authorizations: readonly PaymentAuthorization[],
  attempts: readonly ProviderCallIntent[],
  /** The person who asks; none when the claim checks again. */
  userId?: string,
): Promise<CaptureStanding> {
  let everyDeclineProven = attempts.length > 0;
  // G-COM-005-12: the provider's own record showed the hold charged when a person asked
  let shownCharged = false;
  for (const attempt of attempts) {
    if ((await closedCallLastShown(tx, attempt.operationId)) === 'SUCCEEDED') shownCharged = true;
    const call = await readPaymentCallStanding(tx, attempt.operationId);
    if (!isProvenDecline(attempt, call)) everyDeclineProven = false;
  }
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  const about = await itemsAbout(runtime, tx, attempts, items);
  const chargeReported =
    shownCharged ||
    (await runtime.providerEvents.hasReportedCharge(tx, {
      paymentId: payment.id,
      provider: payment.provider,
      operationIds: attempts.map((a) => a.operationId),
      holdReferences: authorizations.flatMap((a) =>
        a.providerReference === null ? [] : [a.providerReference],
      ),
    })) ||
    // an answer of an attempt disagreed with its record, now or before (PC-9)
    about.some((i) => i.kind === 'PROVIDER_ANSWER_CONFLICT');
  return Object.freeze({
    everyDeclineProven,
    chargeReported,
    otherItemOpen: items.some((i) => i.status === 'OPEN' && i.kind !== 'PROVIDER_DECLINED'),
    // OD-COM-002-05: whoever judged a doubt about a charge does not also charge again. The declined
    // item itself raises none: its answer is proven, and the retry closes it
    doubtClosedByActor:
      userId !== undefined &&
      about.some((i) => i.kind !== 'PROVIDER_DECLINED' && i.resolvedByUserId === userId),
  });
}
