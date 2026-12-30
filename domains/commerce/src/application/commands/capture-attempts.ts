import type { Transaction } from '@fixora/platform-database';
import {
  closedCallShowedCharge,
  listOwnAnswers,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  Payment,
  PaymentAuthorization,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import type { CaptureStanding } from '../../domain/state-machines/payment-operations.js';
import { listMoneyItems } from './customer-items.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * What Fixora knows about a payment's earlier capture attempts (FIX-COM-005, a declined charge may be
 * tried again; plan R-4 to R-6). `RetryDeclinedCapture` reads it under the payment's lock, and the
 * advance reads it again in the transaction that claims the second call. Plain reads only: the
 * claim's handle runs nothing but a `SELECT`.
 */
export type { CaptureStanding };

/** One that was taken back is none: the provider never made it and never will (FIX-COM-005 box 4). */
export const isCaptureAttempt = (intent: ProviderCallIntent): boolean =>
  intent.providerOperation === 'capture' && intent.withdrawnAt === null;

/**
 * Whether the provider certainly never did what was asked: the call was never made, or the provider itself
 * answered every attempt with "not done". The caller holds the request's lock, so none is made meanwhile.
 */
export async function neverTaken(tx: Transaction, operationId: string): Promise<boolean> {
  const call = await readPaymentCallStanding(tx, operationId);
  if (call === undefined) return true;
  if (call.ownAnswer !== 'NOT_APPLIED') return false;
  if (call.attempts === 1) return true;
  const own = await listOwnAnswers(tx, operationId);
  return own.length === call.attempts && own.every((answer) => answer.state === 'NOT_APPLIED');
}

/**
 * What the call's own answer proves about the money: `DECLINED` or `REJECTED` when this charge or
 * refund took none, `null` when that is not proven (`ownAnswer`). By who settled the call's record:
 * - its own answer, also one that agrees with an earlier report: proof. The provider spoke about this
 *   very request, and the call is over. It declined the card, or it rejected the request for another
 *   reason (G-COM-005-12 c). "Unavailable" is neither: that request may be sent again as it is;
 * - a report ahead of the answer: no. The call is still out and may yet answer that it charged;
 * - a report or a status read after the answer was lost: no. What the request did is still unknown,
 *   and at the chosen provider a declined read means that the hold was cancelled;
 * - its own answer to a request that was sent more than once: no. An earlier send failed as
 *   unavailable and may have reached the provider, and the last answer says nothing about it;
 * - none at all, but two people confirmed that the provider's record shows that it never arrived: proof;
 * - a last "declined" after tries that nobody answered, but two people confirmed that the hold still stands and
 *   was not charged (G-COM-005-12 d): proof for every try, because a hold is charged at most once.
 */
export async function tookNothing(
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<'DECLINED' | 'REJECTED' | null> {
  if (intent.resolution !== 'RECONCILIATION') return null;
  // two people saw at the provider that it took nothing (G-COM-002-16, G-COM-005-12 d)
  if (intent.notTakenAt !== null) return 'REJECTED';
  const standing = await readPaymentCallStanding(tx, intent.operationId);
  if (standing?.attempts !== 1) return null;
  if (standing.ownAnswer === 'DECLINED') return 'DECLINED';
  if (standing.ownAnswer !== 'NOT_APPLIED') return null;
  const call = await readPaymentCall(tx, intent.operationId);
  return call?.status === 'NOT_APPLIED' && call.code === 'PROVIDER_REJECTED' ? 'REJECTED' : null;
}

/** The items about one of these attempts: the one it names, and those recorded for it later. */
export async function itemsAbout(
  runtime: Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  attempts: readonly ProviderCallIntent[],
  items: readonly ReconciliationItem[],
): Promise<readonly ReconciliationItem[]> {
  const about: ReconciliationItem[] = [];
  for (const item of items) {
    const operationId =
      attempts.find((a) => a.reconciliationItemId === item.id)?.operationId ??
      (await runtime.reconciliation.operationOfItem(tx, item.id));
    if (attempts.some((a) => a.operationId === operationId)) about.push(item);
  }
  return about;
}

/** Every request about the hold of the payment: to make it, to charge it and to free it. */
export const isAboutHold = (intent: Pick<ProviderCallIntent, 'providerOperation'>): boolean =>
  intent.providerOperation === 'authorize' ||
  intent.providerOperation === 'capture' ||
  intent.providerOperation === 'releaseAuthorization';

/**
 * G-COM-005-12: whether the provider's own record showed the hold of the payment as charged when a person
 * asked, for whatever amount and under whichever request. It counts until a newer read of that request shows
 * the hold gone, or two people found it to be false (`since`).
 */
export async function isHoldShownCharged(
  runtime: Pick<CommerceRuntime, 'intents'>,
  tx: Transaction,
  paymentId: string,
  since: Date | null,
): Promise<boolean> {
  for (const intent of await runtime.intents.listIntentsForPayment(tx, paymentId)) {
    if (isAboutHold(intent) && (await closedCallShowedCharge(tx, intent.operationId, since))) {
      return true;
    }
  }
  return false;
}

/** Whether the provider said about the release itself that the hold was charged ("declined", ADR-0023). */
export async function releaseSaidCharged(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Payment,
  release: ProviderCallIntent,
): Promise<boolean> {
  const { operationId } = release;
  if ((await readPaymentCall(tx, operationId))?.status === 'DECLINED') return true;
  if ((await listOwnAnswers(tx, operationId)).some((own) => own.state === 'DECLINED')) return true;
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'AUTHORIZATION_RELEASE',
    operationIds: [operationId],
    providerReference: null,
  });
  return reports.some((report) => report.outcome === 'DECLINED');
}

