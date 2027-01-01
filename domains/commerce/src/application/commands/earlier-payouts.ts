import type { Transaction } from '@fixora/platform-database';
import {
  findCallOfAnswer,
  listOwnAnswers,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  PayoutReleaseIntent,
  PayoutRequestReport,
  UnplacedPayoutReport,
} from '../../domain/aggregates/model.js';
import type { Precondition } from '../../domain/state-machines/common.js';
import { type Claimed, claimedReports, isOwnAnswerDoubted } from './payout-claims.js';
import type { PayoutRuntime } from './payout-commands.js';
import { failureCoversEveryPayout, payoutFailureConfirmed } from './payout-stuck.js';

/**
 * Whether the provider call of an earlier request can still turn out to have paid (G-COM-002-19). The
 * payout is `FAILED`, so the provider said that it did not arrive; but a report can say so before the
 * call itself answers, and the call may then answer that it paid. It is settled when
 *
 * - it was never sent; or
 * - it answered for itself. "Pending" and "succeeded" name the payout that was reported failed
 *   afterwards; when they name another one, a `PROVIDER_ANSWER_CONFLICT` item is opened. A refusal says
 *   nothing about another attempt, so a call sent more than once needs an own answer to EVERY attempt
 *   (G-COM-005-19). An attempt that never answered, or whose answer was not kept, leaves it open; or
 * - no answer can come any more and it was sent once: the reported failure is then the provider's
 *   confirmation. Fixora's own lookup that finds nothing reports no failure, so it never gets here.
 */
async function isSettled(tx: Transaction, operationId: string): Promise<boolean> {
  const call = await readPaymentCallStanding(tx, operationId);
  if (call === undefined) return true;
  if (call.ownAnswer === 'PENDING' || call.ownAnswer === 'SUCCEEDED') return true;
  if (call.attempts === 1) return !call.answerExpected;
  // one answer is kept for each attempt, never two
  return (await listOwnAnswers(tx, operationId)).length === call.attempts;
}

/**
 * Whether each payout these reports name failed at last and none was ever paid; none unnamed. So must
 * every payout in `named`, which the request's own answers name: the failure of another one says
 * nothing about it.
 */
function everyPayoutFailed(
  reports: readonly PayoutRequestReport[],
  named: readonly string[],
): boolean {
  const last = new Map<string, PayoutRequestReport['outcome']>();
  for (const { subject, outcome, providerReference } of reports) {
    if (providerReference === null) return false;
    if (subject === 'PAYOUT_PAID' && outcome !== 'DECLINED') return false;
    last.set(providerReference, outcome);
  }
  if (named.some((providerReference) => !last.has(providerReference))) return false;
  return [...last.values()].every((outcome) => outcome === 'DECLINED');
}

/**
 * Whether an attempt of this request may have made a payout that nobody named (G-COM-005-19). The
 * provider answers a repeated request number with its first result, so one payout stands for every
 * attempt. Two different payouts show that it did not do so here: each attempt can then have made one
 * of its own, and more attempts than payouts leave one unexplained.
 */
async function attemptUnexplained(
  tx: Transaction,
  operationId: string,
  reports: readonly PayoutRequestReport[],
): Promise<boolean> {
  const payouts = new Set(await payoutsNamedByCall(tx, operationId));
  for (const { providerReference } of reports) {
    if (providerReference !== null) payouts.add(providerReference);
  }
  const call = await readPaymentCallStanding(tx, operationId);
  return call !== undefined && payouts.size > 1 && call.attempts > payouts.size;
}

/**
 * Whether what the provider said about this request still allows a new one: its reports, in the order
 * it dates them, and the call's own answers. A person who closed the alert about a statement does not
 * make the statement go away:
 *
 * - a request that was never sent, or was sent once and not taken: any report speaks against that;
 * - one its own call declined, or did not take at the last of several attempts: every payout that a
 *   report names must have failed, by the last report about that payout, and none may ever have been
 *   reported paid (G-COM-005-19). A report that names no payout speaks against that, and so does an
 *   own answer to any attempt that a payout was made. After several attempts such a failure must have
 *   been reported, also for each payout that an own answer names while it says "declined"; one that was
 *   declined at its only attempt needs none. The same holds for a call sent more than once that a
 *   report settled while an attempt was out, when the last answer, which is only kept, is such a "no".
 *   A last "pending" or "succeeded" is judged as any other request (G-COM-005-32);
 * - any other: a payout reported as paid counts as failed only by a later report about that same
 *   payout. One that was made, by a report or by the call's own answer, counts as failed once a failure
 *   names it, or when it is the only one and no failure names any. One request can turn out to have
 *   two payouts; the failure of one says nothing about the other.
 *
 * A doubted report (G-COM-005-56) speaks against it in every case: it does not say whose payout it is about.
 */
