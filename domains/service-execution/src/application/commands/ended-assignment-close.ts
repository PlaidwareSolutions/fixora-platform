import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { WorkOrder } from '../../domain/aggregates/model.js';
import {
  SERVICE_ASSIGNMENT_NOT_FOUND,
  SERVICE_CLOSE_REASONS_UNCONFIGURED,
  SERVICE_IDEMPOTENCY_MISMATCH,
} from '../../domain/errors/service-application-errors.js';
import { SERVICE_WORK_ORDER_NOT_FOUND } from '../../domain/errors/service-errors.js';
import {
  rejectedChange,
  rejectionPathAwaitingConfirmation,
} from '../../domain/state-machines/child-writes.js';
import { closeAfterAssignmentEnded } from '../../domain/state-machines/work-order-operations.js';
import { isCode } from '../../domain/value-objects/checks.js';
import type { ServiceCloseReasons } from '../ports/governed-configuration.js';
import { save, scopeHistoryOf } from './context.js';
import {
  type CommandResult,
  type ServiceRuntime,
  type UserActor,
  type WorkOrderCommandData,
  assignmentContext,
  auditWorkOrder,
  claimOperation,
  handOver,
  notParticipant,
  observed,
  portUnavailable,
  readId,
  requestInvalid,
  requestParties,
  requireExpectedVersion,
  requireIndependentOf,
  result,
  unchanged,
  userActor,
} from './runtime.js';

/**
 * OD-SVC-003-02 (founder round 21; `docs/implementation/OD-SVC-003-02-staff-close-plan.md`): the
 * audited staff action that closes a work order stranded in `CUSTOMER_REJECTED` because Fulfillment
 * ended its assignment during the visit, with a recorded reason, by a person independent of the job.
 * No general cancel (OD-SVC-003-01 option N is otherwise unchanged): the pure
 * `closeAfterAssignmentEnded` takes only the existing arrow `CUSTOMER_REJECTED -> CANCELLED`.
 */

export const CLOSE_AFTER_ASSIGNMENT_ENDED = 'CloseWorkOrderAfterAssignmentEnded';

export interface CloseAfterAssignmentEndedCommandInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly workOrderId: unknown;
  readonly expectedVersion?: number;
  /** A code of the governed list (OD-SVC-003-03); refused while no list is configured. */
  readonly reasonCode: unknown;
}

/**
 * D-5: "a staff member independent of the job", from the facts the ports state, each refused with
 * the one non-participant answer: (b) the user of the work order's own technician row (whatever its
 * status) and a row Supply does not know (`requireIndependentOf`); (c) the request's creator, and a
 * request Fulfillment does not know; (d) a holder of a technician row of any status at the
 * contractor of that row (Supply's `isTechnicianOfContractor`, review MAJOR-1: never the
 * working-rows read, which omits INACTIVE, REMOVED and BLOCKED rows). Contractor organization membership without a technician row is not stated by any port of
 * this domain (OD-SVC-003-04, registered). A failed read is the retryable port error, never a pass.
 */
export async function requireIndependentOfJob(
  runtime: ServiceRuntime,
  actor: UserActor,
  workOrder: WorkOrder,
): Promise<void> {
  const owner = await requireIndependentOf(runtime, actor.userId, workOrder);
  const parties = await requestParties(runtime, workOrder.serviceRequestId);
  if (parties === null || parties.requesterUserId === actor.userId) throw notParticipant();
  if (runtime.technicians === undefined) throw portUnavailable();
  let colleague: unknown;
  try {
    colleague = await runtime.technicians.isTechnicianOfContractor(
      owner.contractorId,
      actor.userId,
    );
  } catch {
    throw portUnavailable();
  }
  // anything but a plain `false` is no proof of independence (fail closed)
  if (colleague !== false) throw notParticipant();
}

/** D-4: the governed reasons; a failed read is unavailable, never "no list". */
export async function closeReasonsOf(runtime: ServiceRuntime): Promise<ServiceCloseReasons | null> {
  try {
    return await runtime.closeReasons.current();
  } catch {
    throw portUnavailable();
  }
}

