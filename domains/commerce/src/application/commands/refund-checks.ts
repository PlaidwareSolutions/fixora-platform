import { equals } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  type EventOrder,
  type KeptClosedCallRead,
  type RefundListAnswer,
  type RefundListItem,
  latestClosedCallRead,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  NewRefundCheck,
  Payment,
  ProviderCallIntent,
  Refund,
  RefundCheck,
  RefundsShown,
} from '../../domain/aggregates/model.js';
import { type Precondition, precondition } from '../../domain/state-machines/common.js';
import { refundedAmount } from '../../domain/state-machines/payment-operations.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { isCaptureAttempt, tookNothing } from './capture-attempts.js';
import { foundIn } from './refund-found.js';
import { type RefundsNow, isRefundCovered, refundsNotPaidOf } from './refund-cover.js';
import { foundRefundsEverFailed, showsRecordedFailed } from './refund-failed.js';
import { paidRefundOf } from './refund-paid.js';
import { wasRefundSaidPaid } from './refund-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * When a further refund of a payment may go out (FIX-COM-005 box 2; G-COM-005-13 point 5, G-COM-002-23). What
 * counts is a check: a staff member asks the provider about the earlier request and for every refund of the
 * payment. When an outcome was ever in doubt, another staff member than the one who checked asks for the new
 * refund. Code holds the rule of two people here, not the database.
 *
 * Checks can overlap. So one replaces another only if it BEGAN after the other was KEPT: whatever the
 * other saw, this one asked later.
 */

/** What a staff member's question about a closed refund brought: the request, and every refund. */
export interface RefundCheckInput {
  /** The database's clock, before the provider was asked for either. */
  readonly startedAt: Date;
  /** The order of that moment (G-COM-005-39). */
  readonly startedOrder: EventOrder;
  readonly listed: RefundListAnswer;
}

/** The refunds that took money at the provider, or still may. */
const mayHavePaid = (refunds: readonly RefundListItem[]) =>
  refunds.filter((r) => r.status !== 'DECLINED');

const isSame = (refund: Refund, shown: RefundListItem): boolean =>
  shown.status === 'SUCCEEDED' &&
  refund.providerReference === shown.providerReference &&
  refund.amount.currency === shown.amount.currency &&
  equals(refundedAmount(refund), shown.amount);

/**
 * The provider's list beside the refunds Fixora recorded as paid. `own` is the refund the read itself found
 * paid, which a person confirms next. A recorded refund that is not there is one too, unless it was recorded
 * while the provider was being asked: then the list says nothing about it.
 */
export function refundsShown(
  { startedAt, listed }: Pick<RefundCheckInput, 'startedAt' | 'listed'>,
  refunds: readonly Refund[],
  own: string | null,
): RefundsShown {
  if (!listed.complete) return 'NOT_WHOLE';
  const shown = mayHavePaid(listed.refunds);
  const recorded = refunds.filter((r) => r.status === 'COMPLETED');
  if (shown.some((one) => one.providerReference !== own && !recorded.some((r) => isSame(r, one)))) {
    return 'DIFFERENT';
  }
  const missing = recorded.filter((r) => !shown.some((one) => isSame(r, one)));
  if (missing.length === 0) return 'AS_RECORDED';
  return missing.some((r) => r.updatedAt < startedAt) ? 'DIFFERENT' : 'NOT_WHOLE';
}

/**
 * Keeps the check in the transaction that keeps the read. Only a person's question is one. `read` is
 * `undefined` when only the list was read. The caller holds the intent's lock; the payment is locked here,
 * as every report about a refund locks it.
 */
