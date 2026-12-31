import { type Money, applyRate } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  type EventOrder,
  type PaymentCallStanding,
  type PaymentProviderFact,
  latestClosedCallRead,
  listOwnAnswers,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  Payment,
  ProviderCallIntent,
  ReconciliationItem,
  Refund,
} from '../../domain/aggregates/model.js';
import { isCaptureAttempt, isReplacedHoldRelease, itemsAbout } from './capture-attempts.js';
import {
  holdSubjectOf,
  holdsOf,
  isHoldShownCharged,
  makesHold,
  namedHolds,
  referencesOf,
  reportsCountFrom,
} from './holds.js';
import { isRecordedRefundSaidFailed } from './refund-failed.js';
import { readRefundRecord } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * A refund the provider paid, or a charge it made, although Fixora's request ended without a result:
 * when a person may ask the provider's own record about it, and what stops them confirming what it
 * shows. The read itself runs in `advance.ts`, the confirmation in `reconcile.ts`.
 *
 * - A refund whose request was closed (G-COM-005-13; ADR-0019 PC-5, second amendment of 2026-12-24).
 * - A charge that was declined, sent more than once, or never answered (G-COM-005-12; the third
 *   amendment). The hold it was asked on is read: it can be charged once only, so it answers for the
 *   payment, and the last request that was sent stands for every one before it.
 * - A hold the provider made for another amount than asked (G-COM-005-15; the fourth amendment). It is
 *   read only to see that it is gone; then a person may end the payment, and a card is entered again. The same
 *   for a new hold in place of an earlier one (ADR-0023 RH-14): the payment then stays on the earlier one, and
 *   the homeowner may ask for a new hold again.
 * - A hold whose answer and report disagree, or whose request number already carried another request
 *   (G-COM-005-29). It is read in the same way, and always confirmed by a second person.
 * - The hold of an ended job whose release the provider refused (G-COM-004-1). It is read to see that it is
 *   gone, because it lapsed or somebody cancelled it at the provider, or that exactly the held amount was
 *   charged (FIX-COM-005 box 4); then a person records that.
 * - The hold of an ended payment that was said to be charged: `false-charge.ts`.
 * - A refund that the provider answered with "pending" and never reported on (G-COM-002-16). Its request is still
 *   open. It is read by the provider's own reference from that answer.
 * - A raise in the same position, or whose answer was lost. The hold is read: when it names this raise and keeps
 *   exactly its amount, the raise was made.
 * - A hold, a charge or a release in the same position (G-COM-005-44). Each is read by the hold itself, and what
 *   the answer means goes by the request: a hold that stands was made, says nothing about a charge that may still
 *   come, and was not freed.
 */

/** The open items that tell a person about money the provider shows as moved. */
export const AWAITS_PERSON: ReadonlySet<string> = new Set([
  'CONFIRMATION_REQUIRED',
  'PROVIDER_ANSWER_CONFLICT',
]);

const sameAmount = (a: Money, b: Money): boolean =>
  a.currency === b.currency && a.amountMinor === b.amountMinor;

