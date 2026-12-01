import type { PayoutRepository } from '../../domain/aggregates/model.js';
import type { PayoutState } from '../../domain/value-objects/vocabulary.js';
import {
  type CommerceRuntime,
  notParticipant,
  portUnavailable,
  readId,
  requireDatabase,
} from '../commands/runtime.js';
import type { TechnicianCompletedWork, TechnicianWorkPort } from '../ports/ports.js';

/**
 * `GetTechnicianEarnings` (FIX-TECH-013 plan D-2 to D-8; Commerce section 8 and its amendment of
 * 2026-12-01; OD-W6-20 option A under FD-11): the caller's own completed jobs in one contractor
 * company, each with the state of every payout of that job **paid to that company**, as Commerce
 * records it. **Status only**: the payee is the contractor company, never the technician (FD-11), so
 * no amount, share, fee, currency, payment, payout id, provider or payee reference is read or
 * answered. Nothing is derived: an empty `payouts` list is "no payout recorded" (G-COM-002-6: in
 * every environment today). The route authorised the caller's `technician.self.earnings.read` in
 * the company; this query narrows to the caller's own `ACTIVE` technician rows there (the port) and
 * answers anyone else as the non-participant.
 */

/** The technician lists' newest-50 shape (`LIST_LIMIT`, FIX-FUL-002, FIX-SVC-002). */
export const EARNINGS_JOB_LIMIT = 50;

export interface EarningsPayoutDto {
  readonly status: PayoutState;
  readonly status_changed_at: string;
}

export interface EarningsJobDto {
  readonly work_order_id: string;
  readonly completed_at: string;
  readonly payouts: readonly EarningsPayoutDto[];
}

export interface TechnicianEarningsDto {
  readonly contractor_id: string;
  /** When Commerce read the payouts (the screen's "as of"; the reads are not one snapshot). */
  readonly as_of: string;
  /** True when the caller completed more jobs in this company than the answer lists. */
  readonly has_more: boolean;
  readonly jobs: readonly EarningsJobDto[];
}

export interface EarningsRuntime extends CommerceRuntime {
  readonly payoutRecords: PayoutRepository;
  /** Supply and Service Execution through the composition; absent: unavailable (fail closed). */
  readonly technicianWork: TechnicianWorkPort | undefined;
}

async function completedWorkOf(
  runtime: EarningsRuntime,
  userId: string,
  contractorId: string,
): Promise<readonly TechnicianCompletedWork[]> {
  if (runtime.technicianWork === undefined) throw portUnavailable();
  let work: readonly TechnicianCompletedWork[] | null;
  try {
    work = await runtime.technicianWork.completedWorkOf(
      userId,
      contractorId,
      EARNINGS_JOB_LIMIT + 1,
    );
  } catch {
    throw portUnavailable();
  }
  // no ACTIVE technician row of the caller in this company: the one non-participant answer
  if (work === null) throw notParticipant();
  if (!Array.isArray(work)) throw portUnavailable();
  return work as readonly TechnicianCompletedWork[];
}

export async function getTechnicianEarnings(
  runtime: EarningsRuntime,
  viewer: { readonly userId: string },
  contractorId: unknown,
): Promise<TechnicianEarningsDto> {
  const contractor = readId(contractorId, 'contractor_id');
  const userId = readId(viewer.userId, 'user_id');
  // the other domains' reads first, outside Commerce's transaction (ADR-0011 T2)
  const work = await completedWorkOf(runtime, userId, contractor);
  const listed = work.slice(0, EARNINGS_JOB_LIMIT);
  return requireDatabase(runtime).transaction(async (tx) => {
    const asOf = runtime.clock();
    const statuses = await runtime.payoutRecords.listPayoutStatusesForWorkOrders(
      tx,
      listed.map((job) => job.workOrderId),
      contractor,
    );
    return Object.freeze({
      contractor_id: contractor,
      as_of: asOf.toISOString(),
      has_more: work.length > EARNINGS_JOB_LIMIT,
      jobs: Object.freeze(
        listed.map((job) =>
          Object.freeze({
            work_order_id: job.workOrderId,
            completed_at: job.completedAt.toISOString(),
            payouts: Object.freeze(
              statuses
                .filter((payout) => payout.workOrderId === job.workOrderId)
                .map((payout) =>
                  Object.freeze({
                    status: payout.state,
                    status_changed_at: payout.stateChangedAt.toISOString(),
                  }),
                ),
            ),
          }),
        ),
      ),
    });
  });
}