/**
 * `CloseWorkOrderAfterAssignmentEnded`, in the order of plan D-6. Every port read happens before the
 * first write; the operation claim, the save under the version read, the transition record (no
 * event: specification section 9 names none for a cancelled work order, OD-SVC-004-01) and the audit
 * row are written in the caller's transaction.
 */
export async function closeWorkOrderAfterAssignmentEndedCommand(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: CloseAfterAssignmentEndedCommandInput,
): Promise<CommandResult<WorkOrderCommandData>> {
  const name = CLOSE_AFTER_ASSIGNMENT_ENDED;
  // (1) a person only: any other actor, a system actor included, is the caller's error
  const actor = userActor(input.actor, name);
  const id = readId(input.workOrderId, 'work_order_id');
  return observed(runtime, name, id, async () => {
    const operationId = readId(input.operationId, 'operation_id');
    const aggregate = { type: 'WorkOrder' as const, id };
    // (2) FIX-RISK-007 NOTE-1: a stored operation answers first, with nothing re-checked or written
    const earlier = await runtime.operations.commandOf(tx, aggregate, operationId);
    if (earlier !== undefined && earlier !== name) throw new AppError(SERVICE_IDEMPOTENCY_MISMATCH);
    // (3)
    const workOrder = await runtime.workOrders.loadWorkOrder(tx, id);
    if (workOrder === undefined) throw new AppError(SERVICE_WORK_ORDER_NOT_FOUND);
    if (earlier === name) return unchanged(workOrder);
    // (4)
    if (!isCode(input.reasonCode)) throw requestInvalid(['reason_code']);
    const reasonCode = input.reasonCode;
    // (5) D-5
    await requireIndependentOfJob(runtime, actor, workOrder);
    // (6)
    requireExpectedVersion(workOrder.version, input.expectedVersion);
    // (7) what awaits a person after the latest rejection (the rule the confirm command applies)
    const scope = await scopeHistoryOf(runtime, tx, workOrder.id);
    const rejected = rejectedChange(scope);
    const awaiting = rejectionPathAwaitingConfirmation(
      workOrder,
      scope,
      rejected === undefined
        ? undefined
        : await runtime.workOrders.loadRejectionPathChoice(tx, rejected.id),
    );
    // (8) the Fulfillment fact
    const assignment = await assignmentContext(runtime, workOrder.assignmentId);
    if (assignment === null) throw new AppError(SERVICE_ASSIGNMENT_NOT_FOUND);
    // (9) the pure rule decides: the state (the table), the assignment ended, no CANCEL awaiting
    const closed = closeAfterAssignmentEnded(workOrder, {
      assignment: {
        assignmentId: assignment.assignmentId,
        endedAt: assignment.endedAt,
        endReason: assignment.endReason,
      },
      awaiting,
    });
    // (10) D-4: the governed reason; none is configured in production (OD-SVC-003-03)
    const reasons = await closeReasonsOf(runtime);
    if (!reasons?.codes.includes(reasonCode)) {
      throw new AppError(SERVICE_CLOSE_REASONS_UNCONFIGURED, { details: { ops_review: true } });
    }
    // (11) the writes
    if (!(await claimOperation(runtime, tx, aggregate, operationId, name))) {
      return unchanged(workOrder);
    }
    const saved = await save(runtime, tx, closed.change);
    await handOver(runtime, tx, name, [closed.transition], actor);
    await auditWorkOrder(runtime, tx, {
      actor,
      action: 'work-order.ended-assignment.close',
      reason: reasonCode,
      before: workOrder,
      after: saved,
      extra: {
        // review NOTE-4: the list the code was taken from, by name and version
        reason_list_name: reasons.listName,
        reason_list_version: reasons.listVersion,
        assignment_end_reason: assignment.endReason,
        assignment_ended_at: closed.assignmentEndedAt.toISOString(),
        rejection_path_choice_id: awaiting?.id ?? null,
      },
    });
    return result('changed', saved);
  });
}