async function refundOf(
  runtime: Pick<CommerceRuntime, 'payments'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<Refund | undefined> {
  if (intent.providerOperation !== 'refund') return undefined;
  const refunds = await runtime.payments.listRefunds(tx, intent.paymentId);
  return refunds.find((refund) => refund.id === intent.refundId);
}

interface SentCharge {
  readonly intent: ProviderCallIntent;
  readonly call: PaymentCallStanding;
}

/**
 * Every request to charge the payment, and the last of them that was ever sent. A second one is sent only
 * after the first had answered, so the order is that of the call records (the database's clock), not that
 * of when the requests were made (a server's).
 */
async function chargesOf(
  runtime: Pick<CommerceRuntime, 'intents'>,
  tx: Transaction,
  paymentId: string,
): Promise<{
  readonly requests: readonly ProviderCallIntent[];
  readonly sent: readonly SentCharge[];
  readonly last: SentCharge | undefined;
}> {
  const intents = await runtime.intents.listIntentsForPayment(tx, paymentId);
  const requests = intents.filter(isCaptureAttempt);
  const sent: SentCharge[] = [];
  for (const intent of requests) {
    const call = await readPaymentCallStanding(tx, intent.operationId);
    if (call !== undefined) sent.push({ intent, call });
  }
  let last: SentCharge | undefined;
  for (const charge of sent) {
    if (last === undefined || charge.call.answerPossibleUntil > last.call.answerPossibleUntil) {
      last = charge;
    }
  }
  return { requests, sent, last };
}

/**
 * The charge's part of `providerReadStanding`: the payment still waits for its charge, this is the last
 * request that was sent, and no other one is open. One of its own that is open counts only while its
 * outcome is unknown, or was answered with "pending": an answer that settles it goes the ordinary way.
 */
async function chargeStanding(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<'ASK' | 'ANSWER_EXPECTED' | 'NO'> {
  if (intent.resolution === 'APPLIED') return 'NO';
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment?.state !== 'CAPTURE_PENDING') return 'NO';
  const { requests, sent, last } = await chargesOf(runtime, tx, payment.id);
  if (last?.intent.operationId !== intent.operationId) return 'NO';
  if (intent.resolution === null) {
    const recorded = await readPaymentCall(tx, intent.operationId);
    if (recorded?.status !== 'UNKNOWN' && recorded?.status !== 'PENDING') return 'NO';
  }
  const otherOpen = requests.some(
    (r) => r.operationId !== intent.operationId && r.resolution === null,
  );
  return otherOpen || sent.some((s) => s.call.answerExpected) ? 'ANSWER_EXPECTED' : 'ASK';
}

/**
 * The provider's reference of the hold this request got, when the provider made it for another amount
 * than asked and the payment still waits: by every answer of the call that was kept, by its reports, or
 * both. The request is closed, or open because its own answer was lost.
 * `undefined` for every other request, and when what is known is not one hold of another amount: a hold
 * without a reference, two different ones, or one that somewhere reads as exactly what was asked. A
 * person who saw one hold gone would then say nothing about the other. An answer that the request is
 * still pending names a hold too: that hold may yet be made.
 */
export async function wrongHoldReference(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<string | undefined> {
  if (!makesHold(intent) || intent.resolution === 'APPLIED') return undefined;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  // while a new hold is asked for, the payment stands on the earlier one (ADR-0023 RH-11)
  const waiting = intent.providerOperation === 'authorize' ? 'AUTHORIZATION_PENDING' : 'AUTHORIZED';
  if (payment?.state !== waiting) return undefined;
  const call = await readPaymentCall(tx, intent.operationId);
  if (intent.resolution === null && call?.status !== 'UNKNOWN') return undefined;
  // the number carried a request of another kind (G-COM-005-29): its answer names no hold of this one
  if (call !== undefined && call.operation !== intent.providerOperation) return undefined;
  const answered = call?.status === 'SUCCEEDED' && call.fact !== null ? [call.fact] : [];
  const reported = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: holdSubjectOf(intent),
    operationIds: [intent.operationId],
    providerReference: null,
  });
  const holds = [...answered, ...reported.filter((report) => report.outcome === 'CONFIRMED')];
  const held = holds[0]?.providerReference ?? null;
  if (held === null) return undefined;
  // one without an amount says nothing about how much is held, but it names a hold (G-COM-005-51)
  if (reported.some((r) => r.outcome !== 'DECLINED' && r.providerReference !== held)) {
    return undefined;
  }
  for (const own of await listOwnAnswers(tx, intent.operationId)) {
    if (own.state !== 'SUCCEEDED' && own.state !== 'PENDING') continue;
    if (own.providerReference !== held) return undefined;
    // a pending answer made no hold yet; a made one whose amount nobody kept is in the call's record,
    // unless it contradicts that record
    if (own.state === 'PENDING') continue;
    if (own.amount === null ? own.conflict : sameAmount(own.amount, intent.amount))
      return undefined;
  }
  const oneWrongHold = holds.every(
    ({ providerReference, amount }) =>
      providerReference === held && amount !== null && !sameAmount(amount, intent.amount),
  );
  return oneWrongHold ? held : undefined;
}

