import type { Transaction } from '@fixora/platform-database';
import { readPaymentCall, readPaymentCallStanding } from '@fixora/platform-payments';

import type { PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import type { Precondition } from '../../domain/state-machines/common.js';
import { RECONCILIATION_KINDS } from './advance.js';
import type { PayoutRuntime } from './payout-commands.js';

/**
 * G-COM-005-9, rules C and D (test money only): when a payout that is still `RELEASE_PENDING` may be
 * asked for again as a NEW request. The new request has a new operation id, so the provider cannot
 * recognise a repeat: it is allowed only when no earlier request of the payout can have moved money.
 */

/**
 * Whether this closed request provably moved nothing that still stands, read under its lock or once it
 * is closed (a closed request is never claimed: `intentStillOpen`):
 *
 * - closed without an answer that moved the payout: never sent (no call record exists), or refused by
 *   the provider at its only attempt (a second attempt says nothing about the first);
 * - applied, with a later request after it: the payout the provider made ended as failed, which is the
 *   only way a later request exists. The call must also have answered for itself, and a decline counts
 *   only at its only attempt.
 */
async function isSettled(tx: Transaction, request: PayoutReleaseIntent): Promise<boolean> {
  const call = await readPaymentCallStanding(tx, request.operationId);
  if (request.resolution === 'RECONCILIATION') {
    if (call === undefined) return true;
    const answer = await readPaymentCall(tx, request.operationId);
    return (
      call.attempts === 1 && answer?.status === 'NOT_APPLIED' && answer.code === 'PROVIDER_REJECTED'
    );
  }
  if (request.resolution !== 'APPLIED' || call === undefined) return false;
  if (call.ownAnswer === 'DECLINED') return call.attempts === 1;
  return call.ownAnswer === 'PENDING' || call.ownAnswer === 'SUCCEEDED';
}

/**
 * Why a new request of this payout may not be asked for or sent, or `undefined`. Asked at the press,
 * and again before the send and inside its claim, because news can arrive in between. `except` is the
 * request about to be sent; `userId` the person who asked for it.
 *
 * An open item about two answers that disagree is refused before this, by `earlierAnswerInConflict`.
 *
 * It judges a payout only when an earlier request ended without moving it. When every earlier one was
 * applied, the ordinary retry of a failed payout has its own rules.
 */
export async function earlierRequestsRefuse(
  runtime: Pick<PayoutRuntime, 'releaseIntents' | 'reconciliation' | 'providerEvents'>,
  tx: Transaction,
  input: { readonly payoutId: string; readonly userId: string; readonly except?: string },
): Promise<Precondition | undefined> {
  const requests = (await runtime.releaseIntents.listReleaseIntents(tx, input.payoutId)).filter(
    (request) => request.operationId !== input.except,
  );
  if (!requests.some((request) => request.resolution === 'RECONCILIATION')) return undefined;
  for (const request of requests) {
    if (!(await isSettled(tx, request))) return 'EARLIER_REQUEST_UNDECIDED';
  }
  // a report about the payout means the provider may know it after all. Only the reports of a payout
  // it made, and that ended as failed, are expected
  const made = new Set(
    requests.filter((r) => r.resolution === 'APPLIED').map((r) => r.operationId),
  );
  const reported = await runtime.providerEvents.reportedPayoutRequests(tx, input.payoutId);
  if (reported.some((operationId) => operationId === null || !made.has(operationId))) {
    return 'EARLIER_REQUEST_UNDECIDED';
  }
  // OD-COM-002-04: whoever closed a conflict about this payout does not also send it again
  if (await runtime.reconciliation.closedPayoutConflict(tx, input.payoutId, input.userId)) {
    return 'SECOND_PERSON_NEEDED';
  }
  return undefined;
}

/**
 * Locks every request of the payout, oldest first, and answers the last. A send claims its call under
 * the same lock and only while its request is open, so a request read as closed here is never sent.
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
