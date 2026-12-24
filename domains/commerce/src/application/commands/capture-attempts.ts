import type { Transaction } from '@fixora/platform-database';
import { type PaymentCallResult, readPaymentCall } from '@fixora/platform-payments';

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
 * True only for the call's own answer that this capture took no money. A decline learned from a
 * status read, or from a report that settled a lost answer, needs a person and proves no refusal of
 * the card: at the chosen provider it means that the hold was cancelled.
 */
const isProvenDecline = (
  intent: ProviderCallIntent,
  call: PaymentCallResult | undefined,
): boolean =>
  intent.resolution === 'RECONCILIATION' &&
  call?.status === 'DECLINED' &&
  call.fact.origin.kind === 'PROVIDER_RESPONSE' &&
  !call.fact.needsConfirmation;

/** Whether an answer of one of these attempts disagreed with its record, now or before (PC-9). */
async function hasConflictingAnswer(
  runtime: CommerceRuntime,
  tx: Transaction,
  attempts: readonly ProviderCallIntent[],
  items: readonly ReconciliationItem[],
): Promise<boolean> {
  for (const item of items) {
    if (item.kind !== 'PROVIDER_ANSWER_CONFLICT') continue;
    const about =
      attempts.find((a) => a.reconciliationItemId === item.id)?.operationId ??
      (await runtime.reconciliation.operationOfItem(tx, item.id));
    if (attempts.some((a) => a.operationId === about)) return true;
  }
  return false;
}

/** The standing of `attempts`, the payment's capture asks without the one being sent. */
export async function readCaptureStanding(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  authorizations: readonly PaymentAuthorization[],
  attempts: readonly ProviderCallIntent[],
): Promise<CaptureStanding> {
  let everyDeclineProven = attempts.length > 0;
  for (const attempt of attempts) {
    const call = await readPaymentCall(tx, attempt.operationId);
    if (!isProvenDecline(attempt, call)) everyDeclineProven = false;
  }
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  const chargeReported =
    (await runtime.providerEvents.hasReportedCharge(tx, {
      paymentId: payment.id,
      provider: payment.provider,
      operationIds: attempts.map((a) => a.operationId),
      holdReferences: authorizations.flatMap((a) =>
        a.providerReference === null ? [] : [a.providerReference],
      ),
    })) || (await hasConflictingAnswer(runtime, tx, attempts, items));
  return Object.freeze({
    everyDeclineProven,
    chargeReported,
    otherItemOpen: items.some((i) => i.status === 'OPEN' && i.kind !== 'PROVIDER_DECLINED'),
  });
}
