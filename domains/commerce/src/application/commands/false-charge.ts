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
  ReconciliationItem,
  RecordedChargeJob,
} from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_NOT_APPLICABLE } from '../../domain/errors/commerce-application-errors.js';
import { PAYMENT_STATES_CHARGED } from '../../domain/value-objects/vocabulary.js';
import {
  conflictsAbout,
  isCaptureAttempt,
  isReplacedHoldRelease,
  itemsAbout,
} from './capture-attempts.js';
import { requestInTheWay } from './earlier-requests.js';
import { isEverSaidCharged, isHoldEverSaidCharged } from './ended-payments.js';
import {
  type JobEnd,
  RELEASE_COMMAND,
  chargeTookNothing,
  readReleaseStanding,
} from './hold-release.js';
import { type PaymentHold, holdsOf, makesHold, referencesOf, releaseSaidCharged } from './holds.js';
import {
  chargedFeeRule,
  isHoldReportedCharged,
  isNumberOfOtherCharge,
  holdInDoubt,
  holdReadForGone,
  providerReadStanding,
  reportDisagreesWithRead,
  pendingHoldReference,
  wrongHoldReference,
} from './provider-record.js';
import { KEPT_HOLD_ITEM } from './kept-hold-end.js';
import type { CommerceRuntime } from './runtime.js';
import { severalHoldsOf, severalHoldsStanding, unsettledHoldsOf } from './several-holds.js';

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
 * Whether the payment waits for this request for a card hold, which made a hold that Fixora never recorded: the
 * first one, or one in place of an earlier one for another amount than asked (ADR-0023 RH-14), or that was
 * answered with "pending" (G-COM-005-44).
 */
export async function waitsForWrongHold(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (intent.providerOperation === 'authorize') return payment.state === 'AUTHORIZATION_PENDING';
  return (
    intent.providerOperation === 'replaceAuthorization' &&
    ((await wrongHoldReference(runtime, tx, intent)) !== undefined ||
      (await pendingHoldReference(runtime, tx, intent)) !== undefined)
  );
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
    const { fact, readOrder } = read;
    if (fact === null) return false;
    const { provider } = payment;
    if (isOtherCharge(intent, fact)) return true;
    // its number had carried another request, so this one was never sent: whatever was charged, it was not by it
    if (await isNumberOfOtherCharge(runtime, tx, intent)) return fact.outcome === 'CONFIRMED';
    if (await reportDisagreesWithRead(runtime, tx, { provider, intent, fact, readOrder }))
      return true;
    return (
      fact.outcome === 'CONFIRMED' &&
      (await chargedFeeRule(runtime, tx, intent, read.platformFee)) === undefined
    );
  }
  // one of several holds of one request: whatever it shows, two people settle each (RH-16). A second charge beside
  // a recorded one is not taken into the record
  if ((await severalHoldsOf(runtime, tx, payment, intent)).length > 0) {
    if (read.ofHold === 'CHARGED') return !PAYMENT_STATES_CHARGED.includes(payment.state);
    return read.finding === 'DECLINED';
  }
  if (!(await waitsForWrongHold(runtime, tx, payment, intent))) return false;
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
  const { fact, readOrder } = read;
  if (fact === null) return false;
  // it was answered with "pending", so nothing but this read says that the hold was charged (G-COM-005-44)
  if (release.resolution === null) return true;
  return (
    (await listOwnAnswers(tx, release.operationId)).some((own) => own.state === 'SUCCEEDED') ||
    reportDisagreesWithRead(runtime, tx, {
      provider: payment.provider,
      intent: release,
      fact,
      readOrder,
    })
  );
}

/** Whether a person may ask the provider what became of a hold of this payment, or something said it was charged. */
export const isReportToCheck = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment | undefined,
): Promise<boolean> =>
  (await isSaidChargedAfterTheEnd(runtime, tx, payment)) ||
  (await isHeldSaidCharged(runtime, tx, payment)) ||
  (await holdsToCheck(runtime, tx, payment)).length > 0;

/**
 * The holds of the payment that something says were charged, and that a person may ask the provider about, each by
 * itself (ADR-0023 RH-14):
 *
 * - of a payment that ended without a charge;
 * - of one that was never charged (`isHeldSaidCharged`); beside a charge that waits, also the hold that the charge
 *   was not asked on, once no answer to a charge is awaited any more;
 * - of one whose hold is being freed: another hold than that one, which has a way of its own;
 * - of one that was charged: another hold than the charged one, and only what names that other hold.
 */
