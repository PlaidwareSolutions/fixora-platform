import { equals } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { latestClosedCallRead, readPaymentCall } from '@fixora/platform-payments';

import type {
  Payment,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import { listMoneyItems } from './customer-items.js';
import {
  isCaptureAttempt,
  isChargeReported,
  isReplacedHoldRelease,
  itemsAbout,
  tookNothing,
} from './capture-attempts.js';
import { isEverSaidCharged } from './ended-payments.js';
import { needsEveryHold } from './every-hold.js';
import { holdsOf, releaseSaidCharged, reportsCountFrom } from './holds.js';
import { isHoldReportedCharged, wrongHoldReference } from './provider-record.js';
import type { CommerceRuntime } from './runtime.js';
import { unsettledHoldsOf } from './several-holds.js';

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

type Records = Pick<
  CommerceRuntime,
  'payments' | 'intents' | 'providerEvents' | 'reconciliation' | 'keptHolds'
>;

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
  if (await isChargeReported(runtime, tx, payment, attempts, about, true)) return 'STUCK';
  for (const attempt of attempts) {
    // sent more than once, or declined by a read or a report only: no command tries it again. Never sent:
    // only the retry closes it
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
 * - a hold whose id already carried another request, or whose answer and report disagree: only two people
 *   end it, after a read at the provider, and in some cases nobody can (G-COM-005-29);
 * - a first hold that only the look at every hold of the homeowner ends, by two people: until then the payment
 *   waits, whatever the item was opened for (G-COM-005-51);
 * - a hold Fixora never recorded that was reported as charged, also once its payment ended;
 * - a release of the hold that ended without freeing it, while the payment waits for it: Fixora asks once,
 *   so nothing else shows it (G-COM-004-1);
 * - a replaced hold that the provider says was charged, because the new one can then not be charged, until two
 *   people settled it;
 * - a new hold in place of an earlier one that the provider made for another amount than asked;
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
  // one of several holds of this request is not settled yet (RH-16)
  if (last && (await unsettledHoldsOf(runtime, tx, payment, intent)).length > 0) return true;
  // also after the payment ended: no new card is held while the charge stands (G-COM-005-15)
  if (await isHoldReportedCharged(runtime, tx, intent)) return last;
  // the hold that a new one took the place of was charged: the new one is never charged then (ADR-0023 RH-14)
  if (last && isReplacedHoldRelease(intent)) {
    const requests = (await holdsOf(runtime, tx, payment)).find((hold) =>
      hold.requests.some((request) => request.operationId === intent.operationId),
    )?.requests ?? [intent];
    const since = await reportsCountFrom(runtime, tx, payment.id, requests);
    return releaseSaidCharged(runtime, tx, payment, intent, since);
  }
  // a new hold of another amount than asked: nothing more is held or charged until it is gone (RH-14)
  if (last && intent.providerOperation === 'replaceAuthorization') {
    return (
      (await wrongHoldReference(runtime, tx, intent)) !== undefined &&
      (await latestClosedCallRead(tx, intent.operationId))?.finding !== 'DECLINED'
    );
  }
  if (last && intent.providerOperation === 'releaseAuthorization') {
    return payment.state === 'VOID_PENDING';
  }
  if (!last || intent.providerOperation !== 'authorize') return false;
  if (payment.state !== 'AUTHORIZATION_PENDING') return false;
  return (
    (await doneForAnotherAmount(tx, intent, about)) ||
    about.some(
      (i) => i.kind === 'PROVIDER_CALL_MISMATCH' || i.kind === 'PROVIDER_ANSWER_CONFLICT',
    ) ||
    (await needsEveryHold(runtime, tx, intent))
  );
}

/** The states in which nobody has decided what becomes of a hold that Fixora did not free. */
const HOLD_UNDECIDED: ReadonlySet<string> = new Set([
  'AUTHORIZED',
  'CAPTURE_PENDING',
  'AUTH_FAILED',
]);

/**
 * Whether this item tells of a hold that Fixora did not free (`HOLD_NOT_RELEASED`, G-COM-004-1) while the
 * case is undecided. Work may be owed, it is told once, and nothing else shows it for certain, so it stays
 * until the payment was charged or the hold was freed: also while a charge waits, also once the hold is
 * older than the provider keeps one, and also when the payment ended without a charge, because none of
 * these decides what is owed. While a release waits, the last item about that request stays by the rules
 * above. This item may name no request, so the rule goes by its kind. Read under the payment's lock.
 */
export async function isUndecidedHold(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
  item: ReconciliationItem,
): Promise<boolean> {
  if (item.kind !== 'HOLD_NOT_RELEASED') return false;
  const locked = await runtime.payments.lockPayment(tx, payment.id);
  return locked !== undefined && HOLD_UNDECIDED.has(locked.state);
}

/**
 * G-COM-005-24: a payment that ended without a charge, and something said since that its hold was charged
 * after all. No other card of the job is held or charged then, no command moves this payment, and the money
 * may be gone, so its last open item stays, whatever it is about. An item about the customer record does not
 * tell of that money, so it never lets the last one that does be closed; and where only it is left (closed by an
 * older version of the server), it stays too, until a read at the provider opens an item of its own. Read under
 * the payment's lock.
 */
export async function isLastSignOfEndedCharge(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
  item: ReconciliationItem,
): Promise<boolean> {
  // an ended payment stays ended, so only its own closings wait for each other
  if (payment.state !== 'AUTH_FAILED') return false;
  const locked = await runtime.payments.lockPayment(tx, payment.id);
  if (locked?.state !== 'AUTH_FAILED' || !(await isEverSaidCharged(runtime, tx, locked)))
    return false;
  const items = await listMoneyItems(runtime, tx, payment.id);
  return !items.some((other) => other.status === 'OPEN' && other.id !== item.id);
}
