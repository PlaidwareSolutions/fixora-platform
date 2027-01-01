import { type Money, compare, isZero, sum, zero } from '@fixora/money';

import type { Dispute, DisputeCheck, DisputeReport, Payment } from '../aggregates/model.js';
import type { DisputeCheckFinding } from '../value-objects/vocabulary.js';

type StageAndTime = Pick<DisputeReport, 'stage' | 'occurredAt'>;

/** When the provider first said the homeowner lost; `undefined` when no report says so. */
function firstWinAt(reports: readonly StageAndTime[]): number | undefined {
  const times = reports.filter((r) => r.stage === 'CLOSED_WON').map((r) => r.occurredAt.getTime());
  return times.length === 0 ? undefined : Math.min(...times);
}

const showsOpen = (stage: DisputeReport['stage']): boolean =>
  stage === 'OPENED' || stage === 'UPDATED' || stage === 'FUNDS_WITHDRAWN';

/** The stages that agree with a dispute the homeowner lost; the money comes back after the win. */
export const agreesWithWin = (stage: DisputeReport['stage']): boolean =>
  stage === 'CLOSED_WON' || stage === 'FUNDS_REINSTATED';

/**
 * Statement 2c: whether one of `shown` has the dispute open at or after the time `closings` say the
 * homeowner lost. That refuses the payout, so a person is told. Both lists are about one dispute.
 */
export function shownOpenAfterWin(
  shown: readonly StageAndTime[],
  closings: readonly StageAndTime[],
): boolean {
  const wonAt = firstWinAt(closings);
  return (
    wonAt !== undefined && shown.some((r) => showsOpen(r.stage) && r.occurredAt.getTime() >= wonAt)
  );
}

/** One dispute, judged by the provider's reports alone (statements 2a to 2c). */
function endedWon(dispute: Dispute, reports: readonly DisputeReport[]): boolean {
  if (dispute.status !== 'RESOLVED' || dispute.outcome !== 'WON') return false;
  const own = reports.filter((r) => r.providerReference === dispute.providerReference);
  const wonAt = firstWinAt(own);
  return (
    wonAt !== undefined &&
    own.every(
      (r) => agreesWithWin(r.stage) || (showsOpen(r.stage) && r.occurredAt.getTime() < wonAt),
    )
  );
}

/** Whether a report was received before a check started asking the provider. */
export const receivedBefore = (
  report: Pick<DisputeReport, 'receivedAt'>,
  startedAt: Date,
): boolean => report.receivedAt.getTime() < startedAt.getTime();

/**
 * The latest check says that the provider shows every dispute won. It outranks what was received
 * before it started; a report received since is judged on its own, and must agree and be about a
 * dispute the check covered. One received before it and saved only after its finding was made was not
 * seen, so the check no longer stands.
 */
export function checkStands(
  check: Pick<DisputeCheck, 'finding' | 'startedAt' | 'knownReports'>,
  reports: readonly DisputeReport[],
): boolean {
  if (check.finding !== 'ALL_WON') return false;
  const before = (r: DisputeReport) => receivedBefore(r, check.startedAt);
  const seen = reports.filter(before);
  if (seen.length !== check.knownReports) return false;
  const covered = new Set(seen.map((r) => r.providerReference));
  return reports.every(
    (r) =>
      before(r) ||
      (r.recorded &&
        r.providerReference !== null &&
        covered.has(r.providerReference) &&
        agreesWithWin(r.stage)),
  );
}

/**
 * COMMERCE-ONLY. The ended-dispute amendments of 2026-12-24 (`docs/04-domains/07-commerce.md`; plan
 * FIX-COM-005, sections G-COM-005-2 and G-COM-005-5), for TEST MONEY only: when disputes the
 * homeowner lost no longer refuse the payout. Pure. The provider names the outcome from the
 * merchant's side: `WON` means the homeowner lost and the charge stands.
 *
 * Deliberately strict: a refused payout can be looked at again, a wrong one cannot be taken back.
 * Without a check, the reports alone must leave no doubt. Once staff checked, the latest check
 * decides, also when it refuses what the reports alone would allow.
 */
