import { equals } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { readPaymentCall, readPaymentCallStanding } from '@fixora/platform-payments';

import type {
  Payment,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import { isCaptureAttempt, isChargeReported, itemsAbout, tookNothing } from './capture-attempts.js';
import { isHoldReportedCharged } from './provider-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * FIX-COM-005 box 4 (recommended option taken under the part-owner's standing instruction of
 * 2026-12-24, test money): a request for a hold or a charge that ended while its payment still
 * waits. The last open item about it is all that shows it to a person, so that item cannot be closed by
 * hand until the payment has moved. As a stuck payout (G-COM-005-9).
 */

/** The hold or charge the request asked for has not been recorded, and the payment still waits. */
function stillWaits(payment: Payment, intent: ProviderCallIntent): boolean {
  switch (intent.providerOperation) {
    case 'authorize':
      return payment.state === 'AUTHORIZATION_PENDING';
    case 'capture':
      return payment.state === 'CAPTURE_PENDING';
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
 * A charge of this payment was reported and is not recorded, and `item` is the last open one about any
 * attempt to charge it. The items can be about two attempts, so the payment's lock lets only one
 * person close one at a time.
 */
async function isLastSignOfReportedCharge(
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents' | 'reconciliation'>,
  tx: Transaction,
  payment: Payment,
  item: ReconciliationItem,
): Promise<boolean> {
  const locked = await runtime.payments.lockPayment(tx, payment.id);
  if (locked?.state !== 'CAPTURE_PENDING') return false;
  const attempts = (await runtime.intents.listIntentsForPayment(tx, payment.id)).filter(
    isCaptureAttempt,
  );
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  const about = await itemsAbout(runtime, tx, attempts, items);
  if (about.some((other) => other.status === 'OPEN' && other.id !== item.id)) return false;
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  return isChargeReported(runtime, tx, payment, authorizations, attempts, about);
}

/**
 * Whether `item` is the last thing that shows this request to a person. Read under the request's lock:
 *
 * - a hold or a charge that the provider made for another amount than asked;
 * - a hold or a charge whose id already carried another request, or whose answer and report disagree
 *   (G-COM-005-27): no command moves it. Not a charge proven to have taken nothing: its retry asks for
 *   this doubt to be closed first;
 * - a hold Fixora never recorded that was reported as charged, also once its payment ended;
 * - a charge that was sent more than once and whose last answer is that it took nothing: the answer
 *   says nothing about the earlier send, and no command tries it again;
 * - a charge the provider rejected at its only send: `RetryDeclinedCapture` tries it again and closes
 *   the item. An item of another kind (an unclear answer, a conflict) is a doubt a person must settle
 *   and close before that retry is allowed, so it is not held back;
 * - a charge of any attempt that was reported: no command tries again after that.
 *
 * A raise and a declined charge that was sent once are not among them, and no refund is: while an item
 * about a refund is open, nothing more of that payment can be refunded (G-COM-002-14), so one that could
 * never be closed would end every further refund.
 */
export async function isLastSignOfStuckRequest(
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents' | 'reconciliation'>,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  item: ReconciliationItem,
): Promise<boolean> {
  if (intent.resolution !== 'RECONCILIATION' || item.status !== 'OPEN') return false;
  // also after the payment ended: no new card is held while the charge stands (G-COM-005-15)
  if (await isHoldReportedCharged(runtime, tx, intent)) {
    const all = await runtime.reconciliation.listItemsOfOperation(tx, intent.operationId);
    return !all.some((other) => other.status === 'OPEN' && other.id !== item.id);
  }
  if (!stillWaits(payment, intent)) return false;
  if (isCaptureAttempt(intent) && (await isLastSignOfReportedCharge(runtime, tx, payment, item))) {
    return true;
  }
  const about = await runtime.reconciliation.listItemsOfOperation(tx, intent.operationId);
  if (about.some((other) => other.status === 'OPEN' && other.id !== item.id)) return false;
  if (await doneForAnotherAmount(tx, intent, about)) return true;
  if (
    about.some((i) => i.kind === 'PROVIDER_CALL_MISMATCH' || i.kind === 'PROVIDER_ANSWER_CONFLICT')
  ) {
    if (!isCaptureAttempt(intent) || (await tookNothing(tx, intent)) === null) return true;
  }
  if (!isCaptureAttempt(intent)) return false;
  if ((await tookNothing(tx, intent)) === 'REJECTED') return item.kind === 'PROVIDER_NOT_APPLIED';
  const call = await readPaymentCallStanding(tx, intent.operationId);
  return (
    call !== undefined &&
    call.attempts > 1 &&
    (call.ownAnswer === 'DECLINED' || call.ownAnswer === 'NOT_APPLIED')
  );
}
