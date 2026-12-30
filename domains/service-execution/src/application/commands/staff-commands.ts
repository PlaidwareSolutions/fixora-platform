import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { toRejectionPathChoiceDto, toServiceOutcomeDto } from '../../domain/aggregates/dto.js';
import {
  SERVICE_INVALID_STATE_TRANSITION,
  SERVICE_PRECONDITION_NOT_MET,
} from '../../domain/errors/service-rule-errors.js';
import type { WorkOrder } from '../../domain/aggregates/model.js';
import {
  SERVICE_ASSIGNMENT_ENDED,
  SERVICE_ASSIGNMENT_NOT_FOUND,
  SERVICE_OUTCOME_CODES_UNCONFIGURED,
} from '../../domain/errors/service-application-errors.js';
import { SERVICE_WORK_ORDER_NOT_FOUND } from '../../domain/errors/service-errors.js';
import {
  prepareCustomerSignoff,
  prepareServiceOutcome,
  rejectedChange,
  rejectionPathAwaitingConfirmation,
} from '../../domain/state-machines/child-writes.js';
import { type TransitionRecord, precondition } from '../../domain/state-machines/common.js';
import {
  SUPERSEDABLE_STATES,
  isTerminalWorkOrderState,
} from '../../domain/state-machines/transitions.js';
import {
  cancelAfterRejection,
  closeWorkOrder,
  openCustomerReview,
  resumeAfterRejection,
  prepareWorkOrder,
  type SupersedeWorkOrderResult,
  supersedeWorkOrder,
} from '../../domain/state-machines/work-order-operations.js';
import { isCode } from '../../domain/value-objects/checks.js';
import {
  instant,
  optionalId,
  optionalText,
  reload,
  save,
  scopeHistoryOf,
  text,
} from './context.js';
import { requireIndependentOfJob } from './ended-assignment-close.js';
import {
  type CommandResult,
  type ServiceRuntime,
  type UserActor,
  type WorkOrderCommandData,
  assignmentContext,
  auditWorkOrder,
  claimOperation,
  handOver,
  observed,
  portUnavailable,
  readId,
  requestInvalid,
  requestParties,
  requireExpectedVersion,
  requireIndependentOf,
  requireLiveAssignment,
  result,
  unchanged,
  userActor,
  userOrConsumerActor,
} from './runtime.js';

/**
 * The commands a person runs (FIX-SVC-002 plan sections 3 and 6): creation (the backfill and the
 * audited script of OD-W5-02 until FIX-SVC-004's consumer calls it) and the three a person may run
 * solely at the homeowner's explicit instruction (OD-W5-09): sign-off, outcome, closure. Staff routes
 * only; each writes an audit row naming the person.
 */

// CreateWorkOrder ------------------------------------------------------------------------------------

export interface CreateWorkOrderInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly assignmentId: unknown;
}

/**
 * `CreateWorkOrder` for a live Fulfillment assignment (D-3, D-4, D-6). One work order per assignment:
 * an existing one is returned unchanged. Every open work order of the same request whose assignment
 * Fulfillment has already ended THROUGH THE STAFF TAKEOVER (end reason `STAFF_TAKEOVER`, FIX-FUL-008
 * D-11), and that is still before `IN_PROGRESS`, is superseded first, in this transaction
 * (OD-SVC-003-01 option N), when THIS assignment is the reassignment that followed the end; the pure
 * `supersedeWorkOrder` decides it. Anything else still open (a work
 * order in progress, or one whose assignment is live) makes `prepareWorkOrder` refuse with
 * `SERVICE_OPEN_WORK_ORDER_EXISTS`, which reaches a person (OD-W5-02); the index of migration
 * `0054` decides a race.
 */
/** The Fulfillment request states in which a request is over (no reassignment can follow). */
const CLOSED_REQUEST_STATES = Object.freeze(['CANCELLED', 'UNFULFILLED'] as const);

/**
 * Option N through the pure rule: the supersession of `workOrder`, or `undefined` when the rule's
 * precondition refuses (not ended, not ended through the takeover, not reassigned). Any other error
 * is a defect and propagates.
 */