export function disputeStands(
  payment: Payment,
  disputes: readonly Dispute[],
  reports: readonly DisputeReport[],
  check: DisputeCheck | null,
): boolean {
  if (payment.state !== 'DISPUTED' || disputes.length === 0) return false;
  // 2d: nobody still has one to look at
  if (reports.some((r) => r.itemOpen)) return false;
  if (check !== null) return checkStands(check, reports);
  const recorded = new Set(disputes.map((d) => d.providerReference));
  return (
    // 2b: each applied to a recorded dispute, or kept as a report about it; a closed item mends none
    reports.every(
      (r) => r.recorded && r.providerReference !== null && recorded.has(r.providerReference),
    ) && disputes.every((d) => endedWon(d, reports))
  );
}

/** One ended dispute, judged by its own reports: the provider names one outcome, and nothing contradicts it. */
function endedAs(
  dispute: Dispute,
  reports: readonly DisputeReport[],
): Dispute['outcome'] | undefined {
  if (dispute.status !== 'RESOLVED') return undefined;
  if (dispute.outcome === 'WON') return endedWon(dispute, reports) ? 'WON' : undefined;
  const closed = dispute.outcome === 'LOST' ? 'CLOSED_LOST' : 'CLOSED_OTHER';
  const own = reports.filter((r) => r.providerReference === dispute.providerReference);
  const closings = own.filter((r) => r.stage === closed);
  const endedAt = Math.min(...closings.map((r) => r.occurredAt.getTime()));
  const agrees = own.every(
    (r) =>
      r.stage === closed ||
      // the bank took the money: with a chargeback before or after it was lost, never with an inquiry
      (r.stage === 'FUNDS_WITHDRAWN' && closed === 'CLOSED_LOST') ||
      ((r.stage === 'OPENED' || r.stage === 'UPDATED') && r.occurredAt.getTime() <= endedAt),
  );
  return closings.length > 0 && agrees ? dispute.outcome : undefined;
}

/**
 * What a staff check says that the bank gave back, or `null` when it does not settle it. One that shows
 * every dispute won stands as it does for a payout. One that shows a loss stands until any report comes after it.
 */
function returnedByCheck(
  payment: Payment,
  check: DisputeCheck,
  reports: readonly DisputeReport[],
): Money | null {
  if (checkStands(check, reports)) return zero(payment.currency);
  return hasSeenAll(check, reports) ? check.returned : null;
}

/** Whether no report came, or was saved, after the check. */
const hasSeenAll = (
  check: Pick<DisputeCheck, 'startedAt' | 'knownReports'>,
  reports: readonly DisputeReport[],
): boolean =>
  reports.length === check.knownReports && reports.every((r) => receivedBefore(r, check.startedAt));

/**
 * G-COM-005-34 (b): the most that the disputes of a charge can have given back, when a check settles nothing because
 * the provider's list lacks one that Fixora knows (`mostOfList`). A bound only, never what the homeowner has
 * back. `null` while a person has an item about a dispute, or when a report came after the check.
 */
export const mostReturned = (
  check: DisputeCheck | null,
  reports: readonly DisputeReport[],
): Money | null =>
  check !== null && hasSeenAll(check, reports) && !reports.some((r) => r.itemOpen)
    ? check.most
    : null;

/** The provider's words for: the bank took the money of the charge. */
const TAKEN: readonly DisputeReport['stage'][] = ['CLOSED_LOST', 'FUNDS_WITHDRAWN'];

/** Whether a report ever said that the bank took the money of the charge back. */
export const isSaidTaken = (reports: readonly DisputeReport[]): boolean =>
  reports.some((report) => TAKEN.includes(report.stage));

/**
 * G-COM-005-34: whether the latest staff check holds the payout of a payment back that does not read `DISPUTED`.
 * Once staff asked, only the answer that the bank gave nothing back lets the payout go. Without a check this
 * holds nothing, and a payment that reads `DISPUTED` has its own rule (`disputeStands`).
 */
export function isHeldByCheck(
  payment: Payment,
  reports: readonly DisputeReport[],
  check: DisputeCheck | null,
): boolean {
  if (check === null || payment.state === 'DISPUTED') return false;
  const returned = returnedByCheck(payment, check, reports);
  return returned === null || !isZero(returned);
}