async function statementsAllow(
  tx: Transaction,
  operationId: string,
  reports: readonly (PayoutRequestReport & Claimed)[],
): Promise<boolean> {
  if (reports.some((report) => report.doubted)) return false;
  const call = await readPaymentCallStanding(tx, operationId);
  if (call === undefined || (call.ownAnswer === 'NOT_APPLIED' && call.attempts === 1)) {
    return reports.length === 0;
  }
  const made = new Set<string | null>();
  const answers = await listOwnAnswers(tx, operationId);
  for (const { state, providerReference } of answers) {
    if (state === 'PENDING' || state === 'SUCCEEDED') made.add(providerReference);
  }
  // a report settled the call while a later attempt was out: its own answer is kept, not on the call
  const lastKept = answers.at(-1)?.state;
  const refusedLate =
    call.attempts > 1 &&
    call.ownAnswer === null &&
    lastKept !== undefined &&
    lastKept !== 'PENDING' &&
    lastKept !== 'SUCCEEDED';
  if (call.ownAnswer === 'DECLINED' || call.ownAnswer === 'NOT_APPLIED' || refusedLate) {
    if (made.size > 0) return false;
    if (call.attempts === 1 && reports.every(({ outcome }) => outcome === 'DECLINED')) return true;
    return (
      reports.length > 0 && everyPayoutFailed(reports, await payoutsNamedByCall(tx, operationId))
    );
  }
  const failed = new Set<string>();
  // read at the provider and confirmed by a person, or reported: the record names what failed
  const recorded = await readPaymentCall(tx, operationId);
  const named = recorded?.status === 'DECLINED' ? recorded.fact.providerReference : null;
  if (named !== null) failed.add(named);
  for (const { outcome, providerReference } of reports) {
    if (outcome === 'DECLINED' && providerReference !== null) failed.add(providerReference);
  }
  for (const [at, { outcome, subject, providerReference }] of reports.entries()) {
    if (outcome === 'DECLINED') continue;
    if (subject !== 'PAYOUT_PAID') {
      made.add(providerReference);
      continue;
    }
    const failedLater = reports
      .slice(at + 1)
      .some((r) => r.outcome === 'DECLINED' && r.providerReference === providerReference);
    if (providerReference === null || !failedLater) return false;
  }
  if (failed.size === 0) return made.size <= 1;
  return [...made].every((reference) => reference !== null && failed.has(reference));
}

/**
 * The provider payouts that the call itself names, by any kept answer or by its record. The provider's
 * own "paid" and "failed" reports carry no request, so they are recognised by the payout (G-COM-002-20).
 */
async function payoutsNamedByCall(
  tx: Transaction,
  operationId: string,
): Promise<readonly string[]> {
  const recorded = await readPaymentCall(tx, operationId);
  const ofRecord =
    recorded?.status === 'SUCCEEDED' || recorded?.status === 'DECLINED'
      ? (recorded.fact?.providerReference ?? null)
      : null;
  const ofAnswers = (await listOwnAnswers(tx, operationId)).map((one) => one.providerReference);
  return [...new Set([ofRecord, ...ofAnswers])].filter((reference) => reference !== null);
}

async function payoutsNamedByCalls(
  tx: Transaction,
  requests: readonly { readonly operationId: string }[],
): Promise<readonly { readonly operationId: string; readonly providerReference: string }[]> {
  const named = [];
  for (const { operationId } of requests) {
    for (const providerReference of await payoutsNamedByCall(tx, operationId)) {
      named.push({ operationId, providerReference });
    }
  }
  return named;
}