function supersessionOf(
  workOrder: WorkOrder,
  input: Parameters<typeof supersedeWorkOrder>[1],
): SupersedeWorkOrderResult | undefined {
  try {
    return supersedeWorkOrder(workOrder, input);
  } catch (error) {
    if (error instanceof AppError && error.code === SERVICE_PRECONDITION_NOT_MET.code) {
      return undefined;
    }
    throw error;
  }
}

/** The registry key of the one system actor `CreateWorkOrder` accepts (FIX-SVC-004 D-6). */
export const TECHNICIAN_ASSIGNED_CONSUMER = 'service-execution.technician-assigned';

export async function createWorkOrderCommand(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: CreateWorkOrderInput,
): Promise<CommandResult<WorkOrderCommandData>> {
  const name = 'CreateWorkOrder';
  // the staff route's user, or the TECHNICIAN_ASSIGNED consumer (FIX-SVC-004 D-6); nothing else
  const actor = userOrConsumerActor(runtime, input.actor, name, TECHNICIAN_ASSIGNED_CONSUMER);
  return observed(runtime, name, undefined, async () => {
    const assignmentId = readId(input.assignmentId, 'assignment_id');
    const operationId = readId(input.operationId, 'operation_id');
    const existing = await runtime.workOrders.loadWorkOrderByAssignment(tx, assignmentId);
    if (existing !== undefined) return unchanged(existing);
    const assignment = await assignmentContext(runtime, assignmentId);
    if (assignment === null) throw new AppError(SERVICE_ASSIGNMENT_NOT_FOUND);
    if (assignment.endedAt !== null) throw new AppError(SERVICE_ASSIGNMENT_ENDED);
    // review M2: a closed request takes no work order, whatever its assignment says
    if ((CLOSED_REQUEST_STATES as readonly string[]).includes(assignment.serviceRequestState)) {
      throw precondition('REQUEST_CLOSED');
    }

    // every Fulfillment fact is read before the first write
    const ofRequest = await runtime.workOrders.listWorkOrdersForServiceRequest(
      tx,
      assignment.serviceRequestId,
    );
    const reassignment = {
      assignmentId,
      serviceRequestId: assignment.serviceRequestId,
      assignedAt: assignment.assignedAt,
    };
    const supersedable: { workOrder: WorkOrder; superseded: SupersedeWorkOrderResult }[] = [];
    for (const open of ofRequest) {
      if (isTerminalWorkOrderState(open.state)) continue;
      if (!(SUPERSEDABLE_STATES as readonly string[]).includes(open.state)) continue;
      const previous = await assignmentContext(runtime, open.assignmentId);
      if (previous === null) throw portUnavailable();
      // FIX-FUL-008 D-11: the pure rule decides (ended through the takeover, then reassigned); its
      // precondition refusal means "not superseded", so no copy of the predicate lives here
      const superseded = supersessionOf(open, {
        assignment: {
          assignmentId: open.assignmentId,
          endedAt: previous.endedAt,
          endReason: previous.endReason,
        },
        reassignment,
      });
      if (superseded !== undefined) supersedable.push({ workOrder: open, superseded });
    }

    // FIX-SVC-004 D-7: every refusal is decided BEFORE the first write. A transaction has no
    // savepoint, so a consumer that acknowledges SERVICE_OPEN_WORK_ORDER_EXISTS must never commit a
    // supersession written ahead of it: the check runs over the request's work orders as they will
    // be once the superseded ones are cancelled.
    const prepared = prepareWorkOrder(
      {
        id: runtime.newId(),
        serviceRequestId: assignment.serviceRequestId,
        assignmentId,
        technicianId: assignment.technicianId,
      },
      ofRequest.map((workOrder) => {
        const superseded = supersedable.find((s) => s.workOrder.id === workOrder.id);
        return superseded === undefined
          ? workOrder
          : { ...workOrder, state: superseded.superseded.change.state };
      }),
    );

    const records: TransitionRecord[] = [];
    for (const { workOrder, superseded } of supersedable) {
      const cancelled = await save(runtime, tx, superseded.change);
      records.push(superseded.transition);
      await auditWorkOrder(runtime, tx, {
        actor,
        action: 'work-order.supersede',
        reason: 'ASSIGNMENT_TAKEN_OVER_REASSIGNED',
        before: workOrder,
        after: cancelled,
        extra: { new_assignment_id: assignmentId },
      });
    }

    const created = await runtime.workOrders.createWorkOrder(tx, prepared);
    await claimOperation(runtime, tx, { type: 'WorkOrder', id: created.id }, operationId, name);
    records.push(
      Object.freeze({
        aggregate: 'WorkOrder',
        operation: 'createWorkOrder',
        aggregateId: created.id,
        versionRead: 0,
        from: 'NONE',
        to: created.state,
      }),
    );
    await handOver(runtime, tx, name, records, actor);
    await auditWorkOrder(runtime, tx, {
      actor,
      action: 'work-order.create',
      before: { id: created.id, state: created.state, version: 0 },
      after: created,
      extra: { superseded: supersedable.length },
    });
    return result('created', created);
  });
}

