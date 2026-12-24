import type { Dispute, DisputeReport, Payment } from '../aggregates/model.js';

type StageAndTime = Pick<DisputeReport, 'stage' | 'occurredAt'>;

/** When the provider first said the homeowner lost; `undefined` when no report says so. */
function firstWinAt(reports: readonly StageAndTime[]): number | undefined {
  const times = reports.filter((r) => r.stage === 'CLOSED_WON').map((r) => r.occurredAt.getTime());
  return times.length === 0 ? undefined : Math.min(...times);
}

const showsOpen = (stage: DisputeReport['stage']): boolean =>
  stage === 'OPENED' || stage === 'UPDATED' || stage === 'FUNDS_WITHDRAWN';

/**
 * Statement 2c: whether one of `shown` has the dispute open at or after the time `closings` say the
 * homeowner lost. That refuses the payout for good, so a person is told.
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

/**
 * COMMERCE-ONLY. The ended-dispute amendment of 2026-12-24 (`docs/04-domains/07-commerce.md`; plan
 * FIX-COM-005, section G-COM-005-2), for TEST MONEY only: when a dispute the homeowner lost no longer
 * refuses the payout. Pure. The provider names the outcome from the merchant's side: `WON` means the
 * homeowner lost and the charge stands.
 *
 * Deliberately strict: a refused payout can be looked at again, a wrong one cannot be taken back.
 */
export function disputeStands(
  payment: Payment,
  disputes: readonly Dispute[],
  reports: readonly DisputeReport[],
): boolean {
  const [dispute, second] = disputes;
  // 2a: exactly one recorded dispute, closed with the homeowner losing
  if (payment.state !== 'DISPUTED' || dispute === undefined || second !== undefined) return false;
  if (dispute.status !== 'RESOLVED' || dispute.outcome !== 'WON') return false;
  const wonAt = firstWinAt(reports);
  if (wonAt === undefined) return false;
  return reports.every(
    (report) =>
      // 2b: applied to that dispute, or kept as a report about it; a closed item does not mend one
      report.recorded &&
      report.providerReference === dispute.providerReference &&
      // 2d: nobody still has it to look at
      !report.itemOpen &&
      // 2c: nothing says otherwise. The return of the money agrees with the result
      (report.stage === 'CLOSED_WON' ||
        report.stage === 'FUNDS_REINSTATED' ||
        (showsOpen(report.stage) && report.occurredAt.getTime() < wonAt)),
  );
}