/** Every report about one of the payout's requests, or about a provider payout known for one. */
export async function reportsAboutPayout(
  runtime: Pick<PayoutRuntime, 'releaseIntents' | 'providerEvents'>,
  tx: Transaction,
  payoutId: string,
): Promise<readonly PayoutRequestReport[]> {
  const requests = await runtime.releaseIntents.listReleaseIntents(tx, payoutId);
  const named = await payoutsNamedByCalls(tx, requests);
  return runtime.providerEvents.listPayoutRequestReports(tx, payoutId, named);
}

/**
 * Why a payout that failed may not be asked for or sent again, or `undefined` when it may. Asked when
 * staff press retry, again before the send and in its claim, because news can arrive in between.
 * `except` is the request about to be sent; `userId` is who asked for it. A first release has no
 * earlier request, so nothing holds it here.
 *
 * An open item about two answers that disagree is refused before this (`earlierAnswerInConflict`).
 * `userId` undefined: the staff view asks about the payout alone, before anybody presses.
 */
export async function earlierPayoutInTheWay(
  runtime: Pick<
    PayoutRuntime,
    'releaseIntents' | 'reconciliation' | 'providerEvents' | 'payoutReviews'
  >,
  tx: Transaction,
  input: {
    readonly payoutId: string;
    readonly userId: string | undefined;
    readonly except?: string;
    /** `except` was sent before, so that send counts as an earlier one for `unplacedReports`. */
    readonly resent?: boolean;
    /** Only what `userId` did since this repeat was asked for refuses them (G-COM-005-23). */
    readonly sinceRepeatId?: string;
  },
): Promise<Precondition | undefined> {
  const { payoutId, userId, sinceRepeatId } = input;
  const { confirmed, undecided, unexplained } = await judgeEarlierRequests(runtime, tx, input);
  if (undecided.length > 0 || unexplained) return 'EARLIER_REQUEST_UNDECIDED';
  const unplaced = await unplacedReports(runtime, tx, input);
  if (unplaced.some((report) => report.waits)) return 'PAYOUT_REPORT_UNMATCHED';
  if (userId === undefined) return undefined;
  // G-COM-002-20 part 3: whoever closed the item about such a report does not also send the payout again
  if (unplaced.some((report) => report.closedByUserIds.includes(userId))) {
    return 'SECOND_PERSON_NEEDED';
  }
  // G-COM-005-9: whoever confirmed that a request failed does not also send the payout again
  for (const operationId of confirmed) {
    if (
      await runtime.reconciliation.closedItemOfOperation(tx, operationId, userId, sinceRepeatId)
    ) {
      return 'SECOND_PERSON_NEEDED';
    }
  }
  // OD-COM-002-04: whoever closed a conflict about this payout does not also send it again
  if (
    (await hasOtherRequests(runtime, tx, input)) &&
    (await runtime.reconciliation.closedPayoutConflict(tx, payoutId, userId, sinceRepeatId))
  ) {
    return 'SECOND_PERSON_NEEDED';
  }
  return undefined;
}

/** Clocks differ: a report dated this much before the request still counts as not older. */
const REPORT_CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * G-COM-002-20 part 3: the reports that this company was, or may have been, paid, and that name neither a
 * request of Fixora nor a payout Fixora knows. One that is not older than the first request of this payout
 * that was sent may be about it, whatever its amount. It waits until it is joined to a request, or until a
 * person has looked at the provider and closed its item with a reason.
 *
 * A request that is sent again (`resent`) counts itself: its own first send may have paid. A first send
 * has nothing before it, so it is not held.
 *
 * A report of an account Fixora does not hold stops nothing: it is not this company's.
 */