/**
 * G-COM-005-16: what the ended disputes of a charge gave back to the homeowner. The outcome is named from
 * Fixora's side: `LOST` means that the bank gave the disputed amount back, exactly that; `WON` that the charge
 * stands; `OTHER` that an inquiry ended without a chargeback. `null` while nobody can tell: one is open, a person
 * still has an item about one, two reports contradict each other, or a report was never recorded as a dispute,
 * whatever the payment's state and also when its item was closed. A staff check at the provider settles the last
 * two: the provider's own list says how each ended and for how much. Once there is a check, only the latest one
 * decides, as for a payout (`disputeStands`).
 */
export function returnedByDisputes(
  payment: Payment,
  disputes: readonly Dispute[],
  reports: readonly DisputeReport[],
  check: DisputeCheck | null,
): Money | null {
  if (reports.some((r) => r.itemOpen)) return null;
  // once staff checked, the latest check decides, also when it leaves open what the reports alone would answer
  if (check !== null) return returnedByCheck(payment, check, reports);
  if (reports.some((r) => !r.recorded)) return null;
  const lost: Money[] = [];
  for (const dispute of disputes) {
    const outcome = endedAs(dispute, reports);
    if (outcome === undefined) return null;
    if (outcome === 'LOST') lost.push(dispute.amount);
  }
  return sum(payment.currency, lost);
}

type ListedDispute = Pick<Dispute, 'amount' | 'providerReference'> & {
  readonly standing: 'OPEN' | 'WON' | 'LOST' | 'OTHER';
};

/**
 * What a check found: `listed` is every dispute the provider shows for the charge, or `null` when the
 * list was not read to its end. `known` is every dispute a report of the payment names. Anything but
 * exactly those, all won, says why the payout stays refused.
 */
export function disputeCheckFinding(
  listed: readonly Pick<ListedDispute, 'providerReference' | 'standing'>[] | null,
  known: ReadonlySet<string>,
): DisputeCheckFinding {
  if (listed === null) return 'NOT_READ';
  const shown = new Set(listed.map((d) => d.providerReference));
  if (listed.some((d) => !known.has(d.providerReference))) return 'UNKNOWN_DISPUTE';
  if (listed.length === 0 || [...known].some((reference) => !shown.has(reference))) {
    return 'MISSING_DISPUTE';
  }
  for (const standing of ['OPEN', 'LOST', 'OTHER'] as const) {
    if (listed.some((d) => d.standing === standing)) return standing;
  }
  return 'ALL_WON';
}

/**
 * What the bank gave back in all, by a list that shows exactly the known disputes and every one ended.
 * `noneIsNothing`: a list read to its end that shows no dispute at all says that the bank gave nothing back.
 */
export function returnedByList(
  payment: Pick<Payment, 'currency'>,
  listed: readonly ListedDispute[] | null,
  finding: DisputeCheckFinding,
  noneIsNothing = false,
): Money | null {
  if (noneIsNothing && listed?.length === 0) return zero(payment.currency);
  if (listed === null || !['ALL_WON', 'LOST', 'OTHER'].includes(finding)) return null;
  const lost = listed.filter((d) => d.standing === 'LOST').map((d) => d.amount);
  return lost.every((amount) => amount.currency === payment.currency)
    ? sum(payment.currency, lost)
    : null;
}

/**
 * The most that the disputes of a charge can have given back in all, by a list read to its end that lacks one
 * Fixora knows (G-COM-005-34 (b)): the highest amount that the reports name for each dispute, together. `null` for
 * every other finding, when a report names no dispute, no amount or another currency, and when the list shows a
 * dispute with more than was reported.
 */
export function mostOfList(
  payment: Pick<Payment, 'currency'>,
  reports: readonly Pick<DisputeReport, 'providerReference' | 'amount'>[],
  listed: readonly ListedDispute[] | null,
  finding: DisputeCheckFinding,
): Money | null {
  if (finding !== 'MISSING_DISPUTE' || listed === null || reports.length === 0) return null;
  const most = new Map<string, Money>();
  for (const { providerReference, amount } of reports) {
    if (providerReference === null || amount?.currency !== payment.currency) return null;
    const before = most.get(providerReference);
    if (before === undefined || compare(amount, before) > 0) most.set(providerReference, amount);
  }
  const isReported = ({ providerReference, amount }: ListedDispute): boolean => {
    const reported = most.get(providerReference);
    return reported?.currency === amount.currency && compare(amount, reported) <= 0;
  };
  return listed.every(isReported) ? sum(payment.currency, [...most.values()]) : null;
}
