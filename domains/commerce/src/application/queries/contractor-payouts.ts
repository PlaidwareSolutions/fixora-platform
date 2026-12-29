import { type MoneyWire, toWire } from '@fixora/money';

import type { PayeeKeptHoldDecision, PayoutRepository } from '../../domain/aggregates/model.js';
import type { PayoutState } from '../../domain/value-objects/vocabulary.js';
import { type CommerceRuntime, readId, requireDatabase } from '../commands/runtime.js';

/**
 * `GetContractorPayouts` (FIX-CON-010 plan D-2 to D-6; Commerce section 8 and its amendment of
 * 2026-12-01; OD-W6-20 option A under FD-11): the payouts Commerce records **paid to the company**
 * the route names, newest recorded first, each with its state and the amount paid out. The route
 * authorised the caller's `contractor.payout-report.read` in that company (held by
 * `contractor_admin` only); the payee filter in SQL keeps every other company's payout out. No payee
 * share, processing fee, platform fee, payment, provider or reference is read or answered. An empty
 * list is "no payout recorded" (G-COM-002-6: in every environment today).
 */

/** An engineering bound on one answer (no reconciliation period or page size is decided). */
export const PAYOUT_REPORT_LIMIT = 100;

export interface ContractorPayoutDto {
  readonly payout_id: string;
  readonly work_order_id: string;
  readonly status: PayoutState;
  readonly status_changed_at: string;
  readonly recorded_at: string;
  /** What is paid out to the company. */
  readonly amount: MoneyWire;
}

export interface ContractorPayoutsDto {
  readonly contractor_id: string;
  /** When Commerce read the payouts. */
  readonly as_of: string;
  /** True when the company has older payouts than the answer lists. */
  readonly has_more: boolean;
  readonly payouts: readonly ContractorPayoutDto[];
  /** What Fixora decided about jobs that ended unfinished, newest first (FIX-COM-005 box 4). */
  readonly unfinished_jobs: readonly UnfinishedJobDto[];
}

/** Whether the homeowner's card was charged for work that was not completed. Never who decided it, or why. */
export interface UnfinishedJobDto {
  readonly work_order_id: string;
  readonly outcome: 'NOTHING_CHARGED' | 'CHARGED' | 'BEING_CHARGED';
  /** What the homeowner is charged; `null` when nothing is. No payout follows from it yet. */
  readonly amount: MoneyWire | null;
  readonly decided_at: string;
}

export interface ContractorPayoutsRuntime extends CommerceRuntime {
  readonly payoutRecords: PayoutRepository;
}

function toUnfinishedJob({
  decision,
  workOrderId,
  paymentState,
}: PayeeKeptHoldDecision): readonly UnfinishedJobDto[] {
  if (decision.decidedAt === null) return [];
  // the hold ended before the charge was made, so nothing was taken
  const charge = paymentState === 'AUTH_FAILED' ? null : decision.charge;
  return [
    Object.freeze({
      work_order_id: workOrderId,
      outcome:
        charge === null
          ? ('NOTHING_CHARGED' as const)
          : paymentState === 'CAPTURE_PENDING'
            ? ('BEING_CHARGED' as const)
            : ('CHARGED' as const),
      amount: charge === null ? null : toWire(charge.amount),
      decided_at: decision.decidedAt.toISOString(),
    }),
  ];
}

export async function getContractorPayouts(
  runtime: ContractorPayoutsRuntime,
  contractorId: unknown,
): Promise<ContractorPayoutsDto> {
  const contractor = readId(contractorId, 'contractor_id');
  return requireDatabase(runtime).transaction(async (tx) => {
    const asOf = runtime.clock();
    const rows = await runtime.payoutRecords.listPayoutsOfPayee(
      tx,
      contractor,
      PAYOUT_REPORT_LIMIT + 1,
    );
    return Object.freeze({
      contractor_id: contractor,
      as_of: asOf.toISOString(),
      has_more: rows.length > PAYOUT_REPORT_LIMIT,
      unfinished_jobs: Object.freeze(
        (await runtime.keptHolds.listDecisionsOfPayee(tx, contractor, PAYOUT_REPORT_LIMIT)).flatMap(
          toUnfinishedJob,
        ),
      ),
      payouts: Object.freeze(
        rows.slice(0, PAYOUT_REPORT_LIMIT).map((row) =>
          Object.freeze({
            payout_id: row.payoutId,
            work_order_id: row.workOrderId,
            status: row.state,
            status_changed_at: row.stateChangedAt.toISOString(),
            recorded_at: row.createdAt.toISOString(),
            amount: toWire(row.amount),
          }),
        ),
      ),
    });
  });
}
