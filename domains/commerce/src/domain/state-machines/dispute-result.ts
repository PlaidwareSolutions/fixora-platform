import type { Dispute, DisputeReport, Payment } from '../aggregates/model.js';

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
  const closings = reports.filter((report) => report.stage === 'CLOSED_WON');
  if (closings.length === 0) return false;
  const closedAt = Math.min(...closings.map((report) => report.occurredAt.getTime()));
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
        ((report.stage === 'OPENED' ||
          report.stage === 'UPDATED' ||
          report.stage === 'FUNDS_WITHDRAWN') &&
          report.occurredAt.getTime() < closedAt)),
  );
}
