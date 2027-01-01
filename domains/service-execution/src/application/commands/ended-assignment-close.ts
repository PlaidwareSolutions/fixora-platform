import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';

import type { WorkOrder } from '../../domain/aggregates/model.js';
import {
  SERVICE_ASSIGNMENT_NOT_FOUND,
  SERVICE_CLOSE_REASONS_UNCONFIGURED,
  SERVICE_IDEMPOTENCY_MISMATCH,
  SERVICE_PORT_UNAVAILABLE,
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
  requireNotTechnician,
  result,
  technicianRowOf,
  unchanged,
  userActor,
} from './runtime.js';

/**
 * OD-SVC-003-02 (founder round 21; `docs/implementation/OD-SVC-003-02-staff-close-plan.md`), widened
 * by founder round 25 (2026-11-28; plan section 8): the audited staff action that closes a work order
 * in any state before completion whose Fulfillment assignment has ended (OD-SVC-003-05 option A),
 * with a reason from the provisional closed list (OD-SVC-003-03 option D), by a person independent of
 * the job (OD-SVC-003-04 option D adds the request's household). No general cancel: the pure
 * `closeAfterAssignmentEnded` refuses a live assignment and every state from `COMPLETED` on.
 */

export const CLOSE_AFTER_ASSIGNMENT_ENDED = 'CloseWorkOrderAfterAssignmentEnded';

export interface CloseAfterAssignmentEndedCommandInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly workOrderId: unknown;
  readonly expectedVersion?: number;
  /** A code of the close-reason list (OD-SVC-003-03 option D: the provisional list). */
  readonly reasonCode: unknown;
  /** Who proposed and who approved it, when it is an approved manual action; the actor is checked anyway. */
  readonly alsoDecidedBy?: readonly string[];
}

/**
 * D-5: "a staff member independent of the job", from the facts the ports state, each refused with
 * the one non-participant answer: (b) the user of the work order's own technician row (whatever its
 * status) and a row Supply does not know (`requireNotTechnician`); (c) the request's creator, and a
 * request Fulfillment does not know; (e) OD-SVC-003-04 option D (founder round 25; plan D-R2): a
 * user who may access the request's property through Customer & Identity (an owner or member of the
 * household holding it, `getPropertyAccess`); (d) a holder of a technician row of any status at the
 * contractor of that row (Supply's `isTechnicianOfContractor`, review MAJOR-1: never the
 * working-rows read, which omits every status but ACTIVE and SUSPENDED); (f) an active member of that
 * contractor's organization, with or without a technician row (OD-SVC-003-04, note of 2026-12-30). A
 * failed read is the retryable port error, never a pass.
 *
 * Asked about everybody behind the command: who gives it, and who proposed and approved it when it came
 * from an approved manual action (G-OPS-006-4). A known tie counts, also when another
 * fact, about the same person or another, could not be read.
 */
export async function requireIndependentOfJob(
  runtime: ServiceRuntime,
  actor: UserActor,
  workOrder: WorkOrder,
  alsoDecidedBy: readonly string[] = [],
): Promise<void> {
  const people = new Set([
    actor.userId,
    ...alsoDecidedBy.map((id) => readId(id, 'also_decided_by')),
  ]);
  // what is the same for everybody is read once
  const job: JobFacts = {
    technician: once(() => technicianRowOf(runtime, workOrder)),
    parties: once(async () => {
      const parties = await requestParties(runtime, workOrder.serviceRequestId);
      if (parties === null) warnUnknownRequest(runtime, workOrder.id);
      return parties;
    }),
  };
  await everyCheck([...people].map((userId) => () => requireOneIndependent(runtime, userId, job)));
}

/** Everybody is refused then, whoever they are: the records have to be looked at, not the person. */
function warnUnknownRequest(runtime: ServiceRuntime, workOrderId: string): void {
  try {
    runtime.logger.warn('service staff command refused: the request of the work order is unknown', {
      aggregate_type: 'WorkOrder',
      aggregate_id: workOrderId,
      ops_review: true,
    });
  } catch {
    // telemetry never fails the work
  }
}

