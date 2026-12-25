import type { Transaction } from '@fixora/platform-database';
import { readPaymentCall, readPaymentCallStanding } from '@fixora/platform-payments';

import type { PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import { RECONCILIATION_KINDS } from './advance.js';
import type { PayoutRuntime } from './payout-commands.js';

/**
 * G-COM-005-9, rules C and D (test money only): when a payout that is still `RELEASE_PENDING` may be
 * asked for again as a NEW request. The new request has a new operation id, so the provider cannot
 * recognise a repeat: it is allowed only when no earlier request of the payout can have moved money.
 */

/**
 * Whether this closed request provably moved nothing that still stands: the condition of a payout that
 * was started again, on top of what `earlierPayoutInTheWay` asks of every earlier request. That one
 * starts from a payout the provider reported as failed, so "too busy" is enough there; here nothing
 * was reported, and a request the provider was too busy for may still have arrived. Its own advance never sends a
 * request that is closed (`intentStillOpen`). Any command that would send a closed request again under
 * its old id must itself refuse one that a later request replaced:
 *
 * - closed without an answer that moved the payout: never sent (no call record exists), or refused by
 *   the provider at its only attempt (a second attempt says nothing about the first);
 * - applied, with a later request after it: the payout the provider made ended as failed, which is the
 *   only way a later request exists. The call must also have answered for itself, and a decline counts
 *   only at its only attempt.
 */
export async function provablyMovedNothing(
  tx: Transaction,
  request: PayoutReleaseIntent,
): Promise<boolean> {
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
