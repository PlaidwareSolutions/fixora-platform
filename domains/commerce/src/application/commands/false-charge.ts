import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type ClosedCallRead,
  listOwnAnswers,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  Payment,
  ProviderCallIntent,
  RecordedChargeJob,
} from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_NOT_APPLICABLE } from '../../domain/errors/commerce-application-errors.js';
import { isCaptureAttempt, releaseSaidCharged } from './capture-attempts.js';
import { isEverSaidCharged } from './ended-payments.js';
import { type JobEnd, chargeTookNothing, readReleaseStanding } from './hold-release.js';
import {
  chargedFeeRule,
  isHoldReportedCharged,
  isNumberOfOtherCharge,
  holdInDoubt,
  holdReadForGone,
  namedHolds,
  providerReadStanding,
  reportDisagreesWithRead,
} from './provider-record.js';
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
 * was charged, and the second person takes that charge into the record (`confirmHoldChargedByTwo`).
 *
 * And for every other request whose payment waits, when the provider's record and what it said before do not fit
 * together (`readNeedsTwo`): a hold that Fixora asked to free, one made for another amount than asked, and the
 * hold of a charge. Without such a doubt one person confirms the read, as before.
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
 * Whether the hold of a payment was said to be charged, while Fixora never charged it: every request to charge
 * it certainly took nothing, and no request of the hold is unclear. The job may have ended, or go on
 * (G-COM-005-24): no command charges such a hold, so either way the provider's record and two people settle it.
 */
export async function isHeldSaidCharged(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment | undefined,
): Promise<boolean> {
  if (payment?.state !== 'AUTHORIZED' && payment?.state !== 'CAPTURE_PENDING') return false;
  if (!(await isEverSaidCharged(runtime, tx, payment))) return false;
  for (const intent of await runtime.intents.listIntentsForPayment(tx, payment.id)) {
    if (isCaptureAttempt(intent) && !(await chargeTookNothing(tx, intent))) return false;
  }
  return !(await readReleaseStanding(runtime, tx, payment)).earlierRequestUndecided;
}

/** Whether anything ever said that a hold was charged that Fixora asked to free, and is waiting for. */
export async function isSaidChargedWhileFreed(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<boolean> {
  const payment = await runtime.payments.loadPayment(tx, paymentId);
  return payment?.state === 'VOID_PENDING' && (await isEverSaidCharged(runtime, tx, payment));
}

/**
 * Whether what this read shows needs a second person, while the payment waits for the request. For every one:
 * the hold is gone although something said that it was charged. For a charge, and a hold that Fixora asked to
 * free, also: a charge that an answer or a report contradicts, and one of another amount than asked. And every
 * charge of a hold that Fixora never recorded, one whose fee fits no try (G-COM-005-21), and every hold in doubt
 * (`holdInDoubt`). What was charged is a fact, so it is recorded, also while the job
 * goes on or was completed; what the company is paid is not decided by it (G-COM-005-16). One person's word would
 * set any of these doubts aside.
 */
export async function readNeedsTwo(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment | undefined,
  intent: ProviderCallIntent,
  read: ClosedCallRead,
): Promise<boolean> {
  if (payment === undefined) return false;
  if (intent.providerOperation === 'releaseAuthorization') {
    return releaseReadNeedsTwo(runtime, tx, payment, intent, read);
  }
  if (isCaptureAttempt(intent)) {
    if (payment.state !== 'CAPTURE_PENDING') return false;
    if (read.finding === 'DECLINED') return isEverSaidCharged(runtime, tx, payment);
    if (read.ofHold === 'CHARGED') return true;
    const { fact, readAt } = read;
    if (fact === null) return false;
    const { provider } = payment;
    if (isOtherCharge(intent, fact)) return true;
    // its number had carried another request, so this one was never sent: whatever was charged, it was not by it
    if (await isNumberOfOtherCharge(runtime, tx, intent)) return fact.outcome === 'CONFIRMED';
    if (await reportDisagreesWithRead(runtime, tx, { provider, intent, fact, readAt })) return true;
    return (
      fact.outcome === 'CONFIRMED' &&
      (await chargedFeeRule(runtime, tx, intent, read.platformFee)) === undefined
    );
  }
  if (intent.providerOperation !== 'authorize' || payment.state !== 'AUTHORIZATION_PENDING') {
    return false;
  }
  if (read.ofHold === 'CHARGED') return true;
  if (read.finding !== 'DECLINED') return false;
  // G-COM-005-29: which of the provider's words is right is a judgement, so one person never makes it alone
  if ((await holdInDoubt(runtime, tx, intent)) !== undefined) return true;
  return isHoldReportedCharged(runtime, tx, intent);
}

/** Whether a read shows a charge of another amount than this request asked for, as asked under its number. */
export const isOtherCharge = (
  { amount }: Pick<ProviderCallIntent, 'amount'>,
  fact: ClosedCallRead['fact'],
): boolean =>
  fact?.outcome === 'CONFIRMED' &&
  (fact.amount?.amountMinor !== amount.amountMinor || fact.amount.currency !== amount.currency);

/**
 * Whether the charge that this read shows is not the one this request asked for: of another amount, or made by the
 * other request that its number had carried (G-COM-005-29). Whatever was charged then, also exactly this amount, two
 * people record it, without the fee that this request would have taken.
 */
export const isChargeOfOther = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: ClosedCallRead['fact'],
): Promise<boolean> =>
  isCaptureAttempt(intent) &&
  (isOtherCharge(intent, fact) ||
    (fact?.outcome === 'CONFIRMED' && (await isNumberOfOtherCharge(runtime, tx, intent))));