export async function keepRefundCheck(
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents'>,
  tx: Transaction,
  intent: Pick<ProviderCallIntent, 'operationId' | 'paymentId' | 'refundId'>,
  actor: CommerceEventActor,
  read: KeptClosedCallRead | undefined,
  input: RefundCheckInput,
): Promise<RefundsShown> {
  await runtime.payments.lockPayment(tx, intent.paymentId);
  const refunds = await runtime.payments.listRefunds(tx, intent.paymentId);
  const paid = read?.finding === 'SUCCEEDED' || read?.showed === 'PAID_OTHERWISE';
  const latest =
    read === undefined ? undefined : await latestClosedCallRead(tx, intent.operationId);
  const own =
    paid && latest?.id === read.readId ? (paidRefundOf(latest)?.providerReference ?? null) : null;
  // one that is recorded as paid and that this very read shows as failed is what a person takes back next; its
  // absence from the list says the same thing once more (G-COM-005-37)
  const failed = refunds.find(
    (r) =>
      r.id === intent.refundId &&
      latest !== undefined &&
      latest.id === read?.readId &&
      showsRecordedFailed(latest, r),
  );
  const shown = refundsShown(
    input,
    refunds.filter((r) => r !== failed),
    own,
  );
  if (actor.type === 'user') {
    await runtime.providerEvents.recordRefundCheck(tx, {
      providerReadId: read?.readId ?? null,
      paymentId: intent.paymentId,
      operationId: intent.operationId,
      readByUserId: actor.id,
      // this request paid nothing, and every refund the provider keeps is one Fixora recorded
      clear:
        read?.failureCode === null &&
        read.finding !== 'SUCCEEDED' &&
        read.showed === null &&
        shown === 'AS_RECORDED',
      refundsShown: shown,
      found:
        shown === 'DIFFERENT' ? await foundIn(runtime, tx, input.listed, refunds, own, intent) : [],
      notShownPaid: await foundNotShownPaid(runtime, tx, input, refunds, intent.paymentId),
      paidOnceMore: input.listed.complete
        ? refunds.filter((r) => r.isTakenOut && isListedUnfailed(r, input.listed)).map((r) => r.id)
        : [],
      startedAt: input.startedAt,
      startedOrder: input.startedOrder,
      platformFee: input.listed.complete ? (input.listed.platformFee ?? null) : null,
    });
  }
  return shown;
}

/** Whether the provider's list shows it as paid or on its way, with whatever amount. */
const isListedUnfailed = ({ providerReference }: Refund, listed: RefundListAnswer): boolean =>
  listed.complete &&
  mayHavePaid(listed.refunds).some((one) => one.providerReference === providerReference);

/**
 * The refunds recorded without a request that this whole list does not show as paid. One that is not listed, but was
 * recorded while the provider was being asked, may have been missed.
 */
async function foundNotShownPaid(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  { startedAt, listed }: RefundCheckInput,
  refunds: readonly Refund[],
  paymentId: string,
): Promise<NewRefundCheck['notShownPaid']> {
  if (!listed.complete) return [];
  const records = await runtime.providerEvents.listFoundRefundRecords(tx, paymentId);
  return records.flatMap<NewRefundCheck['notShownPaid'][number]>(
    ({ refundId, providerReference }) => {
      const refund = refunds.find((r) => r.id === refundId && r.status === 'COMPLETED');
      if (refund === undefined) return [];
      const one = listed.refunds.find((r) => r.providerReference === providerReference);
      if (one === undefined) {
        return refund.updatedAt < startedAt ? [{ refundId, shown: 'MISSING' }] : [];
      }
      if (isSame(refund, one)) return [];
      return [{ refundId, shown: one.status === 'DECLINED' ? 'FAILED' : 'OTHERWISE' }];
    },
  );
}

/** The latest order in which one of these checks was kept, or `null`. */
const lastKept = (checks: readonly RefundCheck[]): EventOrder | null =>
  checks.length === 0 ? null : Math.max(...checks.map((check) => check.keptOrder));

/**
 * Whether the provider was asked only after all of this became known: by the database's counter and not by its
 * clock, which can be set back (G-COM-005-39). A tie does not count.
 */
const beganAfter = (check: RefundCheck, known: readonly (EventOrder | null)[]): boolean =>
  check.startedOrder !== null &&
  known.every((order) => order === null || Number(check.startedOrder) > order);

/**
 * Who saw the provider's list agree with Fixora's records since it last did not; `undefined` when it never
 * disagreed. It is about the payment, so it holds whatever became of the refund that was asked about.
 */