/**
 * Why nobody knows what became of the request for a first hold, although it was closed (G-COM-005-29): its
 * number had already carried another request (`NUMBER_USED`), or the provider's own words about it disagree
 * (`DISAGREE`). `undefined` for every other request, and once its payment does not wait any more. The items say
 * it, whoever closed them.
 */
export async function holdInDoubt(
  runtime: Pick<CommerceRuntime, 'payments' | 'reconciliation'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<'NUMBER_USED' | 'DISAGREE' | undefined> {
  if (intent.providerOperation !== 'authorize' || intent.resolution !== 'RECONCILIATION') {
    return undefined;
  }
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment?.state !== 'AUTHORIZATION_PENDING') return undefined;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, intent.operationId);
  if (items.some((item) => item.kind === 'PROVIDER_CALL_MISMATCH')) return 'NUMBER_USED';
  return items.some((item) => item.kind === 'PROVIDER_ANSWER_CONFLICT') ? 'DISAGREE' : undefined;
}

/** Whether the number of this charge had already carried another request (G-COM-005-29). */
export async function isNumberOfOtherCharge(
  runtime: Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (!isCaptureAttempt(intent) || intent.resolution !== 'RECONCILIATION') return false;
  const items = await runtime.reconciliation.listItemsOfOperation(tx, intent.operationId);
  return items.some((item) => item.kind === 'PROVIDER_CALL_MISMATCH');
}

/**
 * The hold that a person asks about for a request whose hold is in doubt (`holdInDoubt`): the only one that
 * every answer to it and every report about it names. `undefined` when none is named, when two are, because one
 * that is gone says nothing about the other, and when the number carried a request of another kind.
 */
async function doubtfulHoldReference(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents' | 'reconciliation' | 'intents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<string | undefined> {
  if ((await holdInDoubt(runtime, tx, intent)) === undefined) return undefined;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  const call = await readPaymentCall(tx, intent.operationId);
  if (payment === undefined || call?.operation !== 'authorize') return undefined;
  if (await isHoldUnnamed(runtime, tx, payment, intent)) return undefined;
  const holds = new Set(await namedHolds(runtime, tx, payment, intent));
  return holds.size === 1 ? [...holds][0] : undefined;
}

/**
 * Whether an answer or a report says that a hold of this request was made, or may yet be, without naming it. A
 * named one that is gone says nothing about that one.
 */
export async function isHoldUnnamed(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
): Promise<boolean> {
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'AUTHORIZATION',
    operationIds: [intent.operationId],
    providerReference: null,
  });
  if (reports.some((r) => r.outcome !== 'DECLINED' && r.providerReference === null)) return true;
  return (await listOwnAnswers(tx, intent.operationId)).some(
    (own) =>
      (own.state === 'SUCCEEDED' || own.state === 'PENDING') && own.providerReference === null,
  );
}

/**
 * Whether the other charge that the number of a charge had carried said that it charged this payment's own hold,
 * or named none (G-COM-005-29). No record of the payment shows it, only the saved answer. Two people who saw at
 * the provider that the hold was not charged set aside what was saved before: for the payment (`since`), or for
 * this request (`notTakenAt`).
 */
export async function isOwnHoldSaidChargedByOther(
  runtime: Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  intents: readonly ProviderCallIntent[],
  holds: readonly (string | null)[],
  since: EventOrder | null,
  /** Only a hold that it names. */
  namedOnly = false,
): Promise<boolean> {
  for (const intent of intents) {
    if (!(await isNumberOfOtherCharge(runtime, tx, intent))) continue;
    if ((await readPaymentCall(tx, intent.operationId))?.operation !== 'capture') continue;
    const said = (await listOwnAnswers(tx, intent.operationId)).some(
      ({ state, providerReference, savedOrder }) =>
        state === 'SUCCEEDED' &&
        (providerReference === null ? !namedOnly : holds.includes(providerReference)) &&
        (since === null || savedOrder >= since) &&
        (intent.notTakenOrder === null || savedOrder >= intent.notTakenOrder),
    );
    if (said) return true;
  }
  return false;
}