async function unplacedReports(
  runtime: Pick<PayoutRuntime, 'releaseIntents' | 'providerEvents'>,
  tx: Transaction,
  input: {
    readonly payoutId: string;
    readonly except?: string;
    readonly resent?: boolean;
    readonly sinceRepeatId?: string;
  },
): Promise<readonly UnplacedPayoutReport[]> {
  // oldest first; one that was never sent cannot have paid
  let first: PayoutReleaseIntent | undefined;
  for (const request of await runtime.releaseIntents.listReleaseIntents(tx, input.payoutId)) {
    if (request.operationId === input.except && input.resent !== true) continue;
    if ((await readPaymentCallStanding(tx, request.operationId)) === undefined) continue;
    first = request;
    break;
  }
  if (first === undefined) return [];
  const { provider, payeeProviderReferenceId, askedAt } = first;
  const reports = await runtime.providerEvents.listUnplacedPayoutReports(tx, {
    provider,
    payeeProviderReferenceId,
    since: new Date(askedAt.getTime() - REPORT_CLOCK_TOLERANCE_MS),
    ...(input.sinceRepeatId === undefined ? {} : { sinceRepeatId: input.sinceRepeatId }),
  });
  const unplaced: UnplacedPayoutReport[] = [];
  for (const report of reports) {
    const { providerReference } = report;
    const known =
      providerReference !== null &&
      ((await runtime.providerEvents.findPayoutRequestOfReference(tx, {
        provider,
        providerReference,
      })) ??
        (await findCallOfAnswer(tx, { provider, operation: 'createPayout', providerReference })));
    if (known === false || known === undefined) unplaced.push(report);
  }
  return unplaced;
}

async function hasOtherRequests(
  runtime: Pick<PayoutRuntime, 'releaseIntents'>,
  tx: Transaction,
  input: { readonly payoutId: string; readonly except?: string },
): Promise<boolean> {
  const requests = await runtime.releaseIntents.listReleaseIntents(tx, input.payoutId);
  return requests.some((request) => request.operationId !== input.except);
}

/**
 * Which requests of the payout may still turn out to have paid. `except` is not one of them: it is about
 * to be sent. `judged` is one that a person reads at the provider: it is not judged here, but the
 * payouts it names are known.
 */
export async function judgeEarlierRequests(
  runtime: Pick<
    PayoutRuntime,
    'releaseIntents' | 'reconciliation' | 'providerEvents' | 'payoutReviews'
  >,
  tx: Transaction,
  input: {
    readonly payoutId: string;
    readonly except?: string;
    readonly judged?: string;
    readonly itemsAside?: boolean;
  },
): Promise<{
  /** Those whose failure a person confirmed at the provider. */
  readonly confirmed: readonly string[];
  readonly undecided: readonly string[];
  /** A report about the payout names none of its requests. */
  readonly unexplained: boolean;
}> {
  const { payoutId, except, judged } = input;
  const known = (await runtime.releaseIntents.listReleaseIntents(tx, payoutId)).filter(
    (request) => request.operationId !== except,
  );
  if (known.length === 0)
    return Object.freeze({ confirmed: [], undecided: [], unexplained: false });
  const earlier = known.filter((request) => request.operationId !== judged);
  // G-COM-005-9: a person read every payout named for this request at the provider, all had failed, and
  // nothing said otherwise since. That answers its reports and its own answers
  const confirmed = new Set<string>();
  const whole = new Set<string>();
  for (const request of earlier) {
    if (!(await payoutFailureConfirmed(runtime, tx, request, input.itemsAside))) continue;
    confirmed.add(request.operationId);
    if (await failureCoversEveryPayout(runtime, tx, request, input.itemsAside)) {
      whole.add(request.operationId);
    }
  }
  // a report that names none of these requests, nor a payout known for one, is unexplained
  const reports = await runtime.providerEvents.listPayoutRequestReports(
    tx,
    payoutId,
    await payoutsNamedByCalls(tx, known),
  );
  const unexplained = reports.some(
    (r) => !known.some((request) => request.operationId === r.operationId),
  );
  const undecided: string[] = [];
  for (const { operationId, provider } of earlier) {
    const own = await payoutsNamedByCall(tx, operationId);
    const about = await claimedReports(
      runtime,
      tx,
      { operationId, provider },
      own,
      reports.filter((r) => r.operationId === operationId),
    );
    // also when a person confirmed the failure: they read the payouts that were named, not this one,
    // unless the provider's whole list was read
    const decided =
      (whole.has(operationId) || !(await attemptUnexplained(tx, operationId, about))) &&
      (confirmed.has(operationId) ||
        // its own answer proves nothing while another request's answer names the same payout (G-COM-005-56)
        (!(await isOwnAnswerDoubted(runtime, tx, { operationId, provider }, own)) &&
          (await isSettled(tx, operationId)) &&
          (await statementsAllow(tx, operationId, about))));
    if (!decided) undecided.push(operationId);
  }
  return Object.freeze({ confirmed: [...confirmed], undecided, unexplained });
}