function listSeenRightBy(
  checks: readonly RefundCheck[],
  reported: EventOrder | null,
): readonly string[] | undefined {
  const different = checks.filter((check) => check.refundsShown === 'DIFFERENT');
  if (different.length === 0) return undefined;
  return listAgreedBy(checks, [lastKept(different), reported]);
}

/** Who saw the provider's list agree with Fixora's records, asked after all of this. */
const listAgreedBy = (checks: readonly RefundCheck[], since: readonly (EventOrder | null)[]) =>
  checks
    .filter((check) => check.refundsShown === 'AS_RECORDED' && beganAfter(check, since))
    .map((check) => check.readByUserId);

/**
 * Whether the provider's whole list agreed with Fixora's records in a check that began after all of this, after every
 * check in which it did not, and after the newest news that asks for such a check.
 */
export async function isRefundListAgreedSince(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
  known: readonly (EventOrder | null)[],
): Promise<boolean> {
  const checks = await runtime.providerEvents.listRefundChecks(tx, payment.id);
  const reported = await listNews(runtime, tx, payment);
  const differed = lastKept(checks.filter((check) => check.refundsShown !== 'AS_RECORDED'));
  return listAgreedBy(checks, [...known, differed, reported]).length > 0;
}

/**
 * The newest news after which the list has to be seen again: a report of a refund that no request is known for, or
 * anything that says that one recorded without a request is not paid. The provider's whole list is all that can answer for such a refund.
 */
async function listNews(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
): Promise<EventOrder | null> {
  const failed = await foundRefundsEverFailed(runtime, tx, payment);
  return failed.reduce<EventOrder | null>(
    (last, { failedOrder }) => (last === null ? failedOrder : Math.max(last, failedOrder)),
    await runtime.providerEvents.latestUnplacedRefundReport(tx, payment.provider),
  );
}

/** Whether the provider's list did not agree with Fixora's records, and nobody saw it agree since. */
export async function isRefundListInDoubt(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
): Promise<boolean> {
  const checks = await runtime.providerEvents.listRefundChecks(tx, payment.id);
  const reported = await listNews(runtime, tx, payment);
  return listSeenRightBy(checks, reported)?.length === 0;
}

/**
 * The request to ask about when the provider's list has to be seen again: it did not agree with Fixora's
 * records, or a refund that no request is known for was reported after two people ended this one. `undefined`
 * when there is nothing of the kind, or two different people saw the list agree since. One is not enough to
 * stop asking: that may be the person who asked for the refund that waits, and then somebody else has to look.
 */
export async function refundListToCheck(
  runtime: Pick<CommerceRuntime, 'intents' | 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
): Promise<string | undefined> {
  const checks = await runtime.providerEvents.listRefundChecks(tx, payment.id);
  const reported = await runtime.providerEvents.latestUnplacedRefundReport(tx, payment.provider);
  const isSeen = (seenBy: readonly string[]) => new Set(seenBy).size >= 2;
  const seenBy = listSeenRightBy(checks, await listNews(runtime, tx, payment));
  if (seenBy !== undefined && !isSeen(seenBy)) {
    return checks.filter((check) => check.refundsShown === 'DIFFERENT').at(-1)?.operationId;
  }
  if (reported === null || isSeen(listAgreedBy(checks, [reported]))) return undefined;
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  return intents.find(
    (i) =>
      i.providerOperation === 'refund' && i.notTakenOrder !== null && i.notTakenOrder <= reported,
  )?.operationId;
}

/**
 * The request to ask about when a refund that no request is known for was reported, nobody dealt with the report,
 * and nothing is open that would ask for the list: the newest refund that is recorded as paid, or the charge when
 * Fixora never asked for a refund. The report names no payment, so every payment that was charged before it can be
 * asked about, until somebody asked since.
 */