/**
 * Whether the other request that the number of this charge had carried may have moved money that this payment
 * does not show (G-COM-005-29). It may have been about another homeowner's hold, and nothing here says whose, so
 * the item that tells of it stays open when this payment is settled. Settled with it is only one that took
 * nothing by its own single answer, or that charged this payment's own hold when that charge is recorded. For a hold request it never
 * applies: there the hold itself, or the whole list under the number, was read.
 */
async function mayOtherRequestStand(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents' | 'reconciliation'>,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (!(await isNumberOfOtherCharge(runtime, tx, intent))) return false;
  const { operationId } = intent;
  const call = await readPaymentCall(tx, operationId);
  const standing = await readPaymentCallStanding(tx, operationId);
  if (call === undefined || standing === undefined) return false;
  const tookNone = standing.ownAnswer === 'DECLINED' || standing.ownAnswer === 'NOT_APPLIED';
  if (standing.attempts === 1 && tookNone) return false;
  if (call.operation !== 'capture') return true;
  // whatever it said it charged: the payment was settled as one that was not charged
  if ((await runtime.payments.listCaptures(tx, payment.id)).length === 0) return true;
  const holds = (await runtime.payments.listAuthorizations(tx, payment.id)).map(
    (hold) => hold.providerReference,
  );
  const isOwn = (reference: string | null) => reference !== null && holds.includes(reference);
  const answers = await listOwnAnswers(tx, operationId);
  if (answers.some((own) => own.state === 'SUCCEEDED' && isOwn(own.providerReference)))
    return false;
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'CAPTURE',
    operationIds: [operationId],
    providerReference: null,
  });
  return !reports.some((r) => r.outcome === 'CONFIRMED' && isOwn(r.providerReference));
}

/** Of the items that a settled case would close, those that go on telling of another request (above). */
export async function stillTellsOfOtherRequest(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents' | 'reconciliation' | 'intents'>,
  tx: Transaction,
  payment: Payment,
): Promise<ReadonlySet<string>> {
  const kept = new Set<string>();
  for (const intent of await runtime.intents.listIntentsForPayment(tx, payment.id)) {
    const told = (await runtime.reconciliation.listItemsOfOperation(tx, intent.operationId)).filter(
      (item) => item.kind === 'PROVIDER_CALL_MISMATCH' && item.status === 'OPEN',
    );
    if (told.length === 0 || !(await mayOtherRequestStand(runtime, tx, payment, intent))) continue;
    for (const { id } of told) kept.add(id);
  }
  return kept;
}

/**
 * The hold of a request that the provider answered with "pending" and never reported on, while the payment waits
 * for it (G-COM-005-44): the one that this answer names. `undefined` when anything named another one, because what
 * became of this hold would then say nothing about that one.
 */
export async function pendingHoldReference(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<string | undefined> {
  if (!makesHold(intent) || intent.resolution !== null) return undefined;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  const waiting = intent.providerOperation === 'authorize' ? 'AUTHORIZATION_PENDING' : 'AUTHORIZED';
  if (payment?.state !== waiting) return undefined;
  const call = await readPaymentCall(tx, intent.operationId);
  if (call?.status !== 'PENDING' || call.operation !== intent.providerOperation) return undefined;
  const reference = call.providerReference;
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: holdSubjectOf(intent),
    operationIds: [intent.operationId],
    providerReference: null,
  });
  const named = [...(await listOwnAnswers(tx, intent.operationId)), ...reports];
  return named.some((one) => one.providerReference !== null && one.providerReference !== reference)
    ? undefined
    : reference;
}

