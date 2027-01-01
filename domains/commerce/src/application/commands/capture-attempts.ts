import type { Transaction } from '@fixora/platform-database';
import {
  latestClosedCallRead,
  listOwnAnswers,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  Payment,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import type { CaptureStanding } from '../../domain/state-machines/payment-operations.js';
import { listMoneyItems } from './customer-items.js';
import {
  type SaidOfHolds,
  holdsOf,
  isHoldSaidCharged,
  releaseSaidCharged,
  reportsCountFrom,
} from './holds.js';
import { hasJudged } from './judged.js';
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

/**
 * The request to free a hold that a new one took the place of (ADR-0023 RH-12). It is about that hold only:
 * the payment does not move, and no rule about the release of an ended job goes for it.
 */
export const isReplacedHoldRelease = (intent: Pick<ProviderCallIntent, 'command'>): boolean =>
  intent.command === 'ReleaseReplacedHold';

/**
 * Whether the provider confirmed that a replaced hold is gone: to the request itself, in a report after it had
 * refused the request, or in its record, when two people confirmed that. Never while anything still says that the
 * hold was charged.
 */
export async function isReplacedHoldFreed(
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'payments' | 'intents' | 'keptHolds'>,
  tx: Transaction,
  payment: Payment,
  release: ProviderCallIntent,
): Promise<boolean> {
  if (release.resolution === 'APPLIED') return true;
  if (release.resolution === null) return false;
  const requests = (await holdsOf(runtime, tx, payment)).find((hold) =>
    hold.requests.some((request) => request.operationId === release.operationId),
  )?.requests ?? [release];
  const since = await reportsCountFrom(runtime, tx, payment.id, requests);
  if (await releaseSaidCharged(runtime, tx, payment, release, since)) return false;
  for (const read of await runtime.keptHolds.listFalseChargeReads(tx, payment.id)) {
    if (!requests.some((request) => request.operationId === read.operationId)) continue;
    const latest = await latestClosedCallRead(tx, read.operationId);
    if (latest?.id === read.providerReadId && latest.finding === 'DECLINED') return true;
  }
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'AUTHORIZATION_RELEASE',
    operationIds: [release.operationId],
    providerReference: null,
  });
  return reports.some((report) => report.outcome === 'CONFIRMED');
}

/** What the items about these requests to charge say against their records, for `isHoldSaidCharged`. */
export async function conflictsAbout(
  runtime: Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  attempts: readonly ProviderCallIntent[],
  about: readonly ReconciliationItem[],
): Promise<SaidOfHolds['conflicts']> {
  const conflicts: { item: ReconciliationItem; operationId: string }[] = [];
  for (const item of about) {
    if (item.kind !== 'PROVIDER_ANSWER_CONFLICT') continue;
    const operationId =
      attempts.find((a) => a.reconciliationItemId === item.id)?.operationId ??
      (await runtime.reconciliation.operationOfItem(tx, item.id));
    if (operationId !== undefined) conflicts.push({ item, operationId });
  }
  return conflicts;
}

/**
 * Whether anything ever said that a hold of the payment was charged, by one of `attempts` or outside them, and two
 * people did not find it to be false for that hold (FIX-COM-005 box 4). `about`: every item about the attempts.
 * `ever`: also what was found to be false.
 */
export async function isChargeReported(
  runtime: Pick<
    CommerceRuntime,
    'providerEvents' | 'intents' | 'payments' | 'keptHolds' | 'reconciliation'
  >,
  tx: Transaction,
  payment: Payment,
  attempts: readonly ProviderCallIntent[],
  about: readonly ReconciliationItem[],
  ever = false,
  /** Only the hold that this request is about, when the payment has several (ADR-0023 RH-14). */
  of?: Pick<ProviderCallIntent, 'operationId'>,
): Promise<boolean> {
  const holds = await holdsOf(runtime, tx, payment);
  const conflicts = await conflictsAbout(runtime, tx, attempts, about);
  for (const hold of holds) {
    if (of !== undefined && !hold.requests.some((r) => r.operationId === of.operationId)) continue;
    if (await isHoldSaidCharged(runtime, tx, payment, hold, holds, { attempts, conflicts, ever })) {
      return true;
    }
  }
  return false;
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
  const chargeReported = await isChargeReported(runtime, tx, payment, attempts, about);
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
        about.some((i) => !raisesNoDoubt(i) && hasJudged(i, userId))),
  });
}