export async function requestOfUnknownRefund(
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
): Promise<string | undefined> {
  if (!(await runtime.providerEvents.hasUnplacedRefundReport(tx, payment.provider)))
    return undefined;
  const reported = await runtime.providerEvents.latestUnplacedRefundReport(tx, payment.provider);
  if (reported === null) return undefined;
  const checks = await runtime.providerEvents.listRefundChecks(tx, payment.id);
  if (listAgreedBy(checks, [reported]).length > 0) return undefined;
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const asked = intents.filter((i) => i.providerOperation === 'refund');
  const paid = asked.findLast(
    (i) => refunds.find((r) => r.id === i.refundId)?.status === 'COMPLETED',
  );
  const captures = await runtime.payments.listCaptures(tx, payment.id);
  const charge =
    asked.length > 0 || captures.length === 0 ? undefined : intents.findLast(isCaptureAttempt);
  const request = paid ?? charge;
  return request !== undefined && request.askedOrder <= reported ? request.operationId : undefined;
}

/**
 * Whether a question about this refund reads the provider's list again: nothing else is left to ask about it,
 * because it is recorded as paid or two people saw that it never arrived. Of a charge only the list is read.
 */
export async function isRefundListAsked(
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  const isCharge = isCaptureAttempt(intent);
  if (intent.providerOperation !== 'refund' && !isCharge) return false;
  const refunds = await runtime.payments.listRefunds(tx, intent.paymentId);
  const settled =
    isCharge ||
    intent.notTakenAt !== null ||
    refunds.find((r) => r.id === intent.refundId)?.status === 'COMPLETED';
  if (!settled) return false;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('isRefundListAsked: the intent names no payment');
  if (!isCharge && (await refundListToCheck(runtime, tx, payment)) !== undefined) return true;
  return intent.operationId === (await listRequestOf(runtime, tx, payment));
}

/** The one request that a page offers to have the provider's list of refunds read again; else `undefined`. */
export const listRequestOf = async (
  runtime: Pick<CommerceRuntime, 'payments' | 'intents' | 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
): Promise<string | undefined> =>
  (await refundListToCheck(runtime, tx, payment)) ??
  (await requestOfUnknownRefund(runtime, tx, payment));

/**
 * Whether refunds that are recorded as paid gave this money back since it is owed: the newest try of the same
 * refund, or others by the one rule (`isRefundCovered`).
 */
export function isPaidSince(owed: Refund, now: RefundsNow): boolean {
  const next = now.refunds.find((r) => r.replacesRefundId === owed.id);
  if (next !== undefined) return next.status === 'COMPLETED' || isPaidSince(next, now);
  return isRefundCovered(owed, now, { paidOnly: true });
}

type InTheWay = Extract<Precondition, 'EARLIER_REFUND_NOT_CHECKED' | 'SECOND_PERSON_NEEDED'>;

/** `askedBy` is `null` when nobody is known, and then no other person can be told apart. */
function seenByAnother(seenBy: readonly string[], askedBy: string | null): InTheWay | undefined {
  if (seenBy.length === 0) return 'EARLIER_REFUND_NOT_CHECKED';
  return askedBy !== null && seenBy.some((userId) => userId !== askedBy)
    ? undefined
    : 'SECOND_PERSON_NEEDED';
}

/**
 * Whether the provider's own answer proves that this refund paid nothing (`tookNothing`), and nothing ever
 * said anything else: no report that it was paid, no report of a refund that no request is known for since
 * it was asked for, and no check that was not clear.
 */
async function wasPlainlyRefused(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  intent: ProviderCallIntent,
  checks: readonly RefundCheck[],
  reported: EventOrder | null,
): Promise<boolean> {
  return (
    (await tookNothing(tx, intent)) !== null &&
    checks.every((check) => check.clear) &&
    (reported === null || reported < intent.askedOrder) &&
    !(await wasRefundSaidPaid(runtime, tx, intent.operationId))
  );
}

/**
 * Why an earlier refund that was sent and is not recorded as paid still stands in the way, or `undefined`.
 * It needs a clear check that began after the request could no longer be answered, after every check of it
 * that was not clear was kept, and after the newest report of a refund that no request of Fixora is known
 * for, because such a report may be about this payment, whoever closed its item.
 *
 * Who may have made that check depends on what is known. Anybody, for a refund the provider plainly
 * refused. A person other than the one who asks for the new refund, for one whose outcome was ever in
 * doubt.
 */