/** The one hold of a payment that waits and that is read to see that it is gone: the wrong one, or one in doubt. */
export const holdReadForGone = async (
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents' | 'reconciliation' | 'intents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<string | undefined> =>
  (await wrongHoldReference(runtime, tx, intent)) ??
  (await doubtfulHoldReference(runtime, tx, intent));

/**
 * `ASK`: a call was made for the request, it can answer no more, and nothing is recorded as paid or
 * charged. `ANSWER_EXPECTED`: the same, but an answer may still come. `NO`: any other request; the
 * ordinary rules apply.
 */
export async function providerReadStanding(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<'ASK' | 'ANSWER_EXPECTED' | 'NO'> {
  if (isCaptureAttempt(intent)) return chargeStanding(runtime, tx, intent);
  if (makesHold(intent)) {
    if (
      (await holdReadForGone(runtime, tx, intent)) === undefined &&
      (await pendingHoldReference(runtime, tx, intent)) === undefined
    ) {
      return 'NO';
    }
  } else if (intent.providerOperation === 'adjustAuthorization') {
    // while it is open its payment stays on the hold: a charge, a release and an end wait for it
    if (intent.resolution !== null) return 'NO';
    const recorded = await readPaymentCall(tx, intent.operationId);
    if (recorded?.status !== 'PENDING' && recorded?.status !== 'UNKNOWN') return 'NO';
  } else if (intent.providerOperation === 'releaseAuthorization') {
    // one that is open goes the ordinary way: it is asked about, or sent again. Not when it was answered with
    // "pending": nothing is sent again then
    const pending =
      intent.resolution === null &&
      (await readPaymentCall(tx, intent.operationId))?.status === 'PENDING';
    // for a replaced hold the payment waits for nothing, and no confirmed read of a closed request would move it
    if (
      isReplacedHoldRelease(intent) ? !pending : !pending && intent.resolution !== 'RECONCILIATION'
    ) {
      return 'NO';
    }
    const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
    if (payment?.state !== 'VOID_PENDING' && !isReplacedHoldRelease(intent)) return 'NO';
  } else {
    const refund = await refundOf(runtime, tx, intent);
    if (refund === undefined) return 'NO';
    if (refund.status === 'COMPLETED') {
      // G-COM-005-37: recorded as paid, and said to have failed since
      const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
      if (
        payment === undefined ||
        !(await isRecordedRefundSaidFailed(runtime, tx, payment, refund, intent))
      ) {
        return 'NO';
      }
    } else if (intent.resolution === null) {
      if ((await readPaymentCall(tx, intent.operationId))?.status !== 'PENDING') return 'NO';
    } else if (intent.resolution !== 'RECONCILIATION') return 'NO';
  }
  const call = await readPaymentCallStanding(tx, intent.operationId);
  if (call === undefined) return 'NO';
  return call.answerExpected ? 'ANSWER_EXPECTED' : 'ASK';
}

/**
 * Whether the request's step is already recorded: applied by an answer or a report, or confirmed by a
 * person after its request had been closed. A request keeps the resolution it was closed with, so the
 * refund or the charge itself says the second: only the last request that was sent can be confirmed
 * that way. News about such a request is compared, never applied.
 */
export async function isStepRecorded(
  runtime: Pick<CommerceRuntime, 'intents' | 'payments'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (intent.resolution === 'APPLIED') return true;
  if (isCaptureAttempt(intent) && intent.resolution === 'RECONCILIATION') {
    if ((await runtime.payments.listCaptures(tx, intent.paymentId)).length === 0) return false;
    const { last } = await chargesOf(runtime, tx, intent.paymentId);
    return last?.intent.operationId === intent.operationId;
  }
  return (await refundOf(runtime, tx, intent))?.status === 'COMPLETED';
}

/**
 * Whether the provider's own record shows this refund as paid, or the payment's hold as charged, while
 * Fixora has not recorded it. Until a person records it, nothing more of the payment is refunded and
 * the card is not asked again (`chargeReported`): the money may already have moved. A charge counts for
 * whatever amount, and so does a refund: two people confirm one of another amount (G-COM-005-17).
 */
export async function isShownDoneOnly(
  runtime: Pick<CommerceRuntime, 'intents' | 'payments' | 'keptHolds' | 'providerEvents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (isCaptureAttempt(intent)) {
    // the hold answers for every request to charge the payment
    const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
    if (payment?.state !== 'CAPTURE_PENDING') return false;
    return isHoldShownCharged(runtime, tx, payment);
  }
  if (intent.providerOperation !== 'refund') return false;
  if ((await readRefundRecord(runtime, tx, intent.operationId)).paid === null) return false;
  return !(await isStepRecorded(runtime, tx, intent));
}

/**
 * Whether this is the item that a read of a refund opened because the provider showed it as paid or as
 * still pending: every other `CONFIRMATION_REQUIRED` item is the one its request names.
 */
export const isPendingItem = (
  intent: Pick<ProviderCallIntent, 'providerOperation' | 'reconciliationItemId'>,
  item: Pick<ReconciliationItem, 'id' | 'kind'>,
): boolean =>
  intent.providerOperation === 'refund' &&
  item.kind === 'CONFIRMATION_REQUIRED' &&
  item.id !== intent.reconciliationItemId;

/**
 * Whether the item stays open because the refund may still be paid: the provider's record showed it as
 * pending, and no newer read shows that same refund as paid, for whatever amount, or as not paid. While
 * the item is open no other refund of the payment goes out, so closing it would let the homeowner get the
 * money twice. The way out is to read again: "paid" is confirmed, "not paid" lets the item be closed. The
 * caller holds the intent's lock.
 */
export async function mayStillBePaid(
  runtime: Pick<CommerceRuntime, 'intents' | 'payments' | 'providerEvents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
  item: Pick<ReconciliationItem, 'id' | 'kind'>,
): Promise<boolean> {
  if (!isPendingItem(intent, item) || (await isStepRecorded(runtime, tx, intent))) return false;
  return (await readRefundRecord(runtime, tx, intent.operationId)).mayStillBePaid;
}

/**
 * The fee rule by which a charge that a person confirms is split (G-COM-005-21). The hold shows that it was
 * charged, not by which request. When the provider's record names the platform fee it took, a request that was
 * sent and asked for the charged amount, with exactly that fee, is the one. A try for another amount may have
 * asked for the same fee by another rate, so its fee says nothing. Without a named fee, only when every request
 * that was sent asked for the same rate. `undefined` when nobody can say: the split between
 * Fixora and the contractor would be a guess. A request that was never sent carried no fee.
 */
export async function chargedFeeRule(
  runtime: Pick<CommerceRuntime, 'intents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
  taken: Money | null,
): Promise<ProviderCallIntent['feePolicy'] | undefined> {
  if (!isCaptureAttempt(intent)) return intent.feePolicy;
  const sent = (await chargesOf(runtime, tx, intent.paymentId)).sent.map((charge) => charge.intent);
  if (taken === null) {
    const rates = new Set(sent.map(({ feePolicy }) => feePolicy?.rate.bps ?? null));
    return rates.size > 1 ? undefined : intent.feePolicy;
  }
  const asked = ({ amount, feePolicy }: ProviderCallIntent): boolean =>
    feePolicy !== null &&
    amount.currency === taken.currency &&
    amount.amountMinor === intent.amount.amountMinor &&
    applyRate(amount, feePolicy.rate, 'down').amountMinor === taken.amountMinor;
  return [intent, ...sent].find(asked)?.feePolicy ?? undefined;
}

/**
 * Whether later news about a recorded step says exactly what the read did that a person confirmed. Once
 * the step is recorded nobody can ask again, so the latest read is that one.
 */
export async function repeatsConfirmedRead(
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: PaymentProviderFact,
): Promise<boolean> {
  const latest = await latestClosedCallRead(tx, intent.operationId);
  const read = latest?.otherRefund ?? latest?.fact;
  return (
    read?.outcome === 'CONFIRMED' &&
    fact.outcome === 'CONFIRMED' &&
    fact.providerReference === read.providerReference &&
    fact.amount?.amountMinor === read.amount?.amountMinor &&
    fact.amount?.currency === read.amount?.currency
  );
}

/**
 * Whether the provider's own answer to the call stands against what a read found: it said that the money
 * moved for another amount or under another reference. The latest answer may never have been compared,
 * and an alert about it may be closed, so the kept answers are read, not the alerts. An amount nobody
 * kept counts as another one when the answer contradicted what had settled the call.
 * An answer "declined" saved after the read began is not looked for, unlike such a report: a read starts
 * only when the call can answer no more.
 */
async function ownAnswerDisagrees(
  tx: Transaction,
  operationId: string,
  fact: PaymentProviderFact,
): Promise<boolean> {
  const otherReference = (reference: string | null) =>
    reference !== null && reference !== fact.providerReference;
  const otherAmount = (amount: PaymentProviderFact['amount']) =>
    amount?.amountMinor !== fact.amount?.amountMinor || amount?.currency !== fact.amount?.currency;
  for (const { state, conflict, providerReference, amount } of await listOwnAnswers(
    tx,
    operationId,
  )) {
    if (state !== 'SUCCEEDED' && state !== 'PENDING') continue;
    if (otherReference(providerReference)) return true;
    if (state === 'SUCCEEDED' && (amount === null ? conflict : otherAmount(amount))) return true;
  }
  // an answer saved before amounts were kept with it, when it settled the call
  const recorded = await readPaymentCall(tx, operationId);
  if (recorded?.status !== 'SUCCEEDED' || recorded.fact === null) return false;
  return otherReference(recorded.fact.providerReference) || otherAmount(recorded.fact.amount);
}

/**
 * Whether a report, or the call's own answer, stands against what a read found: the money reported as
 * not moved since that read began, or reported or answered as moved under another reference or for
 * another amount. An earlier report that it did not move is older news than the read. For a charge,
 * the reports about and the answers to every request to charge the payment count. For a release that ended
 * in a charge (FIX-COM-005 box 4) the same, and the release itself: a report of that charge names either one
 * of them or the hold only.
 */
export async function reportDisagreesWithRead(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: {
    readonly provider: string;
    readonly intent: ProviderCallIntent;
    readonly fact: PaymentProviderFact;
    readonly readOrder: EventOrder;
  },
): Promise<boolean> {
  const { fact, intent } = input;
  if (fact.providerReference === null) throw new Error('provider read: a finding names its object');
  const release = intent.providerOperation === 'releaseAuthorization';
  const aboutCharge = isCaptureAttempt(intent) || release;
  let subject: 'CAPTURE' | 'REFUND' | 'AUTHORIZATION_ADJUSTMENT' = 'REFUND';
  if (aboutCharge) subject = 'CAPTURE';
  else if (intent.providerOperation === 'adjustAuthorization') subject = 'AUTHORIZATION_ADJUSTMENT';
  const requests = [
    ...(aboutCharge ? (await chargesOf(runtime, tx, intent.paymentId)).requests : []),
    ...(isCaptureAttempt(intent) ? [] : [intent]),
  ];
  for (const { operationId } of requests) {
    if (await ownAnswerDisagrees(tx, operationId, fact)) return true;
  }
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: input.provider,
    subject,
    operationIds: requests.map((r) => r.operationId),
    providerReference: fact.providerReference,
  });
  return reports.some((report) => {
    if (report.outcome === 'DECLINED') return report.storedOrder >= input.readOrder;
    if (report.providerReference !== fact.providerReference) return true;
    // without an amount it says nothing else about this one
    if (report.outcome !== 'CONFIRMED') return false;
    return (
      report.amount?.amountMinor !== fact.amount?.amountMinor ||
      report.amount?.currency !== fact.amount?.currency
    );
  });
}

