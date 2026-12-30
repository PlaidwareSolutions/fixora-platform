import { type MoneyWire, toWire } from '@fixora/money';

import type { Transaction } from '@fixora/platform-database';

import type {
  PayeeKeptHoldDecision,
  PayeeWaitingPay,
  PayoutRepository,
} from '../../domain/aggregates/model.js';
import type { PayoutState } from '../../domain/value-objects/vocabulary.js';
import { isGivenBack } from '../commands/given-back.js';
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
  /** Jobs whose pay waits for a decision of a person at Fixora, newest first (G-COM-005-16). */
  readonly pay_waiting: readonly PayWaitingDto[];
}

/** The card payment of the job was not the ordinary one. Never the homeowner's amounts, or what went wrong. */
export interface PayWaitingDto {
  readonly work_order_id: string;
  readonly since: string;
}

/**
 * What was decided about the card payment of a job that was not completed. Never who decided it, or why, and
 * never what the homeowner was charged or got back: a company sees its own payout amounts only (OD-W6-20 option
 * A). A payout of the job, if there is one, is in `payouts` with its amount.
 */
export interface UnfinishedJobDto {
  readonly work_order_id: string;
  readonly outcome: 'NOTHING_CHARGED' | 'CHARGED' | 'BEING_CHARGED' | 'BEING_CHECKED';
  readonly decided_at: string;
}

export interface ContractorPayoutsRuntime extends CommerceRuntime {
  readonly payoutRecords: PayoutRepository;
}

/** What was really charged comes first: a hold that staff freed can turn out to be charged. */
function outcomeOf({
  decision,
  paymentState,
  charged,
  withPerson,
}: PayeeKeptHoldDecision): UnfinishedJobDto['outcome'] {
  if (charged) return 'CHARGED';
  // the provider refused the request, or nobody knows its answer
  const asked = paymentState === 'CAPTURE_PENDING' || paymentState === 'VOID_PENDING';
  if (asked && withPerson) return 'BEING_CHECKED';
  // a release, or the hold ended before the charge was made: nothing was taken
  return decision.charge === null || paymentState === 'AUTH_FAILED'
    ? 'NOTHING_CHARGED'
    : 'BEING_CHARGED';
}

/** What staff decided, and what the provider had charged before anybody did, newest first. */
async function unfinishedJobsOf(
  runtime: ContractorPayoutsRuntime,
  tx: Transaction,
  contractor: string,
): Promise<readonly UnfinishedJobDto[]> {
  const decided = await runtime.keptHolds.listDecisionsOfPayee(tx, contractor, PAYOUT_REPORT_LIMIT);
  const reported = await runtime.keptHolds.listReportedChargesOfPayee(
    tx,
    contractor,
    PAYOUT_REPORT_LIMIT,
  );
  const rows: readonly UnfinishedJobDto[] = [
    ...decided.flatMap((row) =>
      row.decision.decidedAt === null
        ? []
        : [
            {
              work_order_id: row.workOrderId,
              outcome: outcomeOf(row),
              decided_at: row.decision.decidedAt.toISOString(),
            },
          ],
    ),
    ...reported.map((charge) => ({
      work_order_id: charge.workOrderId,
      outcome: 'CHARGED' as const,
      decided_at: charge.capturedAt.toISOString(),
    })),
  ]
    .sort((a, b) => b.decided_at.localeCompare(a.decided_at))
    .slice(0, PAYOUT_REPORT_LIMIT);
  return Object.freeze(rows.map((row) => Object.freeze(row)));
}

/**
 * One row for each job, newest first. A charge beside another payment holds nothing up once the homeowner
 * certainly has it back, by refunds or by a lost dispute; one refund that failed since, and it does again.
 * Those that were given back never leave the list, so it is read page by page until `limit` jobs really wait or
 * no row is left: they take nobody's place.
 */
export async function payWaitingOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  contractor: string,
  limit = PAYOUT_REPORT_LIMIT,
): Promise<readonly PayWaitingDto[]> {
  const waiting = new Map<string, PayWaitingDto>();
  let page: readonly PayeeWaitingPay[];
  let after: PayeeWaitingPay | undefined;
  do {
    page = await runtime.keptHolds.listWaitingPayOfPayee(tx, contractor, limit, after);
    for (const row of page) {
      after = row;
      if (waiting.size === limit || waiting.has(row.workOrderId)) continue;
      if (row.besideLive) {
        const beside = await runtime.payments.loadPayment(tx, row.paymentId);
        if (beside !== undefined && (await isGivenBack(runtime, tx, beside))) continue;
      }
      waiting.set(
        row.workOrderId,
        Object.freeze({ work_order_id: row.workOrderId, since: row.since.toISOString() }),
      );
    }
  } while (page.length === limit && waiting.size < limit);
  return Object.freeze([...waiting.values()].sort((a, b) => b.since.localeCompare(a.since)));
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
      unfinished_jobs: await unfinishedJobsOf(runtime, tx, contractor),
      pay_waiting: await payWaitingOf(runtime, tx, contractor),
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