// the homeowner-instruction commands (OD-W5-09) ---------------------------------------------------

export interface StaffWorkOrderInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly workOrderId: unknown;
  readonly expectedVersion?: number;
}

interface StaffContext {
  readonly actor: UserActor;
  readonly workOrder: WorkOrder;
  readonly now: Date;
}

async function asStaff(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: StaffWorkOrderInput,
  name: string,
  work: (context: StaffContext) => Promise<CommandResult<WorkOrderCommandData>>,
  /** FIX-SVC-005 F-1: at least, the person is never the work order's own technician. */
  independence: (actor: UserActor, workOrder: WorkOrder) => Promise<unknown> = (actor, workOrder) =>
    requireIndependentOf(runtime, actor.userId, workOrder),
): Promise<CommandResult<WorkOrderCommandData>> {
  const actor = userActor(input.actor, name);
  const id = readId(input.workOrderId, 'work_order_id');
  return observed(runtime, name, id, async () => {
    const workOrder = await runtime.workOrders.loadWorkOrder(tx, id);
    if (workOrder === undefined) throw new AppError(SERVICE_WORK_ORDER_NOT_FOUND);
    // read before any write
    await independence(actor, workOrder);
    if (!(await claimOperation(runtime, tx, { type: 'WorkOrder', id }, input.operationId, name))) {
      return unchanged(workOrder);
    }
    requireExpectedVersion(workOrder.version, input.expectedVersion);
    return work({ actor, workOrder, now: runtime.clock() });
  });
}

/** The longest instruction reference, in code points: the audit reason bound (`MAX_AUDIT_REASON_LENGTH`). */
export const MAX_INSTRUCTION_REFERENCE_LENGTH = 1000;

export interface CustomerSignoffInput extends StaffWorkOrderInput {
  /**
   * Review M5 (OD-W5-09): what the person cites for the homeowner's explicit instruction: who gave
   * it, how and any reference (free text, 1 to 1000 code points, audited; never a constant).
   */
  readonly instructionReference: unknown;
  /** When the homeowner gave the instruction: the sign-off's instant; not in the future. */
  readonly instructionReceivedAt: unknown;
}

/**
 * `RecordCustomerSignoff` recorded by a person at the homeowner's explicit instruction (OD-W5-09,
 * D-11): `COMPLETED -> CUSTOMER_REVIEW` first (the FIX-SVC-003 hand-off m1; nothing else opens the
 * review in the alpha), then the sign-off of the technician completion, signed by the request's
 * creator (read through Fulfillment) at the instant the homeowner instructed, recorded by the
 * person, who may never be the signer. The person's reference for the instruction is required and
 * becomes the audit row's reason (review M5).
 */