/**
 * The reports about a new hold in place of an earlier one that name only the hold. Without the key of its request
 * nobody can say that it is one, so the provider's report is taken as one of a first hold and joins no request.
 */
export const keylessReportsOfNewHold = async (
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  provider: string,
  intent: ProviderCallIntent,
  holdReference: string | null,
) =>
  intent.providerOperation === 'replaceAuthorization' && holdReference !== null
    ? runtime.providerEvents.listRequestReports(tx, {
        provider,
        subject: 'AUTHORIZATION',
        operationIds: [],
        providerReference: holdReference,
      })
    : [];

/**
 * Whether something was reported about the hold of this request that does not agree with a read which showed it as
 * made. One that names the request would have been applied if it agreed. One that names only the hold counts when
 * it came since that read began, unless it tells of exactly this hold: the read is newer than what came before.
 */
export async function isMadeHoldContradicted(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  input: {
    readonly provider: string;
    readonly intent: ProviderCallIntent;
    readonly holdReference: string;
    readonly readOrder: EventOrder;
  },
): Promise<boolean> {
  const { provider, intent, holdReference } = input;
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider,
    subject: holdSubjectOf(intent),
    operationIds: [intent.operationId],
    providerReference: holdReference,
  });
  if (reports.length > 0) return true;
  const keyless = await keylessReportsOfNewHold(runtime, tx, provider, intent, holdReference);
  return keyless.some(
    ({ outcome, amount, storedOrder }) =>
      storedOrder >= input.readOrder &&
      !(outcome === 'CONFIRMED' && amount !== null && sameAmount(amount, intent.amount)),
  );
}

