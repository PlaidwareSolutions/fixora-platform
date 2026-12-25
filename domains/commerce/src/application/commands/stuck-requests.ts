import { equals } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { readPaymentCall, readPaymentCallStanding } from '@fixora/platform-payments';

import type {
  Payment,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import { tookNothing } from './capture-attempts.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * FIX-COM-005 box 4 (recommended option taken under the part-owner's standing instruction of
 * 2026-12-24, test money): a request that ended with an answer while its payment, or its refund, still
 * waits as if none had come. The last open item about it is all that shows it to a person, so that
 * item cannot be closed by hand until the payment or refund has moved. As a stuck payout
 * (G-COM-005-9).
 */

/** The hold, charge or refund the request asked for has not been recorded, and it still waits. */
async function stillWaits(
  runtime: Pick<CommerceRuntime, 'payments'>,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
): Promise<boolean> {
  switch (intent.providerOperation) {
    case 'authorize':
      return payment.state === 'AUTHORIZATION_PENDING';
    case 'capture':
      return payment.state === 'CAPTURE_PENDING';
    case 'refund': {
      const refunds = await runtime.payments.listRefunds(tx, payment.id);
      return refunds.some((r) => r.id === intent.refundId && r.status === 'REQUESTED');
    }
    default:
      return false;
  }
}

/** The provider did what was asked, for another amount: its own record, or a report Commerce refused. */
async function doneForAnotherAmount(
  tx: Transaction,
  intent: ProviderCallIntent,
  about: readonly ReconciliationItem[],
): Promise<boolean> {
  if (about.some((i) => i.kind === 'PROVIDER_FACT_REFUSED' && i.difference.amountMinor !== 0n)) {
    return true;
  }
  const call = await readPaymentCall(tx, intent.operationId);
  const amount = call?.status === 'SUCCEEDED' ? (call.fact?.amount ?? null) : null;
  return (
    amount !== null &&
    (amount.currency !== intent.amount.currency || !equals(amount, intent.amount))
  );
}

/**
 * Whether `item` is the last thing that shows this request to a person. Read under the request's lock:
 *
 * - a hold, a charge or a refund that the provider made for another amount than asked;
 * - a charge that was sent more than once and whose last answer is that it took nothing: the answer
 *   says nothing about the earlier send, and no command tries it again;
 * - a charge the provider rejected at its only send: `RetryDeclinedCapture` tries it again and closes
 *   the item. An item of another kind (an unclear answer, a conflict) is a doubt a person must settle
 *   and close before that retry is allowed, so it is not held back.
 *
 * A raise, a declined charge that was sent once, and a declined refund are not among them.
 */
export async function isLastSignOfStuckRequest(
  runtime: Pick<CommerceRuntime, 'payments' | 'reconciliation'>,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  item: ReconciliationItem,
): Promise<boolean> {
  if (intent.resolution !== 'RECONCILIATION' || item.status !== 'OPEN') return false;
  if (!(await stillWaits(runtime, tx, payment, intent))) return false;
  const about = await runtime.reconciliation.listItemsOfOperation(tx, intent.operationId);
  if (about.some((other) => other.status === 'OPEN' && other.id !== item.id)) return false;
  if (await doneForAnotherAmount(tx, intent, about)) return true;
  if (intent.providerOperation !== 'capture') return false;
  if ((await tookNothing(tx, intent)) === 'REJECTED') return item.kind === 'PROVIDER_NOT_APPLIED';
  const call = await readPaymentCallStanding(tx, intent.operationId);
  return (
    call !== undefined &&
    call.attempts > 1 &&
    (call.ownAnswer === 'DECLINED' || call.ownAnswer === 'NOT_APPLIED')
  );
}