export async function holdsToCheck(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment | undefined,
): Promise<readonly PaymentHold[]> {
  if (payment === undefined || payment.state === 'AUTHORIZATION_PENDING') return [];
  const { state } = payment;
  const captured = PAYMENT_STATES_CHARGED.includes(state);
  const holds = await holdsOf(runtime, tx, payment);
  if ((captured || state === 'VOID_PENDING') && holds.length < 2) return [];
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const attempts = intents.filter(isCaptureAttempt);
  const waits = state === 'AUTHORIZED' || state === 'CAPTURE_PENDING';
  if (waits || state === 'VOID_PENDING') {
    const open = (intent: ProviderCallIntent) =>
      intent.resolution === null &&
      (isCaptureAttempt(intent) || intent.command === RELEASE_COMMAND);
    if (intents.some(open)) return [];
  }
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  const about = await itemsAbout(runtime, tx, attempts, items);
  const said = {
    attempts,
    conflicts: await conflictsAbout(runtime, tx, attempts, about),
    namedOnly: captured,
  };
  const charges = captured ? await runtime.payments.listCaptures(tx, payment.id) : [];
  const found: PaymentHold[] = [];
  for (const hold of holds) {
    if (charges.some((charge) => charge.providerReference === hold.reference)) continue;
    const freed = hold.requests.some(
      (r) => r.command === RELEASE_COMMAND && r.withdrawnAt === null,
    );
    if (state === 'VOID_PENDING' && freed) continue;
    if (waits && !(await isUnchargedByFixora(tx, hold))) continue;
    if (waits && (await isAnotherRequestUndecided(runtime, tx, intents, hold))) continue;
    if (await isHoldEverSaidCharged(runtime, tx, payment, hold, holds, said)) found.push(hold);
  }
  return Object.freeze(found);
}

/**
 * Of a payment with several holds, those that something says were charged, without the one that its recorded
 * charge was taken on. Unlike `holdsToCheck`, also while nobody may ask the provider yet: for as long as this
 * lasts, the payment keeps an open item about each of them (ADR-0023 RH-14).
 */
export async function holdsSaidCharged(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<readonly PaymentHold[]> {
  const holds = await holdsOf(runtime, tx, payment);
  if (holds.length < 2) return [];
  const captured = PAYMENT_STATES_CHARGED.includes(payment.state);
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const attempts = intents.filter(isCaptureAttempt);
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  const about = await itemsAbout(runtime, tx, attempts, items);
  const conflicts = await conflictsAbout(runtime, tx, attempts, about);
  const charges = await runtime.payments.listCaptures(tx, payment.id);
  const found: PaymentHold[] = [];
  for (const hold of holds) {
    if (charges.some((charge) => charge.providerReference === hold.reference)) continue;
    const said = { attempts, conflicts, namedOnly: captured };
    if (await isHoldEverSaidCharged(runtime, tx, payment, hold, holds, said)) found.push(hold);
  }
  return Object.freeze(found);
}

/** The open items about this hold's own requests, without that of a kept hold, which is another decision. */
export async function openItemsAboutHold(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  hold: PaymentHold,
): Promise<readonly ReconciliationItem[]> {
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id);
  return (await itemsAbout(runtime, tx, hold.requests, items)).filter(
    (item) => item.status === 'OPEN' && item.kind !== KEPT_HOLD_ITEM,
  );
}

/**
 * Whether this is the last open item about one of several holds that something says was charged. It stays until
 * two people settled that: nothing else would show a charge that Fixora cannot record. Read under the payment's
 * lock.
 */
export async function isLastSignOfChargedHold(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  item: ReconciliationItem,
): Promise<boolean> {
  if ((await holdsOf(runtime, tx, payment)).length < 2) return false;
  const locked = await runtime.payments.lockPayment(tx, payment.id);
  if (locked === undefined) return false;
  for (const hold of await holdsSaidCharged(runtime, tx, locked)) {
    const open = await openItemsAboutHold(runtime, tx, locked, hold);
    if (open.length === 1 && open[0]?.id === item.id) return true;
  }
  return false;
}

/** Every request to charge this hold certainly took nothing. */
async function isUnchargedByFixora(tx: Transaction, hold: PaymentHold): Promise<boolean> {
  for (const request of hold.requests.filter(isCaptureAttempt)) {
    if (!(await chargeTookNothing(tx, request))) return false;
  }
  return true;
}

