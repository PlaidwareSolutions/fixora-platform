import type { Transaction } from '@fixora/platform-database';
import { readPaymentCallStanding } from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent } from '../../domain/aggregates/model.js';
import { isCaptureAttempt } from './capture-attempts.js';
import { isEverSaidCharged } from './ended-payments.js';
import { chargeTookNothing, readReleaseStanding } from './hold-release.js';
import { KEPT_HOLD_ITEM } from './kept-hold-end.js';
import { namedHolds, providerReadStanding, wrongHoldReference } from './provider-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * A report that the hold of an ended payment was charged, and that is false (FIX-COM-005 box 4). Such a
 * report refuses every new card of the job for good, because the money may be gone. The way out needs the
 * provider's own record and two people: one asks for a `READ` that is newer than the last report and shows
 * the hold gone, and another one confirms it (`confirmFalseCharge`). A dispute is never set aside: only a
 * charge can be disputed.
 *
 * The same for the kept hold of an ended job, which no command can move once it was reported as charged
 * (decision of 2026-12-28 under the part-owner's standing instruction). There the read has three results: the
 * hold is gone, or still on the card, so the report is false and staff decide about the hold as before; or it
 * was charged, and the second person takes that charge into the record (`confirmKeptHoldCharged`).
 */

/** Whether the payment ended without a charge and something said since that its hold was charged. */
export async function isSaidChargedAfterTheEnd(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment | undefined,
): Promise<boolean> {
  return payment?.state === 'AUTH_FAILED' && (await isEverSaidCharged(runtime, tx, payment));
}

/**
 * Whether the hold of an ended job, on which nobody can decide any more, was said to be charged, while Fixora
 * never charged it: every request to charge it certainly took nothing, and no request of the hold is unclear.
 */
export async function isKeptHoldSaidCharged(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment | undefined,
): Promise<boolean> {
  if (payment?.state !== 'AUTHORIZED' && payment?.state !== 'CAPTURE_PENDING') return false;
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  if (!items.some((item) => item.kind === KEPT_HOLD_ITEM && item.status === 'OPEN')) return false;
  if (!(await isEverSaidCharged(runtime, tx, payment))) return false;
  for (const intent of await runtime.intents.listIntentsForPayment(tx, payment.id)) {
    if (isCaptureAttempt(intent) && !(await chargeTookNothing(tx, intent))) return false;
  }
  return !(await readReleaseStanding(runtime, tx, payment)).earlierRequestUndecided;
}

/** Either case: a person may ask the provider what became of the hold. */
export const isReportToCheck = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment | undefined,
): Promise<boolean> =>
  (await isSaidChargedAfterTheEnd(runtime, tx, payment)) ||
  (await isKeptHoldSaidCharged(runtime, tx, payment));

/**
 * Every hold of the payment that Fixora knows by the provider's reference: the recorded ones, or, when it
 * recorded none, those the answers and reports of its request name.
 */
export async function holdsOfPayment(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
): Promise<readonly string[]> {
  const recorded = (await runtime.payments.listAuthorizations(tx, payment.id)).flatMap((a) =>
    a.providerReference === null ? [] : [a.providerReference],
  );
  const named = recorded.length > 0 ? recorded : await namedHolds(runtime, tx, payment, intent);
  return Object.freeze([...new Set(named)]);
}

/**
 * The hold that a person may ask about for this request for a card hold: the wrong hold of a payment that
 * waits, or the one hold of an ended payment, or of an ended job, that was said to be charged. With two of them "gone" would say
 * nothing about the other, so nobody can ask.
 */
export async function holdToReadOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<string | undefined> {
  const wrong = await wrongHoldReference(runtime, tx, intent);
  if (wrong !== undefined || intent.providerOperation !== 'authorize') return wrong;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined || !(await isReportToCheck(runtime, tx, payment))) {
    return undefined;
  }
  const holds = await holdsOfPayment(runtime, tx, payment, intent);
  return holds.length === 1 ? holds[0] : undefined;
}

/** `providerReadStanding`, and the same for a hold that was said to be charged and whose payment is stuck. */
export async function readStandingOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<'ASK' | 'ANSWER_EXPECTED' | 'NO'> {
  const standing = await providerReadStanding(runtime, tx, intent);
  if (standing !== 'NO' || intent.providerOperation !== 'authorize') return standing;
  if ((await holdToReadOf(runtime, tx, intent)) === undefined) return 'NO';
  const call = await readPaymentCallStanding(tx, intent.operationId);
  if (call === undefined) return 'NO';
  return call.answerExpected ? 'ANSWER_EXPECTED' : 'ASK';
}
