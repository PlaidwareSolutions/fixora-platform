import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  EndedAssignmentStatus,
  EndedAssignmentWorkOrderListDto,
} from '../../domain/aggregates/dto.js';
import type { RejectionPathChoice, WorkOrder } from '../../domain/aggregates/model.js';
import {
  rejectedChange,
  rejectionPathAwaitingConfirmation,
} from '../../domain/state-machines/child-writes.js';
import { STAFF_CLOSABLE_STATES } from '../../domain/state-machines/transitions.js';
import { closeAfterAssignmentEnded } from '../../domain/state-machines/work-order-operations.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { closeReasonsOf } from '../commands/ended-assignment-close.js';
import { type ServiceRuntime, requestInvalid } from '../commands/runtime.js';
import { LIST_LIMIT } from './queries.js';

/**
 * OD-SVC-003-02 D-8, D-9 (founder round 21: "until an operations screen exists, the named engineer
 * finds these work orders through a staff list", the OD-W5-02 path), widened by OD-SVC-003-05
 * option A (founder round 25; plan section 8, D-R5): the work orders in any state before completion
 * (`STAFF_CLOSABLE_STATES`) after Fulfillment ended their assignment, which the staff close accepts. Staff
 * only (the route's `work-order.staff-read`), audited. Built as `listUnconfirmedRejectionPaths`: the
 * candidates and what awaits a person are read in one transaction (three set reads and the audit
 * row); the Fulfillment and Supply facts are read after it closed, and the close's own pure rule,
 * `closeAfterAssignmentEnded`, decides each row (lesson 7).
 */

export interface CloseCandidateRow {
  readonly workOrder: WorkOrder;
  /** What `rejectionPathAwaitingConfirmation` answers for the latest rejection, as the close reads it. */
  readonly awaiting: RejectionPathChoice | undefined;
}

export interface CloseCandidatePage {
  readonly rows: readonly CloseCandidateRow[];
  readonly nextAfter: string | null;
}

/** The read inside the transaction, with its audit row (D-9). */
export async function listCloseCandidates(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewerUserId: string,
  after?: string,
): Promise<CloseCandidatePage> {
  if (after !== undefined && !isUuid(after)) throw requestInvalid(['after']);
  if (!isUuid(viewerUserId)) throw new TypeError('listCloseCandidates: viewer must be a uuid');
  const candidates = await runtime.scopeChanges.listCloseCandidates(
    tx,
    LIST_LIMIT + 1,
    STAFF_CLOSABLE_STATES,
    after,
  );
  const page = candidates.slice(0, LIST_LIMIT);
  const rows = page.map((candidate): CloseCandidateRow => {
    const rejected = rejectedChange({ changes: candidate.changes });
    const choice =
      rejected === undefined
        ? undefined
        : candidate.choices.find((c) => c.scopeChangeId === rejected.id);
    return Object.freeze({
      workOrder: candidate.workOrder,
      awaiting: rejectionPathAwaitingConfirmation(
        candidate.workOrder,
        { changes: candidate.changes },
        choice,
      ),
    });
  });
  await runtime.audit(tx, {
    actor: { type: 'user', id: viewerUserId },
    action: 'work-order.ended-assignment.list',
    after: { candidates: page.length, after: after ?? null },
  });
  return Object.freeze({
    rows: Object.freeze(rows),
    nextAfter: candidates.length > LIST_LIMIT ? (page.at(-1)?.workOrder.id ?? null) : null,
  });
}

type Decided =
  | { readonly shown: false }
  | {
      readonly shown: true;
      readonly status: EndedAssignmentStatus;
      readonly endedAt: Date | null;
      readonly endReason: string | null;
    };

/**
 * After the transaction closed: per row the assignment, then the technician row's owner and the
 * request (the facts the close needs to prove anyone independent). The close's pure rule decides:
 * a row it refuses (the assignment live, a `CANCEL` awaiting its confirmation) is not shown; a row
 * whose facts could not be read, or whose technician row or request is unknown, is `UNKNOWN`.
 */
export async function withEndedAssignmentStatus(
  runtime: ServiceRuntime,
  page: CloseCandidatePage,
): Promise<EndedAssignmentWorkOrderListDto> {
  const decide = async (row: CloseCandidateRow): Promise<Decided> => {
    const { workOrder } = row;
    const unknown = { shown: true, status: 'UNKNOWN', endedAt: null, endReason: null } as const;
    if (runtime.fulfillment === undefined || runtime.technicians === undefined) return unknown;
    let assignment;
    try {
      assignment = await runtime.fulfillment.assignment(workOrder.assignmentId);
    } catch {
      return unknown;
    }
    if (assignment === null) return unknown;
    try {
      closeAfterAssignmentEnded(workOrder, {
        assignment: {
          assignmentId: assignment.assignmentId,
          endedAt: assignment.endedAt,
          endReason: assignment.endReason,
        },
        awaiting: row.awaiting,
      });
    } catch (error) {
      // the rule refuses: not stranded (a live assignment, a CANCEL awaiting its confirmation)
      if (error instanceof AppError) return { shown: false };
      return unknown;
    }
    const known = {
      shown: true,
      endedAt: assignment.endedAt,
      endReason: assignment.endReason,
    } as const;
    try {
      const owner = await runtime.technicians.ownerOfTechnician(workOrder.technicianId);
      const parties = await runtime.fulfillment.request(workOrder.serviceRequestId);
      if (owner === null || parties === null) return { ...known, status: 'UNKNOWN' };
    } catch {
      return { ...known, status: 'UNKNOWN' };
    }
    return { ...known, status: 'CLOSABLE' };
  };
  const reasons = await closeReasonsOf(runtime);
  const rows = [];
  for (const row of page.rows) {
    const decided = await decide(row);
    if (!decided.shown) continue;
    rows.push(
      Object.freeze({
        work_order_id: row.workOrder.id,
        service_request_id: row.workOrder.serviceRequestId,
        work_order_version: row.workOrder.version,
        // OD-SVC-003-05 option A: the work order's state and when it entered it; `rejected_at` is
        // the same instant, kept because the published contract may not drop it (plan D-R5)
        state: row.workOrder.state,
        state_changed_at: row.workOrder.stateChangedAt.toISOString(),
        rejected_at: row.workOrder.stateChangedAt.toISOString(),
        recorded_path: row.awaiting?.choice === 'RESUME' ? ('RESUME' as const) : null,
        assignment_ended_at: decided.endedAt?.toISOString() ?? null,
        assignment_end_reason: decided.endReason,
        status: decided.status,
      }),
    );
  }
  return Object.freeze({
    work_orders: Object.freeze(rows),
    reason_codes: reasons === null ? null : Object.freeze([...reasons.codes]),
    next_after: page.nextAfter,
  });
}
