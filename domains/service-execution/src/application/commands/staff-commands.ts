import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { toServiceOutcomeDto } from '../../domain/aggregates/dto.js';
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
} from '../../domain/state-machines/child-writes.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import {
  SUPERSEDABLE_STATES,
  isTerminalWorkOrderState,
} from '../../domain/state-machines/transitions.js';
import {
  closeWorkOrder,
  openCustomerReview,
  prepareWorkOrder,
  supersedeWorkOrder,
} from '../../domain/state-machines/work-order-operations.js';
import { isCode } from '../../domain/value-objects/checks.js';
import { optionalId, optionalText, reload, save } from './context.js';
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
  result,
  unchanged,
  userActor,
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
 * Fulfillment has already ended (the GAP-2 takeover) and that is still before `IN_PROGRESS` is
 * superseded first, in this transaction (OD-SVC-003-01 option N). Anything else still open (a work
 * order in progress, or one whose assignment is live) makes `prepareWorkOrder` refuse with
 * `SERVICE_OPEN_WORK_ORDER_EXISTS`, which reaches a person (OD-W5-02); the index of migration
 * `0054` decides a race.
 */
export async function createWorkOrderCommand(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: CreateWorkOrderInput,
): Promise<CommandResult<WorkOrderCommandData>> {
  const name = 'CreateWorkOrder';
  const actor = userActor(input.actor, name);
  return observed(runtime, name, undefined, async () => {
    const assignmentId = readId(input.assignmentId, 'assignment_id');
    const operationId = readId(input.operationId, 'operation_id');
    const existing = await runtime.workOrders.loadWorkOrderByAssignment(tx, assignmentId);
    if (existing !== undefined) return unchanged(existing);
    const assignment = await assignmentContext(runtime, assignmentId);
    if (assignment === null) throw new AppError(SERVICE_ASSIGNMENT_NOT_FOUND);
    if (assignment.endedAt !== null) throw new AppError(SERVICE_ASSIGNMENT_ENDED);

    // every Fulfillment fact is read before the first write
    const ofRequest = await runtime.workOrders.listWorkOrdersForServiceRequest(
      tx,
      assignment.serviceRequestId,
    );
    const supersedable: { workOrder: WorkOrder; endedAt: Date }[] = [];
    for (const open of ofRequest) {
      if (isTerminalWorkOrderState(open.state)) continue;
      if (!(SUPERSEDABLE_STATES as readonly string[]).includes(open.state)) continue;
      const previous = await assignmentContext(runtime, open.assignmentId);
      if (previous === null) throw portUnavailable();
      if (previous.endedAt !== null)
        supersedable.push({ workOrder: open, endedAt: previous.endedAt });
    }

    const records: TransitionRecord[] = [];
    for (const { workOrder, endedAt } of supersedable) {
      const superseded = supersedeWorkOrder(workOrder, {
        assignment: { assignmentId: workOrder.assignmentId, endedAt },
      });
      const cancelled = await save(runtime, tx, superseded.change);
      records.push(superseded.transition);
      await auditWorkOrder(runtime, tx, {
        actor,
        action: 'work-order.supersede',
        reason: 'ASSIGNMENT_ENDED_REASSIGNED',
        before: workOrder,
        after: cancelled,
        extra: { new_assignment_id: assignmentId },
      });
    }

    const prepared = prepareWorkOrder(
      {
        id: runtime.newId(),
        serviceRequestId: assignment.serviceRequestId,
        assignmentId,
        technicianId: assignment.technicianId,
      },
      await runtime.workOrders.listWorkOrdersForServiceRequest(tx, assignment.serviceRequestId),
    );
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
): Promise<CommandResult<WorkOrderCommandData>> {
  const actor = userActor(input.actor, name);
  const id = readId(input.workOrderId, 'work_order_id');
  return observed(runtime, name, id, async () => {
    const workOrder = await runtime.workOrders.loadWorkOrder(tx, id);
    if (workOrder === undefined) throw new AppError(SERVICE_WORK_ORDER_NOT_FOUND);
    if (!(await claimOperation(runtime, tx, { type: 'WorkOrder', id }, input.operationId, name))) {
      return unchanged(workOrder);
    }
    requireExpectedVersion(workOrder.version, input.expectedVersion);
    return work({ actor, workOrder, now: runtime.clock() });
  });
}

/**
 * `RecordCustomerSignoff` recorded by a person at the homeowner's explicit instruction (OD-W5-09,
 * D-11): `COMPLETED -> CUSTOMER_REVIEW` first (the FIX-SVC-003 hand-off m1; nothing else opens the
 * review in the alpha), then the sign-off of the technician completion, signed by the request's
 * creator (read through Fulfillment) and recorded by the person, who may never be the signer.
 */
export const recordCustomerSignoffCommand = (
  runtime: ServiceRuntime,
  tx: Transaction,
  input: StaffWorkOrderInput,
): Promise<CommandResult<WorkOrderCommandData>> =>
  asStaff(runtime, tx, input, 'RecordCustomerSignoff', async (c) => {
    const parties = await requestParties(runtime, c.workOrder.serviceRequestId);
    if (parties === null) throw portUnavailable();
    const completion = await runtime.workOrders.loadTechnicianCompletion(tx, c.workOrder.id);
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
      signedOffAt: c.now,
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
      }),
    );
    await handOver(runtime, tx, 'RecordCustomerSignoff', records, c.actor);
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.signoff.recorded-for-homeowner',
      reason: 'HOMEOWNER_INSTRUCTION',
      before: c.workOrder,
      after: current,
      extra: { customer_signoff_id: signoff.id, recorded_for_homeowner: true },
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