async function refundCheckInTheWay(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  refund: Refund,
  /** Refunds that are recorded as paid gave this money back since it is owed (`isPaidSince`). */
  isPaidInstead: boolean,
  intent: ProviderCallIntent,
  ofPayment: readonly RefundCheck[],
  reported: EventOrder | null,
  askedBy: string | null,
): Promise<InTheWay | undefined> {
  if (refund.status === 'COMPLETED') return undefined;
  const call = await readPaymentCallStanding(tx, intent.operationId);
  // never sent: it cannot have been paid
  if (call === undefined) return undefined;
  // OD-COM-002-05: whoever confirmed that it took nothing judged a doubt, so another person asks for that money
  // again. The one who only asked the provider may
  if (askedBy !== null && intent.notTakenByUserId === askedBy && !isPaidInstead) {
    return 'SECOND_PERSON_NEEDED';
  }
  // two people saw at the provider that it never arrived (G-COM-002-16), and nothing was said since
  const { notTakenOrder } = intent;
  if (notTakenOrder !== null && !(await wasRefundSaidPaid(runtime, tx, intent.operationId))) {
    if (reported === null || reported < notTakenOrder) return undefined;
    // nothing is left to ask about it, so the provider's list answers for it
    return seenByAnother(listAgreedBy(ofPayment, [reported]), askedBy);
  }
  const checks = ofPayment.filter((check) => check.operationId === intent.operationId);
  const since = [lastKept(checks.filter((c) => !c.clear)), reported];
  // until when an answer could come is a time window, so the clock measures it
  const clearBy = checks
    .filter((c) => c.clear && beganAfter(c, since) && c.startedAt > call.answerPossibleUntil)
    .map((c) => c.readByUserId);
  if (clearBy.length > 0 && (await wasPlainlyRefused(runtime, tx, intent, checks, reported))) {
    return undefined;
  }
  return seenByAnother(clearBy, askedBy);
}

/**
 * What still needs a check: the first earlier refund of the payment that does, or the list as a whole.
 * Asked last, because its answer says what to do: when a person asks for a refund, and in the claim just
 * before the send, because news can arrive in between. So nothing is refunded while anything may have
 * been paid that Fixora does not know of, and the limit of the refunds rests on that. `except` is the
 * request about to be sent. The state of the payment plays no part: a refund of an ended payment follows
 * the same rule.
 */
export async function uncheckedRefundInTheWay(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
  by: { readonly askedBy: string | null; readonly except?: string },
): Promise<InTheWay | undefined> {
  // The requests first: `RefundPayment` asks this without a lock. A refund is kept together with its
  // request, so one that is kept in between is missed here, and the version refuses the other caller.
  // The other way round its request would be seen without it
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const notPaid = await refundsNotPaidOf(runtime, tx, intents);
  const checks = await runtime.providerEvents.listRefundChecks(tx, payment.id);
  const reported = await listNews(runtime, tx, payment);
  for (const intent of intents) {
    if (intent.providerOperation !== 'refund' || intent.operationId === by.except) continue;
    const refund = refunds.find((r) => r.id === intent.refundId);
    if (refund === undefined) throw new Error('uncheckedRefundInTheWay: a request with no refund');
    const reason = await refundCheckInTheWay(
      runtime,
      tx,
      refund,
      isPaidSince(refund, { refunds, notPaid }),
      intent,
      checks,
      reported,
      by.askedBy,
    );
    if (reason !== undefined) return reason;
  }
  const seenRight = listSeenRightBy(checks, reported);
  return seenRight === undefined ? undefined : seenByAnother(seenRight, by.askedBy);
}

/** Refuses a new refund of the payment while an earlier one still needs a check. */
export async function requireEarlierRefundsChecked(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Pick<Payment, 'id' | 'provider'>,
  askedBy: string,
): Promise<void> {
  const reason = await uncheckedRefundInTheWay(runtime, tx, payment, { askedBy });
  if (reason !== undefined) throw precondition(reason);
}