/**
 * Whether the provider reported a hold for this request since the read that showed it gone began. The
 * read is then older news.
 */
export async function holdReportedSince(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  input: {
    readonly provider: string;
    readonly intent: ProviderCallIntent;
    readonly holdReference: string;
    readonly readOrder: EventOrder;
  },
): Promise<boolean> {
  const { provider, intent, holdReference } = input;
  const reports = [
    ...(await runtime.providerEvents.listRequestReports(tx, {
      provider,
      subject: holdSubjectOf(intent),
      operationIds: [intent.operationId],
      providerReference: holdReference,
    })),
    ...(await keylessReportsOfNewHold(runtime, tx, provider, intent, holdReference)),
  ];
  return reports.some(
    (report) => report.outcome === 'CONFIRMED' && report.storedOrder >= input.readOrder,
  );
}

/**
 * Whether the provider ever reported a charge of a hold that Fixora never recorded: the one this
 * request got, by every answer and report that names it. Fixora charges only a hold it recorded, so
 * such a charge was made outside it, and the money may be gone. The report counts whenever it came and
 * whatever a later read shows: a read says "cancelled" or nothing about a charge of another amount. Only once
 * the payment ended and two people found it to be false does it no longer count (`confirmFalseCharge`).
 * A dispute that names the hold says the same, because only a charge can be disputed (G-COM-005-27).
 */