/** The request that made the hold is not in the way: the read of that very hold is what settles it. */
async function isAnotherRequestUndecided(
  runtime: CommerceRuntime,
  tx: Transaction,
  intents: readonly ProviderCallIntent[],
  hold: PaymentHold,
): Promise<boolean> {
  for (const intent of intents) {
    if (!makesHold(intent) && intent.providerOperation !== 'adjustAuthorization') continue;
    if (hold.madeBy.some((request) => request.operationId === intent.operationId)) continue;
    if ((await requestInTheWay(runtime, tx, intent)) !== undefined) return true;
  }
  return false;
}

/** The one hold that this request made, or was sent to charge or to free; `undefined` when it made two. */
export function holdOfRequest(
  holds: readonly PaymentHold[],
  intent: Pick<ProviderCallIntent, 'operationId'>,
): PaymentHold | undefined {
  const about = holds.filter((h) => h.requests.some((r) => r.operationId === intent.operationId));
  return about.length === 1 ? about[0] : undefined;
}

/** The hold that this request made, while a person may ask the provider whether it was charged. */
export async function holdToCheckOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment | undefined,
  intent: ProviderCallIntent,
): Promise<PaymentHold | undefined> {
  if (payment === undefined || !makesHold(intent)) return undefined;
  const made = holdOfRequest(await holdsOf(runtime, tx, payment), intent);
  if (made === undefined) return undefined;
  const holds = await holdsToCheck(runtime, tx, payment);
  return holds.find((hold) => hold.reference === made.reference);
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
  const holds = await holdsOf(runtime, tx, payment);
  return isOtherHoldSaidCharged(runtime, tx, payment, referencesOf(holds));
}

/**
 * Whether this read says that the hold was not charged although a charge of that very hold was disputed. Only a
 * charge can be disputed, so nobody confirms this read, but a new one may show the charge. A dispute about another
 * hold of the payment says nothing about this one (ADR-0023 RH-14).
 */
export async function isDisputedChargeDenied(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  result: 'CHARGED' | 'FALSE',
  /** The hold that the read was about, when the request made more than one. */
  of: string | null = null,
): Promise<boolean> {
  if (result !== 'FALSE') return false;
  const reference =
    of ?? holdOfRequest(await holdsOf(runtime, tx, payment), intent)?.reference ?? null;
  return (
    reference !== null &&
    runtime.providerEvents.isDisputedCharge(tx, {
      provider: payment.provider,
      references: [reference],
    })
  );
}

/**
 * The hold that a person may ask about for this request for a card hold: the wrong or doubtful hold of a payment
 * that waits, or the one hold that it made and that was said to be charged. When it made two, the next one that
 * nobody settled (`several-holds.ts`).
 */
export async function holdToReadOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<string | undefined> {
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if ((await severalHoldsOf(runtime, tx, payment, intent)).length > 0) {
    return (await unsettledHoldsOf(runtime, tx, payment, intent))[0]?.reference ?? undefined;
  }
  const wrong = await holdReadForGone(runtime, tx, intent);
  if (wrong !== undefined || !makesHold(intent)) return wrong;
  const pending = await pendingHoldReference(runtime, tx, intent);
  if (pending !== undefined) return pending;
  return (await holdToCheckOf(runtime, tx, payment, intent))?.reference ?? undefined;
}

/** `providerReadStanding`, and the same for a hold that was said to be charged and whose payment is stuck. */
export async function readStandingOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<'ASK' | 'ANSWER_EXPECTED' | 'NO'> {
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if ((await severalHoldsOf(runtime, tx, payment, intent)).length > 0) {
    return severalHoldsStanding(runtime, tx, payment, intent);
  }
  const standing = await providerReadStanding(runtime, tx, intent);
  if (standing !== 'NO' || !makesHold(intent)) return standing;
  const hold = await holdToCheckOf(runtime, tx, payment, intent);
  if (hold === undefined) return 'NO';
  if (hold.reference === null) return 'NO';
  const call = await readPaymentCallStanding(tx, intent.operationId);
  if (call === undefined) return 'NO';
  // the provider is asked to free that very hold: its answer comes first
  const freeing = hold.requests.some((r) => isReplacedHoldRelease(r) && r.resolution === null);
  return call.answerExpected || freeing ? 'ANSWER_EXPECTED' : 'ASK';
}
