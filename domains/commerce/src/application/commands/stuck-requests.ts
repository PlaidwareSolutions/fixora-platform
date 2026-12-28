import { equals } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { readPaymentCall } from '@fixora/platform-payments';

import type {
  Payment,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import { isHoldLapsed } from '../../domain/state-machines/payment-operations.js';
import { isCaptureAttempt, isChargeReported, itemsAbout, tookNothing } from './capture-attempts.js';
import { isHoldReportedCharged } from './provider-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * FIX-COM-005 box 4 (recommended option taken under the part-owner's standing instruction of
 * 2026-12-24, test money): a request for a hold or a charge that ended while its payment still
 * waits. The last open item about it is all that shows it to a person, so that item cannot be closed by
 * hand until the payment has moved. As a stuck payout (G-COM-005-9).
 */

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

type Records = Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents' | 'reconciliation'>;

/** What closing an item about a charge by hand would leave. */
export type ChargeItemClosing =
  /** Something else still shows the payment, or it does not wait for its charge. */
  | 'FREE'
  /** Nothing would show the payment any more. */
  | 'STUCK'
  /**
   * The same, but the item is a doubt that a person must close before the charge is tried again: every
   * try is proven to have taken nothing. A new item of the kind given then says so in its place.
   */
  | 'PROVIDER_DECLINED'
  | 'PROVIDER_NOT_APPLIED';

/**
 * The rule for an item about a charge (G-COM-005-14). While the payment waits for its charge, the last
 * open item about any attempt stays: once the hold runs out nothing tries the charge again, and nothing
 * else would show the payment. `RetryDeclinedCapture` closes it; and when the hold is gone the payment ends,
 * by `CONFIRM` of a read that shows it, or, when no charge was ever sent, by closing the item after the time
 * the provider keeps a hold. The items can be about several attempts, so the payment's lock lets only one
 * person close one at a time.
 */
export async function closingOfChargeItem(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  item: ReconciliationItem,
): Promise<ChargeItemClosing> {
  if (!isCaptureAttempt(intent) || item.status !== 'OPEN') return 'FREE';
  const locked = await runtime.payments.lockPayment(tx, payment.id);
  if (locked?.state !== 'CAPTURE_PENDING') return 'FREE';
  const attempts = (await runtime.intents.listIntentsForPayment(tx, payment.id)).filter(
    isCaptureAttempt,
  );
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  const about = await itemsAbout(runtime, tx, attempts, items);
  if (about.some((other) => other.status === 'OPEN' && other.id !== item.id)) return 'FREE';
  // reported as charged: no command tries again after that
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  if (await isChargeReported(runtime, tx, payment, authorizations, attempts, about)) return 'STUCK';
  for (const attempt of attempts) {
    // sent more than once, declined by a read or a report only, or never sent: no command tries it again
    if ((await tookNothing(tx, attempt)) === null) return 'STUCK';
  }
  const says =
    (await tookNothing(tx, intent)) === 'REJECTED' ? 'PROVIDER_NOT_APPLIED' : 'PROVIDER_DECLINED';
  return item.kind === says ? 'STUCK' : says;
}

/**
 * Whether `item` is the last thing that shows this request to a person. Read under the request's lock:
 *
 * - a hold that the provider made for another amount than asked;
 * - a hold whose id already carried another request, or whose answer and report disagree: no command
 *   moves it (G-COM-005-29);
 * - a hold Fixora never recorded that was reported as charged, also once its payment ended;
 * - a release of the hold that ended without freeing it, while the payment waits for it: Fixora asks once,
 *   so nothing else shows it (G-COM-004-1);
 * - a charge, as `closingOfChargeItem` says.
 *
 * A raise is not among them, and no refund is: while an item about a refund is open, nothing more of that
 * payment can be refunded (G-COM-002-14), so one that could never be closed would end every further refund.
 */
export async function isLastSignOfStuckRequest(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  item: ReconciliationItem,
): Promise<boolean> {
  if (intent.resolution !== 'RECONCILIATION' || item.status !== 'OPEN') return false;
  if (isCaptureAttempt(intent)) {
    return (await closingOfChargeItem(runtime, tx, payment, intent, item)) === 'STUCK';
  }
  const about = await runtime.reconciliation.listItemsOfOperation(tx, intent.operationId);
  const last = !about.some((other) => other.status === 'OPEN' && other.id !== item.id);
  // also after the payment ended: no new card is held while the charge stands (G-COM-005-15)
  if (await isHoldReportedCharged(runtime, tx, intent)) return last;
  if (last && intent.providerOperation === 'releaseAuthorization') {
    return payment.state === 'VOID_PENDING';
  }
  if (!last || intent.providerOperation !== 'authorize') return false;
  if (payment.state !== 'AUTHORIZATION_PENDING') return false;
  return (
    (await doneForAnotherAmount(tx, intent, about)) ||
    about.some((i) => i.kind === 'PROVIDER_CALL_MISMATCH' || i.kind === 'PROVIDER_ANSWER_CONFLICT')
  );
}

/**
 * What closing an item about a hold that Fixora did not free (`HOLD_NOT_RELEASED`, G-COM-004-1) would hide.
 * It is told once, and nothing else shows the payment for certain, so it stays while the hold is on the card
 * (`KEPT`): until the payment has moved, or the hold is older than the provider keeps one (ADR-0021,
 * `HOLD_VALIDITY_MS`). Then the hold is only presumed to have expired; nobody freed it. While a charge or a release waits, the last
 * item about that request stays by the rules above. This item may name no request, so the rule goes by its
 * kind. Read under the payment's lock.
 */
export async function closingOfKeptHold(
  runtime: Records & Pick<CommerceRuntime, 'clock'>,
  tx: Transaction,
  payment: Payment,
  item: ReconciliationItem,
): Promise<'FREE' | 'KEPT' | 'PRESUMED_EXPIRED'> {
  if (item.kind !== 'HOLD_NOT_RELEASED') return 'FREE';
  const locked = await runtime.payments.lockPayment(tx, payment.id);
  if (locked?.state !== 'AUTHORIZED') return 'FREE';
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  return isHoldLapsed(authorizations, runtime.clock()) ? 'PRESUMED_EXPIRED' : 'KEPT';
}