/**
 * The request to free a hold that a new one took the place of (ADR-0023 RH-12). It is about that hold only:
 * the payment does not move, and no rule about the release of an ended job goes for it.
 */
export const isReplacedHoldRelease = (intent: Pick<ProviderCallIntent, 'command'>): boolean =>
  intent.command === 'ReleaseReplacedHold';

/**
 * Whether the provider confirmed that a replaced hold is gone: to the request itself, or in a report after it
 * had refused the request. Never while it also says that the hold was charged.
 */
export async function isReplacedHoldFreed(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Payment,
  release: ProviderCallIntent,
): Promise<boolean> {
  if (release.resolution === 'APPLIED') return true;
  if (release.resolution === null || (await releaseSaidCharged(runtime, tx, payment, release))) {
    return false;
  }
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'AUTHORIZATION_RELEASE',
    operationIds: [release.operationId],
    providerReference: null,
  });
  return reports.some((report) => report.outcome === 'CONFIRMED');
}

/**
 * RH-14: whether the provider answered, when a replaced hold was to be freed, that it was charged. Nobody can
 * set that aside in Fixora: the new hold is not charged then, and a person decides.
 */
async function isReplacedHoldSaidCharged(
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'intents'>,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  for (const intent of await runtime.intents.listIntentsForPayment(tx, payment.id)) {
    if (isReplacedHoldRelease(intent) && (await releaseSaidCharged(runtime, tx, payment, intent))) {
      return true;
    }
  }
  return false;
}

/**
 * Whether anything ever said that one of `attempts` charged the card, a dispute of its hold as well, because only
 * a charge can be disputed. `about`: every item about them.
 */
export async function isChargeReported(
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'intents'>,
  tx: Transaction,
  payment: Payment,
  authorizations: readonly PaymentAuthorization[],
  attempts: readonly ProviderCallIntent[],
  about: readonly ReconciliationItem[],
  /** Two people found every earlier word about a charge to be false (FIX-COM-005 box 4). */
  since: Date | null = null,
): Promise<boolean> {
  if (await isHoldShownCharged(runtime, tx, payment.id, since)) return true;
  if (await isReplacedHoldSaidCharged(runtime, tx, payment)) return true;
  const { provider } = payment;
  const holds = authorizations.flatMap((a) =>
    a.providerReference === null ? [] : [a.providerReference],
  );
  // never set aside, not even by two people
  if (await runtime.providerEvents.isDisputedCharge(tx, { provider, references: holds }))
    return true;
  return (
    (await runtime.providerEvents.hasReportedCharge(tx, {
      paymentId: payment.id,
      provider,
      operationIds: attempts.map((a) => a.operationId),
      holdReferences: holds,
      since,
    })) ||
    // an answer of an attempt disagreed with its record, now or before (PC-9)
    about.some(
      (i) => i.kind === 'PROVIDER_ANSWER_CONFLICT' && (since === null || i.createdAt >= since),
    )
  );
}