interface JobFacts {
  readonly technician: () => ReturnType<typeof technicianRowOf>;
  readonly parties: () => ReturnType<typeof requestParties>;
}

/** One read, at the first use; every later use gets the same answer, a failure as well. */
function once<T>(read: () => Promise<T>): () => Promise<T> {
  let answer: Promise<T> | undefined;
  return () => (answer ??= read());
}

/** Makes every check: a tie one of them finds counts, also when another could not read its fact. */
async function everyCheck(checks: readonly (() => Promise<void>)[]): Promise<void> {
  let unread: AppError | undefined;
  for (const check of checks) {
    try {
      await check();
    } catch (error) {
      if (!(isAppError(error) && error.code === SERVICE_PORT_UNAVAILABLE.code)) throw error;
      unread ??= error;
    }
  }
  if (unread !== undefined) throw unread;
}

/** The answer of another domain; a read that fails or is not composed is unavailable, never a pass. */
async function readOf(ask: (() => Promise<unknown>) | undefined): Promise<unknown> {
  if (ask === undefined) throw portUnavailable();
  try {
    return await ask();
  } catch {
    throw portUnavailable();
  }
}

/** Refuses when `id` is on the list, and when the answer is no list (fail closed). */
function requireNotOnList(answer: unknown, id: string): void {
  if (!Array.isArray(answer) || answer.includes(id)) throw notParticipant();
}

async function requireOneIndependent(
  runtime: ServiceRuntime,
  userId: string,
  job: JobFacts,
): Promise<void> {
  const { technicians, propertyAccess: people } = runtime;
  const company = async (): Promise<void> => {
    const row = await job.technician();
    requireNotTechnician(row, userId);
    const { contractorId } = row;
    await everyCheck([
      async () => {
        const colleague = await readOf(
          technicians && (() => technicians.isTechnicianOfContractor(contractorId, userId)),
        );
        // anything but a plain `false` is no proof of independence (fail closed)
        if (colleague !== false) throw notParticipant();
      },
      async () => {
        requireNotOnList(
          await readOf(people && (() => people.organizationIdsOfUser(userId))),
          contractorId,
        );
      },
    ]);
  };
  const household = async (): Promise<void> => {
    const parties = await job.parties();
    if (parties === null || parties.requesterUserId === userId) throw notParticipant();
    requireNotOnList(
      await readOf(people && (() => people.propertyIdsOfUser(userId))),
      parties.propertyId,
    );
  };
  await everyCheck([company, household]);
}

/** D-4, D-R1: the close reasons (the provisional list); a failed read is unavailable, never "no list". */
export async function closeReasonsOf(runtime: ServiceRuntime): Promise<ServiceCloseReasons | null> {
  try {
    return await runtime.closeReasons.current();
  } catch {
    throw portUnavailable();
  }
}

/**
 * `CloseWorkOrderAfterAssignmentEnded`, in the order of plan D-6. Every port read happens before the
 * first write; the operation claim, the save under the version read, the transition record (which
 * announces `WORK_ORDER_CANCELLED`, cause `ASSIGNMENT_ENDED`: G-COM-004-1 step 1) and the audit row
 * are written in the caller's transaction. The staff reason is in the audit row, never in the event.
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
    await requireIndependentOfJob(runtime, actor, workOrder, input.alsoDecidedBy);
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
    // (9) the pure rule decides: the state (the table's row into CANCELLED from any state before
    // completion), the assignment ended, no CANCEL awaiting
    const closed = closeAfterAssignmentEnded(workOrder, {
      assignment: {
        assignmentId: assignment.assignmentId,
        endedAt: assignment.endedAt,
        endReason: assignment.endReason,
      },
      awaiting,
    });
    // (10) D-4, D-R1: the reason is on the list the composition passes (the provisional list)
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