export const recordCustomerSignoffCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: CustomerSignoffInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asStaff(runtime, tx, input, 'RecordCustomerSignoff', async (c) => {
    const reference = text(
      input.instructionReference,
      'instruction_reference',
      MAX_INSTRUCTION_REFERENCE_LENGTH,
    );
    const instructedAt = instant(input.instructionReceivedAt, 'instruction_received_at');
    if (instructedAt.getTime() > c.now.getTime()) {
      throw requestInvalid(['instruction_received_at']);
    }
    const parties = await requestParties(runtime, c.workOrder.serviceRequestId);
    if (parties === null) throw portUnavailable();
    const completion = await runtime.workOrders.loadTechnicianCompletion(tx, c.workOrder.id);
    if (completion !== undefined && instructedAt.getTime() < completion.completedAt.getTime()) {
      // an instruction to sign off work not yet completed is no sign-off of it
      throw requestInvalid(['instruction_received_at']);
    }
    const records: TransitionRecord[] = [];
    let current = c.workOrder;
    if (current.state !== 'CUSTOMER_REVIEW') {
      const open = openCustomerReview(current, { completion });
      current = await save(runtime, tx, open.change);
      records.push(open.transition);
    }
    const write = prepareCustomerSignoff(current, {
      completion,
      existing: await runtime.workOrders.loadCustomerSignoff(tx, current.id),
      signedOffByUserId: parties.requesterUserId,
      recordedByUserId: c.actor.userId,
      signedOffAt: instructedAt,
    });
    const { signoff } = await runtime.workOrders.recordCustomerSignoff(
      tx,
      current.id,
      write.expectedVersion,
      write.input,
    );
    current = await reload(runtime, tx, current.id);
    records.push(
      Object.freeze({
        aggregate: 'CustomerSignoff',
        operation: 'recordCustomerSignoff',
        aggregateId: signoff.id,
        versionRead: c.workOrder.version,
        from: 'NONE',
        to: 'RECORDED',
        workOrderId: c.workOrder.id,
      }),
    );
    await handOver(runtime, tx, 'RecordCustomerSignoff', records, c.actor);
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.signoff.recorded-for-homeowner',
      reason: reference,
      before: c.workOrder,
      after: current,
      extra: {
        customer_signoff_id: signoff.id,
        recorded_for_homeowner: true,
        instructed_by: 'REQUEST_CREATOR',
        instruction_received_at: instructedAt.toISOString(),
      },
    });
    return result('changed', current);
  });

export interface ServiceOutcomeInput extends StaffWorkOrderInput {
  readonly outcomeCode: unknown;
  readonly summary?: unknown;
  readonly supersedesOutcomeId?: unknown;
}

/**
 * `RecordServiceOutcome` at the homeowner's instruction (OD-W5-09; A-9). The code must be on the
 * governed list (OD-SVC-002-02); with no list (production today) it is refused, nothing written.
 */
export const recordServiceOutcomeCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ServiceOutcomeInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asStaff(runtime, tx, input, 'RecordServiceOutcome', async (c) => {
    if (!isCode(input.outcomeCode)) throw requestInvalid(['outcome_code']);
    const outcomeCode = input.outcomeCode;
    const summary = optionalText(input.summary, 'summary');
    const supersedes = optionalId(input.supersedesOutcomeId, 'supersedes_outcome_id');
    let list;
    try {
      list = await runtime.outcomeCodes.current();
    } catch {
      throw portUnavailable();
    }
    if (!list?.codes.includes(outcomeCode)) {
      throw new AppError(SERVICE_OUTCOME_CODES_UNCONFIGURED, { details: { ops_review: true } });
    }
    const write = prepareServiceOutcome(c.workOrder, {
      outcomeCode,
      summary,
      recordedByActorId: c.actor.userId,
      recordedAt: c.now,
      supersedesOutcomeId: supersedes,
      outcomes: await runtime.workOrders.listServiceOutcomes(tx, c.workOrder.id),
    });
    const { outcome } = await runtime.workOrders.appendServiceOutcome(
      tx,
      c.workOrder.id,
      write.expectedVersion,
      write.input,
    );
    const after = await reload(runtime, tx, c.workOrder.id);
    await handOver(
      runtime,
      tx,
      'RecordServiceOutcome',
      [
        Object.freeze({
          aggregate: 'ServiceOutcome',
          operation: 'recordServiceOutcome',
          aggregateId: outcome.id,
          versionRead: c.workOrder.version,
          from: 'NONE',
          to: 'RECORDED',
          workOrderId: c.workOrder.id,
        }),
      ],
      c.actor,
    );
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.outcome.recorded-for-homeowner',
      reason: 'HOMEOWNER_INSTRUCTION',
      before: c.workOrder,
      after,
      extra: {
        service_outcome_id: outcome.id,
        outcome_code: outcome.outcomeCode,
        list_version: list.listVersion,
      },
    });
    return result('changed', after, { outcome: toServiceOutcomeDto(outcome) });
  });

