import type { Transaction } from '@fixora/platform-database';
import {
  type PayoutReadBasis,
  type SilentPayoutRead,
  isPaymentCallInRepeatWindow,
  latestSilentPayoutRead,
  listOwnAnswers,
  newestPayoutReadOf,
  payoutReadOfId,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  Payout,
  PayoutReleaseIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import { type AlertMeaning, type ItemRequest, twoNeededFor } from './alert-settlement.js';
import { openItemForRelease } from './payout-advance.js';
import { contestOf } from './payout-claims.js';
import type { PayoutRuntime } from './payout-commands.js';
import { isLaterAttemptTurnedDown } from './payout-repeat.js';
import { mayAskAboutPayout, reportDisagreesWithStanding } from './payout-silence.js';
import { isProvenUnpaid, lockReleaseRequests, undecidedRequests } from './payout-start-again.js';
import {
  type ListBasis,
  isStuck,
  mayMissPayout,
  namedPayoutsOf,
  openItemOfRelease,
  readStands,
  readsWholeList,
  reportsOf,
  stuckBasis,
  wholeListBasis,
} from './payout-stuck.js';
import { readOnce } from './read-once.js';
import { requireDatabase } from './runtime.js';

/**
 * G-COM-005-19, G-COM-005-26: a payout whose reports contradict each other, arrived in an order that
 * proves nothing, or leave an own answer unexplained. No rule may pick one of them, so the provider's own
 * record decides: one staff member reads it, another one confirms what it showed. Fixora then records
 * the fact: a payout recorded as paid can turn out failed, one recorded as failed can turn out paid
 * (owner decision 2026-12-02 and its extension of 2026-12-29). Nothing is ever sent by it.
 */

/** The request that the payout's state speaks about: the last, unless a confirmed read found another one paid. */
export async function requestOfState(
  runtime: Pick<PayoutRuntime, 'releaseIntents' | 'payoutReviews'>,
  tx: Transaction,
  payout: Payout,
): Promise<string | undefined> {
  if (payout.state === 'PAID') {
    // newest first: a request whose latest confirmed finding is "paid"
    const seen = new Set<string>();
    for (const one of await runtime.payoutReviews.listReads(tx, payout.id)) {
      if (!one.confirmed || seen.has(one.operationId)) continue;
      if (one.finding === 'PAID') return one.operationId;
      seen.add(one.operationId);
    }
  }
  return (await runtime.releaseIntents.listReleaseIntents(tx, payout.id)).at(-1)?.operationId;
}

/** Whether two people confirmed at the provider that this request paid, and nothing was reported since. */
async function paymentConfirmed(
  runtime: PayoutRuntime,
  tx: Transaction,
  request: PayoutReleaseIntent,
): Promise<boolean> {
  const { operationId } = request;
  const last = (await runtime.payoutReviews.listReads(tx, request.payoutId)).find(
    (one) => one.confirmed && one.operationId === operationId,
  );
  if (last?.finding !== 'PAID') return false;
  const read = await payoutReadOfId(tx, operationId, last.providerReadId);
  if (read === undefined) return false;
  const wholeList = read.basis !== null && readsWholeList(read.basis);
  const now = await (wholeList ? wholeListBasis : namedPayoutsOf)(runtime, tx, request);
  return now !== undefined && readStands(read, now);
}

/** Whether a report about this request says that a payout failed. */
async function failureReported(
  runtime: PayoutRuntime,
  tx: Transaction,
  request: PayoutReleaseIntent,
): Promise<boolean> {
  return (await reportsOf(runtime, tx, request)).reports.some((report) => report.declined);
}

/**
 * Whether what became of this request is undecided and only the provider's own record can settle it.
 * Asked under the request's lock, or for the staff view. Open items do not count: they only show it.
 */
export async function isOutcomeUndecided(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  request: PayoutReleaseIntent,
): Promise<boolean> {
  // a stuck payout's last request has its own way (G-COM-005-9); an open one keeps its item anyway
  if (await isStuck(runtime, tx, payout, request)) return false;
  const ofState = (await requestOfState(runtime, tx, payout)) === request.operationId;
  if (request.resolution === null) return false;
  if (ofState && (payout.state === 'RELEASED' || payout.state === 'PAID')) {
    return (
      (await failureReported(runtime, tx, request)) &&
      !(await paymentConfirmed(runtime, tx, request))
    );
  }
  const { operationIds } = await undecidedRequests(runtime, tx, {
    payoutId: payout.id,
    itemsAside: true,
  });
  return operationIds.has(request.operationId);
}

/**
 * G-COM-005-56: what was said about whose payout is whose does not agree. A payout known for this request is
 * known for another one too; or the payout was released or paid and more than one is named for it. It stands
 * until two people have settled it after the last thing that was said: at the provider, or outside Fixora on
 * an alert about this request (`alert-settlement.ts`). A new report or answer opens it again.
 */
export async function isPayoutContested(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  request: PayoutReleaseIntent,
): Promise<boolean> {
  if (request.resolution === null) return false;
  const { own, reports } = await reportsOf(runtime, tx, request);
  const named = new Set([
    ...own,
    ...reports.flatMap((r) => (r.providerReference === null ? [] : [r.providerReference])),
  ]);
  const { contested, namedLast } = await contestOf(runtime, tx, request, named);
  const moved =
    (payout.state === 'RELEASED' || payout.state === 'PAID') &&
    (await requestOfState(runtime, tx, payout)) === request.operationId;
  const several = moved && (named.size > 1 || reports.some((report) => report.doubted));
  if (!contested && !several) return false;
  if (moved && (await paymentConfirmed(runtime, tx, request))) return false;
  return !(await isSettledSince(runtime, tx, request, namedLast));
}

/**
 * Why two people have to end this item of a payment, or `null` when one person closes it. The one rule for the
 * commands that close it and for the page that offers one way or the other (`alert-view.ts`).
 */
export async function twoNeededToClose(
  runtime: PayoutRuntime,
  tx: Transaction,
  item: ReconciliationItem,
  about: ItemRequest,
): Promise<AlertMeaning | null> {
  const meaning = await twoNeededFor(runtime, tx, item, about);
  if (meaning !== null) return meaning;
  const { payout, release } = about;
  if (payout === undefined || release === undefined) return null;
  // G-COM-005-56: whatever the alert says, more payouts or more requests are named than fit together
  return (await isPayoutContested(runtime, tx, payout, release)) ? 'PAYOUT_SAID_OTHERWISE' : null;
}

/**
 * Whether two people settled an alert about this request after everything that was said about it (`namedLast`
 * besides: the last that names a request for one of its payouts). What counts is when the alert was closed, not
 * when it was opened: a statement of the two falls with anything new, so both knew all that came before.
 */
async function isSettledSince(
  runtime: PayoutRuntime,
  tx: Transaction,
  request: PayoutReleaseIntent,
  namedLast: number | null,
): Promise<boolean> {
  const settled = await runtime.settlements.lastSettledOf(tx, request.operationId);
  if (settled === null) return false;
  if (namedLast !== null && namedLast >= settled) return false;
  const { reports } = await reportsOf(runtime, tx, request);
  const answers = await listOwnAnswers(tx, request.operationId);
  return (
    reports.every((report) => report.storedOrder < settled) &&
    answers.every((answer) => answer.savedOrder < settled)
  );
}

/**
 * What such a read asks the provider about: every payout named for the request, or the account's whole payout
 * list when nobody named one or when one may exist that nobody named. `undefined`, so it cannot be read,
 * while an answer may still come, and when a report names no payout. One request number stands for one payout at the
 * provider, so an attempt whose answer was not kept is explained by the only payout known; two different
 * ones show that this did not hold.
 */
async function outcomeBasis(
  runtime: PayoutRuntime,
  tx: Transaction,
  request: PayoutReleaseIntent,
): Promise<PayoutReadBasis | undefined> {
  const call = await readPaymentCallStanding(tx, request.operationId);
  if (call === undefined || call.answerExpected) return undefined;
  const basis = await namedPayoutsOf(runtime, tx, request);
  if (basis === undefined) return wholeListBasis(runtime, tx, request);
  const answers = (await listOwnAnswers(tx, request.operationId)).length;
  const unanswered = basis.references.length > 1 && answers < call.attempts;
  return unanswered || mayMissPayout(basis, call.attempts)
    ? wholeListBasis(runtime, tx, request)
    : basis;
}

/**
 * The same for a stuck payout that its named payouts cannot settle (G-COM-005-19): the whole list. Not for a
 * request that provably moved nothing, because a new one can be started; nor for one that the provider was
 * too busy for while it can be sent again as it is.
 */
async function stuckListBasis(
  runtime: PayoutRuntime,
  tx: Transaction,
  request: PayoutReleaseIntent,
): Promise<ListBasis | undefined> {
  if (await isProvenUnpaid(runtime, tx, request, true)) return undefined;
  const basis = await wholeListBasis(runtime, tx, request);
  if (basis === undefined) return undefined;
  const answer = await readPaymentCall(tx, request.operationId);
  const nothingSaid = basis.references.length === 0 && basis.reports === 0;
  if (
    nothingSaid &&
    answer?.status === 'NOT_APPLIED' &&
    answer.code !== 'PROVIDER_REJECTED' &&
    (await isPaymentCallInRepeatWindow(tx, request.operationId))
  ) {
    return undefined;
  }
  return basis;
}

/**
 * The payout's last request, sent again and then refused or declined: that answer says nothing about the
 * first attempt, so the request stays open with its item, and a report still moves it. A call that is
 * pending or unknown has its own read (G-COM-002-10, G-COM-002-8).
 */
async function isTurnedDownAgain(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  request: PayoutReleaseIntent,
): Promise<boolean> {
  if (payout.state !== 'RELEASE_PENDING' || request.resolution !== null) return false;
  if (request.reconciliationItemId === null) return false;
  const requests = await runtime.releaseIntents.listReleaseIntents(tx, payout.id);
  if (requests.at(-1)?.operationId !== request.operationId) return false;
  const answer = await readPaymentCall(tx, request.operationId);
  return isLaterAttemptTurnedDown(tx, request.operationId, answer);
}

/** How a person's `READ` of this request asks the provider. */
export type PayoutReadWay =
  /** An accepted payout never reported on (G-COM-002-10). */
  | { readonly way: 'SILENT'; readonly basis?: undefined }
  /** A payout that is stuck: one person reads and confirms (G-COM-005-9). */
  | { readonly way: 'STUCK'; readonly basis: PayoutReadBasis }
  /** One whose outcome is undecided: another person confirms. */
  | { readonly way: 'OUTCOME'; readonly basis: PayoutReadBasis };

/** `undefined`: the provider is not asked about this request, or cannot be. */
export async function readWayOf(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  request: PayoutReleaseIntent,
): Promise<PayoutReadWay | undefined> {
  const stuck = await stuckBasis(runtime, tx, payout, request);
  if (stuck !== undefined) return { way: 'STUCK', basis: stuck };
  if (
    (await isStuck(runtime, tx, payout, request)) ||
    (await isTurnedDownAgain(runtime, tx, payout, request))
  ) {
    const basis = await stuckListBasis(runtime, tx, request);
    return basis && { way: 'OUTCOME', basis };
  }
  const silent = await mayAskAboutPayout(runtime, tx, payout, request);
  // released by a report while the call itself was turned down: the read of the call cannot serve it
  const releasedByReport =
    payout.state === 'RELEASED' &&
    (await requestOfState(runtime, tx, payout)) === request.operationId;
  const needsTwo =
    (silent
      ? await readContradicted(runtime, tx, payout, request)
      : releasedByReport || (await isOutcomeUndecided(runtime, tx, payout, request))) ||
    (await isPayoutContested(runtime, tx, payout, request));
  if (needsTwo) {
    const basis = await outcomeBasis(runtime, tx, request);
    if (basis !== undefined) return { way: 'OUTCOME', basis };
  }
  return silent ? { way: 'SILENT' } : undefined;
}

/**
 * Whether a report contradicts what the kept reads of this accepted payout showed: one person's read
 * cannot settle it any more. It stays so once two people are at it. The latest read may be one of the version
 * before the counter, which shows nothing by itself and hides nothing (G-COM-005-39).
 */
async function readContradicted(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  request: PayoutReleaseIntent,
): Promise<boolean> {
  const read = await latestSilentPayoutRead(tx, request.operationId);
  if (read === undefined) return false;
  const reviews = await runtime.payoutReviews.listReads(tx, payout.id);
  if (reviews.some((one) => one.providerReadId === read.id)) return true;
  return reportDisagreesWithStanding(runtime, tx, payout, request);
}

/** Whether this read is still the newest one of any request of the payout. */
export async function isNewestRead(
  runtime: Pick<PayoutRuntime, 'releaseIntents'>,
  tx: Transaction,
  payoutId: string,
  read: Pick<SilentPayoutRead, 'id'>,
): Promise<boolean> {
  const requests = await runtime.releaseIntents.listReleaseIntents(tx, payoutId);
  const newest = await newestPayoutReadOf(
    tx,
    requests.map((request) => request.operationId),
  );
  return newest === read.id;
}

/** What the staff view offers for this request, from what `ReconcilePayout` asks itself (`outcome_step`). */
export async function outcomeStep(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  request: PayoutReleaseIntent,
): Promise<'ASK_PROVIDER' | 'CONFIRM_FOUND' | null> {
  const about = await readWayOf(runtime, tx, payout, request);
  if (about?.way !== 'OUTCOME') return null;
  const read = await latestSilentPayoutRead(tx, request.operationId);
  if (!read?.fact || !readStands(read, about.basis)) {
    return 'ASK_PROVIDER';
  }
  const review = (await runtime.payoutReviews.listReads(tx, payout.id)).find(
    (one) => one.providerReadId === read.id,
  );
  const open = review?.confirmed === false && (await isNewestRead(runtime, tx, payout.id, read));
  return open ? 'CONFIRM_FOUND' : 'ASK_PROVIDER';
}

/**
 * What became of this request, for the staff page (`outcome`): a payout sent more than once shows which
 * request paid the company and which did not. `null` while it is open, undecided or not reported yet, so
 * nothing uncertain reads as a result.
 */
export async function requestOutcome(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  request: PayoutReleaseIntent,
): Promise<'PAID' | 'NOT_PAID' | null> {
  if (request.resolution === null) return null;
  if (await isOutcomeUndecided(runtime, tx, payout, request)) return null;
  if (await isPayoutContested(runtime, tx, payout, request)) return null;
  const ofState = (await requestOfState(runtime, tx, payout)) === request.operationId;
  if (ofState && payout.state === 'PAID') return 'PAID';
  if (ofState) return payout.state === 'FAILED' ? 'NOT_PAID' : null;
  return (await isProvenUnpaid(runtime, tx, request)) ? 'NOT_PAID' : null;
}

/**
 * The sweep: an undecided request, or one whose payout is contested, that no open item shows gets one. Not while
 * an answer may still come: that answer can settle it. `undefined`: nothing to show.
 */
export async function showUndecidedRequest(
  runtime: PayoutRuntime,
  operationId: string,
): Promise<string | undefined> {
  return requireDatabase(runtime).transaction(async (tx) => {
    const found = await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
    if (found === undefined) throw new Error('payout sweep: the intent vanished');
    // the requests of a payout share one open conflict (`tellOfEveryPayout`), so all of them are locked
    await lockReleaseRequests(runtime, tx, found.payoutId);
    const requests = await runtime.releaseIntents.listReleaseIntents(tx, found.payoutId);
    const intent = requests.find((request) => request.operationId === operationId);
    const payout = await runtime.payoutRecords.loadPayout(tx, found.payoutId);
    if (intent === undefined || payout === undefined) {
      throw new Error('payout sweep: the intent names no payout');
    }
    if ((await openItemOfRelease(runtime, tx, operationId)) !== undefined) return undefined;
    for (const other of requests) {
      const kind = 'PROVIDER_ANSWER_CONFLICT';
      const shared = await runtime.reconciliation.findOpenItemOfOperation(
        tx,
        other.operationId,
        kind,
      );
      if (shared !== undefined) return undefined;
    }
    if ((await readPaymentCallStanding(tx, operationId))?.answerExpected === true) return undefined;
    // both read much the same, and a page of these payouts is judged in every run
    const reading = readOnce(tx);
    if (
      !(await isPayoutContested(runtime, reading, payout, intent)) &&
      !(await isOutcomeUndecided(runtime, reading, payout, intent))
    ) {
      return undefined;
    }
    await openItemForRelease(runtime, tx, { intent, payout }, 'PROVIDER_ANSWER_CONFLICT', {
      actor: RECONCILE_PAYMENTS_ACTOR,
    });
    return 'payout_item_undecided_shown';
  });
}
