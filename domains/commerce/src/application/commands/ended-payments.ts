import type { Transaction } from '@fixora/platform-database';
import { readPaymentCallStanding } from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent } from '../../domain/aggregates/model.js';
import { isHoldLapsed } from '../../domain/state-machines/payment-operations.js';
import {
  isCaptureAttempt,
  isChargeReported,
  isHoldShownCharged,
  isReplacedHoldRelease,
  itemsAbout,
} from './capture-attempts.js';
import { isGivenBack } from './given-back.js';
import { isHoldReportedCharged, isOwnHoldSaidChargedByOther } from './provider-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * A payment whose hold ended before it was charged (G-COM-005-14), and what such a payment, or one that
 * ended after a wrong hold (G-COM-005-15), still means for the next payment of the same job: once
 * anything says that its hold was charged after all, no other card is held or charged (G-COM-005-24).
 */
type Records = Pick<
  CommerceRuntime,
  'payments' | 'intents' | 'providerEvents' | 'reconciliation' | 'keptHolds'
>;

/**
 * Whether anything ever said that the hold of this payment was charged: an answer, a report, the
 * provider's record, or a dispute of it, because only a charge can be disputed. Once two people found at the
 * provider that such a report is false, only what came after their read counts, and a dispute always
 * (`confirmFalseCharge`, FIX-COM-005 box 4).
 */
export async function isEverSaidCharged(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  for (const intent of intents) {
    if (await isHoldReportedCharged(runtime, tx, intent)) return true;
  }
  const since = await runtime.keptHolds.falseChargeReadAt(tx, payment.id);
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  // a hold that Fixora never recorded: only its request was read
  if (authorizations.length === 0) return isHoldShownCharged(runtime, tx, payment.id, since);
  const attempts = intents.filter(isCaptureAttempt);
  const holds = authorizations.map((hold) => hold.providerReference);
  if (await isOwnHoldSaidChargedByOther(runtime, tx, attempts, holds, since)) return true;
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  const about = await itemsAbout(runtime, tx, attempts, items);
  return isChargeReported(runtime, tx, payment, authorizations, attempts, about, since);
}

/**
 * ADR-0023 RH-14: whether a new hold took the place of an earlier one of this payment, and anything ever said
 * that a hold of the payment was charged. The new one is not charged then: a person decides.
 */
export async function isReplacedHoldInDoubt(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  return intents.some(isReplacedHoldRelease) && isEverSaidCharged(runtime, tx, payment);
}

/**
 * Whether an ended payment of the same job may have been charged after all, or was recorded as charged beside
 * this one and is not given back in full yet (G-COM-005-16). Each is locked first. A
 * report that names its request, or only a hold Fixora knows, locks it too before it is committed, and so
 * does a dispute that names that hold: it is seen here, or comes after the caller. Only a dispute of a payment
 * that waits for its hold, or for its release, locks nothing.
 */
export async function isEndedPaymentCharged(
  runtime: Records,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'workOrderId'>,
): Promise<boolean> {
  for (const other of await runtime.payments.listPaymentsForWorkOrder(tx, payment.workOrderId)) {
    if (other.id === payment.id || !(other.besideLive || other.state === 'AUTH_FAILED')) continue;
    const locked = await runtime.payments.lockPayment(tx, other.id);
    if (locked?.state === 'AUTH_FAILED') {
      if (await isEverSaidCharged(runtime, tx, locked)) return true;
    } else if (locked === undefined || !(await isGivenBack(runtime, tx, locked))) return true;
  }
  return false;
}

/**
 * Whether no charge of the payment was ever sent and its hold is older than the provider keeps one. There
 * is no call to ask the provider about, so Fixora's own records decide: the call of a request is recorded
 * before it is sent. Under the locks of the requests' item and of the payment.
 */
export async function neverChargedAndLapsed(
  runtime: Records & Pick<CommerceRuntime, 'clock'>,
  tx: Transaction,
  payment: Payment,
  attempts: readonly ProviderCallIntent[],
): Promise<boolean> {
  if (payment.state !== 'CAPTURE_PENDING' || attempts.length === 0) return false;
  for (const attempt of attempts) {
    if (attempt.resolution !== 'RECONCILIATION') return false;
    if ((await readPaymentCallStanding(tx, attempt.operationId)) !== undefined) return false;
  }
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  return (
    isHoldLapsed(authorizations, runtime.clock()) &&
    !(await isEverSaidCharged(runtime, tx, payment))
  );
}
