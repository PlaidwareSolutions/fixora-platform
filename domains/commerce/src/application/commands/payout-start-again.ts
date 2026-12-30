import type { Transaction } from '@fixora/platform-database';
import {
  listOwnAnswers,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type { Payout, PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import type { Precondition } from '../../domain/state-machines/common.js';
import { RECONCILIATION_KINDS } from './advance.js';
import { earlierPayoutInTheWay, judgeEarlierRequests } from './earlier-payouts.js';
import {
  type PayoutRuntime,
  earlierAnswerInConflict,
  isAnswerInConflict,
} from './payout-commands.js';
import { closedItemHoldingPayout } from './refund-unpaid.js';
import { isStuck, payoutFailureConfirmed } from './payout-stuck.js';

/**
 * G-COM-005-9, rules C and D (test money only): when a payout that is still `RELEASE_PENDING` may be
 * asked for again as a NEW request. The new request has a new operation id, so the provider cannot
 * recognise a repeat: it is allowed only when no earlier request of the payout can have moved money.
 */

/**
 * Whether this request, which ended without moving the payout, provably moved nothing: it was never
 * sent (no call record exists), or the provider refused it at its only attempt (a second attempt says
 * nothing about the first). One the provider was too busy for may have arrived, and nothing reported
 * its failure. Its own advance never sends a request that is closed (`intentStillOpen`). Any command
 * that would send a closed request again under its old id must itself refuse one that a later request
 * replaced.
 */
async function movedNothing(tx: Transaction, request: PayoutReleaseIntent): Promise<boolean> {
  const call = await readPaymentCallStanding(tx, request.operationId);
  if (call === undefined) return true;
  const answer = await readPaymentCall(tx, request.operationId);
  return (
    call.attempts === 1 && answer?.status === 'NOT_APPLIED' && answer.code === 'PROVIDER_REJECTED'
  );
}

/**
 * Whether the call of this request, whose payout ended as failed, ever answered for itself. A reported
 * failure does not stand in for an answer that never came, as it does for the ordinary retry: the
 * part-owner's answer of 2026-12-25 covers only calls that answered (G-COM-005-26).
 *
 * The answer to the last attempt counts when it settled the call. When a report settled the call while
 * an attempt was out, that answer is only kept; then every attempt must have its own kept answer, as
 * for the ordinary retry (G-COM-005-19), also when the call was sent once (G-COM-005-32).
 * `earlierPayoutInTheWay` judges what the answers and the reports say, and after a last "no" also that
 * EVERY attempt answered; after "pending" or "succeeded" it does not (G-COM-002-30).
 */
async function answeredForItself(tx: Transaction, request: PayoutReleaseIntent): Promise<boolean> {
  const call = await readPaymentCallStanding(tx, request.operationId);
  if (call === undefined) return false;
  if (call.ownAnswer !== null) return true;
  return (await listOwnAnswers(tx, request.operationId)).length === call.attempts;
}

/**
 * Why a new request of this payout may not be asked for or sent, or `undefined`. Asked at the press,
 * and again before the send and inside its claim, because news can arrive in between. `except` is the
 * request about to be sent; `userId` the person who asked for it, or undefined when the staff view asks.
 *
 * `earlierPayoutInTheWay` has the rules of every new request: what was reported, the calls' own
 * answers, and who closed a conflict. They let two requests pass that are enough only for the ordinary
 * retry: one the provider was too busy to take, and one that never answered but was reported failed. So
 * once an earlier request ended without moving the payout, every one of them must meet a stricter rule
 * too: `movedNothing` for one that ended that way, `answeredForItself` for one that was applied. Or a
 * person confirmed its failure (`payoutFailureConfirmed`). One still open may yet be sent.
 *
 * An open item about two answers that disagree is refused before this, by `earlierAnswerInConflict`.
 */
export async function earlierRequestsRefuse(
  runtime: RequestRules,
  tx: Transaction,
  input: {
    readonly payoutId: string;
    readonly userId: string | undefined;
    readonly except?: string;
    /** `except` was sent before (`unplacedReports`). */
    readonly resent?: boolean;
    readonly sinceRepeatId?: string;
  },
): Promise<Precondition | undefined> {
  const requests = (await runtime.releaseIntents.listReleaseIntents(tx, input.payoutId)).filter(
    (request) => request.operationId !== input.except,
  );
  const strict = requests.some((request) => request.resolution === 'RECONCILIATION');
  for (const request of strict ? requests : []) {
    if (!(await isProvenUnpaid(runtime, tx, request))) return 'EARLIER_REQUEST_UNDECIDED';
  }
  return earlierPayoutInTheWay(runtime, tx, input);
}

type RequestRules = Pick<
  PayoutRuntime,
  'releaseIntents' | 'reconciliation' | 'providerEvents' | 'payoutReviews'
>;

/** The stricter rule, for one request. */
export async function isProvenUnpaid(
  runtime: RequestRules,
  tx: Transaction,
  request: PayoutReleaseIntent,
  alsoWithOpenItem = false,
): Promise<boolean> {
  // a second line that no test reaches: a payout has one open request at most (migration 0144), a new
  // one is only asked for once the last is closed, and only the last can be opened again
  if (request.resolution === null) return false;
  const settled = request.resolution === 'APPLIED' ? answeredForItself : movedNothing;
  if (await settled(tx, request)) return true;
  // way 1: a person read every payout named for it at the provider, all had failed, nothing since
  return payoutFailureConfirmed(runtime, tx, request, alsoWithOpenItem);
}

/**
 * The requests of this payout that keep a new one from being asked for, by the same rules as
 * `newRequestRefusal`, and whether a report about the payout names none of them. `judged` is left out: a
 * person reads that one at the provider. `itemsAside`: what would stay in the way if every open item were
 * closed.
 */
export async function undecidedRequests(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: { readonly payoutId: string; readonly judged?: string; readonly itemsAside?: boolean },
): Promise<{ readonly operationIds: ReadonlySet<string>; readonly unexplained: boolean }> {
  const itemsAside = input.itemsAside === true;
  const { undecided, unexplained } = await judgeEarlierRequests(runtime, tx, input);
  const operationIds = new Set(undecided);
  const requests = await runtime.releaseIntents.listReleaseIntents(tx, input.payoutId);
  const strict = requests.some((request) => request.resolution === 'RECONCILIATION');
  for (const request of requests) {
    if (request.operationId === input.judged) continue;
    if (
      (strict && !(await isProvenUnpaid(runtime, tx, request, itemsAside))) ||
      (await isAnswerInConflict(runtime, tx, request, itemsAside))
    ) {
      operationIds.add(request.operationId);
    }
  }
  return Object.freeze({ operationIds, unexplained });
}

/**
 * Why no new request of this payout may be asked for, from Fixora's own records only, or `undefined`:
 * the one rule of a release, a retry and a start again. `last` is the payout's last request, undefined
 * for a first release; `userId` the person who presses, undefined when the staff view asks. The release
 * conditions are not part of it.
 */
export async function newRequestRefusal(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  last: PayoutReleaseIntent | undefined,
  userId: string | undefined,
): Promise<Precondition | undefined> {
  // G-COM-005-4: and G-COM-005-28: whoever closed an item about a dispute of the payment, or about a refund that
  // held the payout, does not also send it
  if (
    userId !== undefined &&
    (await closedItemHoldingPayout(runtime, tx, payout.paymentId, userId))
  ) {
    return 'SECOND_PERSON_NEEDED';
  }
  // Part 14 (P14-D3): the provider may have made the payout it also reported failed
  if (last !== undefined && (await earlierAnswerInConflict(runtime, tx, payout.id))) {
    return 'EARLIER_ANSWER_IN_CONFLICT';
  }
  // G-COM-002-19, G-COM-005-9 (C, D): an earlier request may still turn out to have paid
  return earlierRequestsRefuse(runtime, tx, { payoutId: payout.id, userId });
}

/** Whether the staff view offers `StartPayoutAgain` (`stuck_step`): the command's rules, without a person. */
export async function mayStartAgain(
  runtime: PayoutRuntime,
  tx: Transaction,
  payout: Payout,
  last: PayoutReleaseIntent | undefined,
): Promise<boolean> {
  if (last === undefined || !(await isStuck(runtime, tx, payout, last))) return false;
  return (await newRequestRefusal(runtime, tx, payout, last, undefined)) === undefined;
}

/**
 * Locks every request of the payout, oldest first, and answers the last. A send claims its call under
 * the same lock and only while its request is open, so a request read as closed here is never sent.
 *
 * The list is read before the locks, and a request that appears after it is not locked. A caller must
 * read the payout and the list again once this has returned, and decide on those; one that read the
 * payout before must save it by that version, so that a payout that changed meanwhile refuses.
 */
export async function lockReleaseRequests(
  runtime: Pick<PayoutRuntime, 'releaseIntents'>,
  tx: Transaction,
  payoutId: string,
): Promise<PayoutReleaseIntent | undefined> {
  let last: PayoutReleaseIntent | undefined;
  for (const { operationId } of await runtime.releaseIntents.listReleaseIntents(tx, payoutId)) {
    last = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
  }
  return last;
}

/**
 * Closes the open items that showed the replaced request, under the person who starts the payout again.
 * Left open, they would hide a late report about that request: it is kept with an open item, and only
 * a report that finds none opens one of its own.
 */
export async function closeItemsOfReplaced(
  runtime: Pick<PayoutRuntime, 'reconciliation' | 'clock'>,
  tx: Transaction,
  operationId: string,
  userId: string,
): Promise<readonly string[]> {
  const closed: string[] = [];
  for (const kind of RECONCILIATION_KINDS) {
    for (;;) {
      const id = await runtime.reconciliation.findOpenItemOfOperation(tx, operationId, kind);
      const item =
        id === undefined ? undefined : await runtime.reconciliation.loadReconciliationItem(tx, id);
      if (item === undefined) break;
      await runtime.reconciliation.resolveReconciliationItem(tx, {
        id: item.id,
        version: item.version,
        resolvedByUserId: userId,
        resolvedAt: runtime.clock(),
      });
      closed.push(item.id);
    }
  }
  return Object.freeze(closed);
}