export async function isHoldReportedCharged(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents' | 'keptHolds' | 'intents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (!makesHold(intent) || intent.resolution === 'APPLIED') return false;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) return false;
  const { provider } = payment;
  const holdReferences = await namedHolds(runtime, tx, payment, intent);
  // no second hold is known of: what is said is about the one that is recorded
  if (intent.providerOperation === 'replaceAuthorization' && holdReferences.length === 0) {
    return false;
  }
  const known = referencesOf(await holdsOf(runtime, tx, payment));
  const isReported = async (
    references: readonly string[],
    named: string | null = null,
  ): Promise<boolean> =>
    (await runtime.providerEvents.hasReportedCharge(tx, {
      paymentId: payment.id,
      provider,
      operationIds: [intent.operationId],
      holdReferences: references,
      otherHolds: known.filter((reference) => !references.includes(reference)),
      since: (await reportsCountFrom(runtime, tx, payment.id, [intent], named))?.order ?? null,
    })) || runtime.providerEvents.isDisputedCharge(tx, { provider, references });
  const distinct = [...new Set(holdReferences)];
  if (distinct.length < 2) return isReported(distinct);
  // each one was found to be charged or not by itself, and a charge that is recorded waits for nobody (RH-16)
  const charges = await runtime.payments.listCaptures(tx, payment.id);
  for (const reference of distinct) {
    if (charges.some((charge) => charge.providerReference === reference)) continue;
    if (await isReported([reference], reference)) return true;
  }
  return false;
}

/**
 * Every item about the request: the one it names, and those recorded for it later. For a charge, the
 * items about every request to charge the payment.
 */
export async function itemsAboutRequest(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<readonly ReconciliationItem[]> {
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(
    tx,
    intent.paymentId,
  );
  const requests = isCaptureAttempt(intent)
    ? (await chargesOf(runtime, tx, intent.paymentId)).requests
    : [intent];
  return itemsAbout(runtime, tx, requests, items);
}