/** The items that say that a charge was never sent. */
const NOT_SENT_KINDS: ReadonlySet<string> = new Set([
  'PROVIDER_CALL_NOT_SENT',
  'WORK_ORDER_NOT_CHARGEABLE',
]);

/** The standing of `attempts`, the payment's capture asks without the one being sent. */
export async function readCaptureStanding(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  authorizations: readonly PaymentAuthorization[],
  attempts: readonly ProviderCallIntent[],
  /** The person who asks; none when the claim checks again. */
  userId?: string,
  /**
   * The decided charge of a kept hold (FIX-COM-005 box 4): an earlier request that the provider took at none
   * of several attempts took nothing either.
   */
  forKeptHold = false,
): Promise<CaptureStanding> {
  let everyDeclineProven = attempts.length > 0;
  /** The items that only say what is proven: the charge took nothing. */
  const settled = new Set<string>();
  /** Those that only tell of the other request that the number of an ended one had carried. */
  const ofOther = new Set<string>();
  for (const attempt of attempts) {
    let proven = await tookNothing(tx, attempt);
    if (proven === null && attempt.resolution === 'RECONCILIATION') {
      // closed for good before anything was sent, so it took nothing and never will
      const neverSent = (await readPaymentCallStanding(tx, attempt.operationId)) === undefined;
      if (neverSent || (forKeptHold && (await neverTaken(tx, attempt.operationId)))) {
        proven = 'REJECTED';
      }
    }
    if (proven === null) everyDeclineProven = false;
    if (proven !== 'REJECTED') continue;
    for (const item of await runtime.reconciliation.listItemsOfOperation(tx, attempt.operationId)) {
      settled.add(item.id);
      if (attempt.notTakenAt !== null && item.kind === 'PROVIDER_CALL_MISMATCH')
        ofOther.add(item.id);
    }
  }
  const items = await listMoneyItems(runtime, tx, payment.id);
  const about = await itemsAbout(runtime, tx, attempts, items);
  const raisesNoDoubt = (i: ReconciliationItem): boolean =>
    // it says that the hold stays and the work may be owed; whether the card was charged is asked below,
    // and it can only be closed once the payment was charged or the hold was freed (G-COM-004-1)
    i.kind === 'HOLD_NOT_RELEASED' ||
    i.kind === 'PROVIDER_DECLINED' ||
    (settled.has(i.id) && (i.kind === 'PROVIDER_NOT_APPLIED' || NOT_SENT_KINDS.has(i.kind)));
  const chargeReported = await isChargeReported(
    runtime,
    tx,
    payment,
    authorizations,
    attempts,
    about,
    await runtime.keptHolds.falseChargeReadAt(tx, payment.id),
  );
  return Object.freeze({
    everyDeclineProven,
    chargeReported,
    otherItemOpen: items.some(
      // two people saw that this hold was not charged: the item only tells of the other request (G-COM-005-29)
      (i) => i.status === 'OPEN' && !raisesNoDoubt(i) && !ofOther.has(i.id),
    ),
    // OD-COM-002-05: whoever judged a doubt about a charge does not also charge again. The declined or
    // rejected item itself raises none: its answer is proven, and the retry closes it. Whoever confirmed that an
    // attempt took nothing judged it, whatever kind of item it was shown by
    doubtClosedByActor:
      userId !== undefined &&
      (attempts.some((a) => a.notTakenByUserId === userId) ||
        about.some((i) => !raisesNoDoubt(i) && i.resolvedByUserId === userId)),
  });
}
