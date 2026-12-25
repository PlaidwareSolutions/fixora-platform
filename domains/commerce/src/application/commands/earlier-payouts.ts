import type { Transaction } from '@fixora/platform-database';
import { readPaymentCallStanding } from '@fixora/platform-payments';

import type { PayoutRequestReport } from '../../domain/aggregates/model.js';
import type { Precondition } from '../../domain/state-machines/common.js';
import type { PayoutRuntime } from './payout-commands.js';

/**
 * Whether the provider call of an earlier request can still turn out to have paid (G-COM-002-19). The
 * payout is `FAILED`, so the provider said that it did not arrive; but a report can say so before the
 * call itself answers, and the call may then answer that it paid. It is settled when
 *
 * - it was never sent; or
 * - it answered for itself. A refusal counts only at its only attempt: a second attempt says nothing
 *   about the first. "Pending" and "succeeded" name the payout that was reported failed afterwards;
 *   when they name another one, a `PROVIDER_ANSWER_CONFLICT` item is opened; or
 * - no answer can come any more and it was sent once: the reported failure is then the provider's
 *   confirmation. Fixora's own lookup that finds nothing reports no failure, so it never gets here.
 */
async function isSettled(tx: Transaction, operationId: string): Promise<boolean> {
  const call = await readPaymentCallStanding(tx, operationId);
  if (call === undefined) return true;
  if (call.ownAnswer === 'PENDING' || call.ownAnswer === 'SUCCEEDED') return true;
  return call.attempts === 1 && !call.answerExpected;
}

/**
 * Whether what the provider reported about this request still allows a new one (the rule of
 * G-COM-005-9). `reports` are in the order the provider says they happened. A person who closed the
 * alert about a report does not make the report go away:
 *
 * - a request that was never sent or was not taken: any report speaks against that;
 * - one its own call declined: only reports that also say declined;
 * - any other: a payout reported as paid counts as failed only by a later report about that same
 *   payout, and one reported as made only by a failure of its own once a failure names a payout. One
 *   request can turn out to have two payouts; the failure of one says nothing about the other.
 */
async function reportsAllow(
  tx: Transaction,
  operationId: string,
  reports: readonly PayoutRequestReport[],
): Promise<boolean> {
  if (reports.length === 0) return true;
  const call = await readPaymentCallStanding(tx, operationId);
  if (call === undefined || call.ownAnswer === 'NOT_APPLIED') return false;
  if (call.ownAnswer === 'DECLINED') return reports.every((r) => r.outcome === 'DECLINED');
  const failed = reports.filter((r) => r.outcome === 'DECLINED' && r.providerReference !== null);
  return reports.every((report, at) => {
    if (report.outcome === 'DECLINED') return true;
    const { subject, providerReference } = report;
    if (subject === 'PAYOUT_PAID') {
      return reports
        .slice(at + 1)
        .some((r) => r.outcome === 'DECLINED' && r.providerReference === providerReference);
    }
    return failed.length === 0 || failed.some((r) => r.providerReference === providerReference);
  });
}

/**
 * Why a payout that failed may not be asked for or sent again, or `undefined` when it may. Asked when
 * staff press retry, again before the send and in its claim, because news can arrive in between.
 * `except` is the request about to be sent; `userId` is who asked for it. A first release has no
 * earlier request, so nothing holds it here.
 *
 * An open item about two answers that disagree is refused before this (`earlierAnswerInConflict`).
 */
export async function earlierPayoutInTheWay(
  runtime: Pick<PayoutRuntime, 'releaseIntents' | 'reconciliation' | 'providerEvents'>,
  tx: Transaction,
  input: { readonly payoutId: string; readonly userId: string; readonly except?: string },
): Promise<Precondition | undefined> {
  const { payoutId, userId, except } = input;
  const earlier = (await runtime.releaseIntents.listReleaseIntents(tx, payoutId)).filter(
    (request) => request.operationId !== except,
  );
  if (earlier.length === 0) return undefined;
  for (const { operationId } of earlier) {
    if (!(await isSettled(tx, operationId))) return 'EARLIER_REQUEST_UNDECIDED';
  }
  // a report that names none of these requests is unexplained
  const reports = await runtime.providerEvents.listPayoutRequestReports(tx, payoutId);
  if (reports.some((r) => !earlier.some((request) => request.operationId === r.operationId))) {
    return 'EARLIER_REQUEST_UNDECIDED';
  }
  for (const { operationId } of earlier) {
    const about = reports.filter((r) => r.operationId === operationId);
    if (!(await reportsAllow(tx, operationId, about))) return 'EARLIER_REQUEST_UNDECIDED';
  }
  // OD-COM-002-04: whoever closed a conflict about this payout does not also send it again
  if (await runtime.reconciliation.closedPayoutConflict(tx, payoutId, userId)) {
    return 'SECOND_PERSON_NEEDED';
  }
  return undefined;
}