/** `CloseWorkOrder` at the homeowner's instruction: needs the recorded sign-off (OD-W5-09). */
export const closeWorkOrderCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: StaffWorkOrderInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asStaff(runtime, tx, input, 'CloseWorkOrder', async (c) => {
    const close = closeWorkOrder(c.workOrder, {
      signoff: await runtime.workOrders.loadCustomerSignoff(tx, c.workOrder.id),
    });
    const closed = await save(runtime, tx, close.change);
    await handOver(runtime, tx, 'CloseWorkOrder', [close.transition], c.actor);
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.close',
      reason: 'HOMEOWNER_INSTRUCTION',
      before: c.workOrder,
      after: closed,
    });
    return result('changed', closed);
  });

// ConfirmRejectionPath (OD-W5-06 option A; review M3) -----------------------------------------------

/**
 * `ConfirmRejectionPath`: a person confirms the path the technician recorded after a rejected scope
 * change and the work order moves in the same transaction: `RESUME` runs `resumeAfterRejection`
 * (work continues under the last authorised scope, so the assignment must still be live, review
 * M1), `CANCEL` runs `cancelAfterRejection`. The confirmation is written once on the recorded
 * choice. With nothing recorded, nothing moves.
 *
 * The choice decides for both sides of the job, so the person is independent of the job as for the staff
 * close (`requireIndependentOfJob`), and so is whoever proposed and approved it (G-OPS-006-4).
 */
export interface ConfirmRejectionPathInput extends StaffWorkOrderInput {
  /** Who proposed and who approved it, when it is an approved manual action; the actor is checked anyway. */
  readonly alsoDecidedBy?: readonly string[];
}

export const confirmRejectionPathCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: ConfirmRejectionPathInput,
): Promise<CommandResult<WorkOrderCommandData>> => {
  const confirm = async (c: StaffContext): Promise<CommandResult<WorkOrderCommandData>> => {
    if (c.workOrder.state !== 'CUSTOMER_REJECTED') {
      throw new AppError(SERVICE_INVALID_STATE_TRANSITION, {
        details: {
          aggregate: 'WorkOrder',
          from: c.workOrder.state,
          operation: 'confirmRejectionPath',
        },
      });
    }
    const scope = await scopeHistoryOf(runtime, tx, c.workOrder.id);
    const rejected = rejectedChange(scope);
    // G-TECH-009-1: the same rule the staff list of awaiting paths applies (lesson 7)
    const choice = rejectionPathAwaitingConfirmation(
      c.workOrder,
      scope,
      rejected === undefined
        ? undefined
        : await runtime.workOrders.loadRejectionPathChoice(tx, rejected.id),
    );
    if (choice === undefined) throw precondition('NO_REJECTION_PATH_CHOICE');
    if (choice.choice === 'RESUME') await requireLiveAssignment(runtime, c.workOrder);
    const actors = {
      chosenBy: { kind: 'TECHNICIAN' as const, technicianId: choice.chosenByTechnicianId },
      confirmedBy: { kind: 'PERSON' as const, userId: c.actor.userId },
      scope,
    };
    const moved =
      choice.choice === 'RESUME'
        ? resumeAfterRejection(c.workOrder, actors)
        : cancelAfterRejection(c.workOrder, actors);
    const saved = await save(runtime, tx, moved.change);
    const confirmed = await runtime.workOrders.confirmRejectionPathChoice(
      tx,
      saved.id,
      saved.version,
      { id: choice.id, confirmedByUserId: c.actor.userId, confirmedAt: c.now },
    );
    const after = await reload(runtime, tx, c.workOrder.id);
    await handOver(runtime, tx, 'ConfirmRejectionPath', [moved.transition], c.actor);
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.rejection-path.confirm',
      before: c.workOrder,
      after,
      extra: { rejection_path_choice_id: choice.id, choice: choice.choice },
    });
    return result('changed', after, {
      rejection_path: toRejectionPathChoiceDto(confirmed.choice),
    });
  };
  return asStaff(runtime, tx, input, 'ConfirmRejectionPath', confirm, (actor, workOrder) =>
    requireIndependentOfJob(runtime, actor, workOrder, input.alsoDecidedBy),
  );
};