/**
 * What a recorded charge is for, by what became of the job. Never by Commerce's own items or decisions: the
 * work can be completed after a hold was kept, or staff decided to free it. `undefined`: nobody can tell.
 */
export function chargeJobOf(end: JobEnd): Exclude<RecordedChargeJob, 'OTHER_PAYMENT'> | undefined {
  if (end === 'UNKNOWN') return undefined;
  return end === 'RUNNING' || end === 'COMPLETED_FIRST' ? 'APPROVED_PRICE' : 'ENDED';
}

/**
 * What the charge is for that two people are about to record (G-COM-005-16). `OTHER_PAYMENT`: the payment had
 * ended, and another payment of the job stands; else what became of the job, which the caller asked before any
 * lock (`jobEndOf` reads another domain). The job may move on after that answer, or after the record: the
 * regular check asks again and corrects it (`correctChargeJobs`). A job that nobody can tell of is refused.
 */
export async function recordedChargeFor(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  end: JobEnd,
): Promise<RecordedChargeJob> {
  if (payment.state === 'AUTH_FAILED') {
    const others = await runtime.payments.listPaymentsForWorkOrder(tx, payment.workOrderId);
    const live = others.some(
      (other) => other.id !== payment.id && other.state !== 'AUTH_FAILED' && !other.besideLive,
    );
    if (live) return 'OTHER_PAYMENT';
  }
  const job = chargeJobOf(end);
  if (job === undefined) {
    throw new AppError(COMMERCE_RECONCILIATION_NOT_APPLICABLE, {
      details: { reason: 'JOB_UNKNOWN' },
    });
  }
  return job;
}

async function releaseReadNeedsTwo(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  release: ProviderCallIntent,
  read: ClosedCallRead,
): Promise<boolean> {
  if (payment.state !== 'VOID_PENDING') return false;
  if (read.ofHold === 'CHARGED') return true;
  if (read.finding === 'DECLINED') {
    return (
      (await releaseSaidCharged(runtime, tx, payment, release)) ||
      !(await readReleaseStanding(runtime, tx, payment)).chargeRuledOut
    );
  }
  const { fact, readAt } = read;
  if (fact === null) return false;
  return (
    (await listOwnAnswers(tx, release.operationId)).some((own) => own.state === 'SUCCEEDED') ||
    reportDisagreesWithRead(runtime, tx, {
      provider: payment.provider,
      intent: release,
      fact,
      readAt,
    })
  );
}

/** An ended payment, or one whose hold stands: a person may ask the provider what became of the hold. */
export const isReportToCheck = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment | undefined,
): Promise<boolean> =>
  (await isSaidChargedAfterTheEnd(runtime, tx, payment)) ||
  (await isHeldSaidCharged(runtime, tx, payment));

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
 * Whether a report or an answer said that some other hold than the payment's own was charged for one of its
 * requests. A read of the payment's hold says nothing about that one, so no confirmation sets it aside.
 */
export async function isOtherHoldSaidCharged(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  holds: readonly string[],
): Promise<boolean> {
  const other = (reference: string | null) => reference !== null && !holds.includes(reference);
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  for (const { operationId } of intents.filter(isCaptureAttempt)) {
    const answers = await listOwnAnswers(tx, operationId);
    if (answers.some((own) => own.state !== 'DECLINED' && other(own.providerReference)))
      return true;
  }
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'CAPTURE',
    operationIds: intents.map((intent) => intent.operationId),
    providerReference: null,
  });
  return reports.some((r) => r.outcome === 'CONFIRMED' && other(r.providerReference));
}

/**
 * Whether the server refuses to confirm what a read of this request showed, whoever confirms and whatever it is
 * read as again (G-COM-005-29): another hold was said to be charged for this payment, or the charged hold is that of
 * the other request that this number had carried, so nobody here knows whose card it was.
 */
export async function isNeverConfirmed(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  result: 'CHARGED' | 'FALSE',
): Promise<boolean> {
  if (result === 'CHARGED' && (await holdInDoubt(runtime, tx, intent)) === 'NUMBER_USED')
    return true;
  const holds = await holdsOfPayment(runtime, tx, payment, intent);
  return isOtherHoldSaidCharged(runtime, tx, payment, holds);
}

/**
 * Whether this read says that the hold was not charged although a charge of it was disputed. Only a charge can be
 * disputed, so nobody confirms this read, but a new one may show the charge.
 */
export async function isDisputedChargeDenied(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  result: 'CHARGED' | 'FALSE',
): Promise<boolean> {
  return (
    result === 'FALSE' &&
    (await runtime.providerEvents.isDisputedCharge(tx, {
      provider: payment.provider,
      references: await holdsOfPayment(runtime, tx, payment, intent),
    }))
  );
}

/**
 * The hold that a person may ask about for this request for a card hold: the wrong or doubtful hold of a payment that
 * waits, or the one hold of an ended payment, or of an ended job, that was said to be charged. With two of them "gone" would say
 * nothing about the other, so nobody can ask.
 */
export async function holdToReadOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<string | undefined> {
  const wrong = await holdReadForGone(runtime, tx, intent);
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
