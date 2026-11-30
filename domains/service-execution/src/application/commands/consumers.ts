import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';
import { isRecord } from '@fixora/shared-types';

import {
  ACCOUNT_ERASURE_REQUESTED_EVENT_TYPE,
  TECHNICIAN_ARRIVED_EVENT_TYPE,
  TECHNICIAN_ASSIGNED_EVENT_TYPE,
} from '../../contracts/events.js';
import type { WorkOrder } from '../../domain/aggregates/model.js';
import {
  SERVICE_ASSIGNMENT_ENDED,
  SERVICE_ASSIGNMENT_NOT_FOUND,
} from '../../domain/errors/service-application-errors.js';
import {
  SERVICE_OPEN_WORK_ORDER_EXISTS,
  SERVICE_PRECONDITION_NOT_MET,
} from '../../domain/errors/service-rule-errors.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { isTerminalWorkOrderState } from '../../domain/state-machines/transitions.js';
import {
  type VisitCatchUp,
  type VisitFact,
  dueVisitMoves,
} from '../../domain/state-machines/work-order-operations.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import {
  type ServiceRuntime,
  assignmentContext,
  auditActorOf,
  claimOperation,
  handOver,
  systemActorOf,
} from './runtime.js';
import { ERASURE_HELD_REPORT_CONSUMER, onAccountErasureRequested } from './erasure-held-report.js';
import { TECHNICIAN_ASSIGNED_CONSUMER, createWorkOrderCommand } from './staff-commands.js';
import { VISIT_OPERATIONS } from './technician-commands.js';

/**
 * The Service Execution consumers (FIX-SVC-004 D-7, D-8, and the G-SVC-DEL-1 held report of
 * `erasure-held-report.ts`, which writes only its audit row; specification section 10; ADR-0011 T3,
 * E1, S4, S6). Each runs inside `consumeOnce` in the runner's transaction, as its OWN registered
 * consumer actor (ADR-0012 R4), and writes only `service` rows through this domain's own commands,
 * operations and repositories (plus the platform audit row and the outbox). It reads Marketplace
 * Fulfillment only through the port (a failed read is retried, never a pass). Dedupe is twofold: the
 * platform marker refuses a redelivery before the handler, and every effect is held by a durable key
 * (`UNIQUE (assignment_id)` for creation, an operation key per event and work order for the visit
 * moves), so a redelivery after the marker is gone, or two deliveries at once, change nothing.
 *
 * A refusal the domain decided and a retry cannot change is acknowledged; when a person has to act
 * on it (the OD-W5-02 path) it is recorded as one audit row with the stable code, never looped on and
 * never dropped silently.
 */

export { ERASURE_HELD_REPORT_CONSUMER, TECHNICIAN_ASSIGNED_CONSUMER };
export const TECHNICIAN_ARRIVED_CONSUMER = 'service-execution.technician-arrived';

/**
 * The consumers' registry keys are their names (system-actor registry version 21; the held report of
 * G-SVC-DEL-1, version 28).
 */
export const SERVICE_CONSUMER_NAMES = Object.freeze([
  TECHNICIAN_ASSIGNED_CONSUMER,
  TECHNICIAN_ARRIVED_CONSUMER,
  ERASURE_HELD_REPORT_CONSUMER,
] as const);

/** The audit actions of the two "a person must act" records (OD-W5-02; plan section 5). */
export const NEEDS_PERSON_ACTIONS = Object.freeze({
  creation: 'work-order.creation-needs-person',
  visitNotReached: 'work-order.visit-not-reached',
} as const);

/** FIX-SVC-007 D-2: the scope a needs-person record's id is derived in (consumer, event, subject). */
const NEEDS_PERSON_RECORD_SCOPE = 'needs-person-record';

/**
 * `CreateWorkOrder` refusals a redelivery cannot change (D-7): a person resolves the first two, the
 * last two are a later Fulfillment fact that makes the work order unnecessary (the request was
 * cancelled or taken over before the event was consumed; a new assignment brings its own event).
 */
const NEEDS_PERSON = new Set<string>([
  SERVICE_OPEN_WORK_ORDER_EXISTS.code,
  SERVICE_ASSIGNMENT_NOT_FOUND.code,
]);
const nothingToDo = (error: { readonly code: string; readonly details?: unknown }): boolean =>
  error.code === SERVICE_ASSIGNMENT_ENDED.code ||
  (error.code === SERVICE_PRECONDITION_NOT_MET.code &&
    isRecord(error.details) &&
    error.details.precondition === 'REQUEST_CLOSED');

const eventIdOf = (name: string, event: EventEnvelope): string => {
  const id = typeof event.event_id === 'string' ? event.event_id.toLowerCase() : '';
  if (!isUuid(id)) throw new TypeError(`${name}: the event id is not a uuid`);
  return id;
};

const uuidField = (name: string, event: EventEnvelope, field: string): string => {
  if (!isRecord(event.payload)) throw new TypeError(`${name}: the payload is not an object`);
  const value = event.payload[field];
  const id = typeof value === 'string' ? value.toLowerCase() : value;
  if (!isUuid(id)) throw new TypeError(`${name}: ${field} is not a uuid`);
  return id;
};

function logged(
  runtime: ServiceRuntime,
  consumer: string,
  outcome: string,
  fields: Readonly<Record<string, string>>,
): void {
  try {
    runtime.logger.info('service consumer', { consumer, outcome, ...fields });
  } catch {
    // telemetry never fails the work
  }
}

/** `TECHNICIAN_ASSIGNED` -> `CreateWorkOrder` for the assignment (outline A-1; FIX-SVC-002 H-1). */
async function onTechnicianAssigned(
  runtime: ServiceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = TECHNICIAN_ASSIGNED_CONSUMER;
  const eventId = eventIdOf(name, event);
  const assignmentId = uuidField(name, event, 'assignment_id');
  const actor = systemActorOf(runtime, name);
  try {
    const created = await createWorkOrderCommand(runtime, tx, {
      actor,
      operationId: derivedOperationId(name, eventId),
      assignmentId,
    });
    logged(runtime, name, created.outcome, { work_order_id: created.aggregateId });
    return created.outcome === 'created' ? 'applied' : 'skipped';
  } catch (error) {
    if (!isAppError(error)) throw error;
    // Review item 2: only a PURE refusal is acknowledged, one the command decided from what it read
    // before its first write (D-7). A refusal translated from a database constraint (a racing
    // creation lost on the one-open-work-order index, sql.ts) carries the database error as its
    // cause: the transaction is already aborted, so nothing more can be written in it. It is
    // rethrown and the delivery retries in a fresh transaction, where the same refusal is then pure.
    if (error.cause !== undefined) throw error;
    if (nothingToDo(error)) {
      logged(runtime, name, 'skipped', { assignment_id: assignmentId, error_code: error.code });
      return 'skipped';
    }
    if (!NEEDS_PERSON.has(error.code)) throw error;
    // Review item 1: one record per event, even when the platform marker is gone. No work order
    // exists for the assignment, so the key is claimed in the WorkOrder key space under the
    // assignment's id (a uuid no work order holds; a separate aggregate type would need a service
    // migration of the aggregate_operations CHECK), with an id derived from the event.
    const first = await claimOperation(
      runtime,
      tx,
      { type: 'WorkOrder', id: assignmentId },
      derivedOperationId(name, eventId),
      'RecordCreationNeedsPerson',
    );
    if (!first) return 'skipped';
    await runtime.audit(tx, {
      actor: auditActorOf(actor),
      action: NEEDS_PERSON_ACTIONS.creation,
      resource: { type: 'assignment', id: assignmentId },
      reason: error.code,
      after: { error_code: error.code },
    });
    // FIX-SVC-007 D-2: the record staff read, beside the audit row, in the same transaction
    await runtime.exceptions.recordNeedsPerson(tx, {
      id: derivedOperationId(NEEDS_PERSON_RECORD_SCOPE, name, eventId, assignmentId),
      kind: 'CREATION_NEEDS_PERSON',
      errorCode: error.code,
      serviceRequestId: uuidField(name, event, 'service_request_id'),
      assignmentId,
      workOrderId: null,
      sourceEventId: eventId,
      recordedAt: runtime.clock(),
    });
    try {
      runtime.logger.warn('service consumer needs a person', {
        consumer: name,
        assignment_id: assignmentId,
        error_code: error.code,
      });
    } catch {
      // telemetry never fails the work
    }
    return 'skipped';
  }
}

/** The open work order of the request that is this technician's, if any. */
async function openWorkOrderOf(
  runtime: ServiceRuntime,
  tx: Transaction,
  serviceRequestId: string,
  technicianId: string,
): Promise<WorkOrder | undefined> {
  const orders = await runtime.workOrders.listWorkOrdersForServiceRequest(tx, serviceRequestId);
  return orders.find((w) => w.technicianId === technicianId && !isTerminalWorkOrderState(w.state));
}

/**
 * `TECHNICIAN_ARRIVED` -> the visit moves still due (FIX-SVC-003 hand-off; specification amendment of
 * 2026-11-24, section 10). The event is the trigger; the live appointment read through the
 * Fulfillment port is the fact. `SERVICE_INVALID_STATE_TRANSITION` is never read as "already done":
 * `dueVisitMoves` tells the cases apart.
 */
async function onTechnicianArrived(
  runtime: ServiceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = TECHNICIAN_ARRIVED_CONSUMER;
  const eventId = eventIdOf(name, event);
  const requestId = uuidField(name, event, 'service_request_id');
  const technicianId = uuidField(name, event, 'technician_id');
  const workOrder = await openWorkOrderOf(runtime, tx, requestId, technicianId);
  // none yet: ConfirmScope runs the due moves when the work order reaches SCOPE_CONFIRMED
  if (workOrder === undefined) {
    logged(runtime, name, 'skipped', { service_request_id: requestId });
    return 'skipped';
  }
  const context = await assignmentContext(runtime, workOrder.assignmentId);
  if (
    context?.endedAt !== null ||
    context.technicianId !== workOrder.technicianId ||
    context.serviceRequestId !== workOrder.serviceRequestId
  ) {
    // frozen (FIX-SVC-002 review M1): nobody is assigned to the visit any more
    logged(runtime, name, 'skipped', { work_order_id: workOrder.id });
    return 'skipped';
  }
  const claimed = await claimOperation(
    runtime,
    tx,
    { type: 'WorkOrder', id: workOrder.id },
    derivedOperationId(name, eventId, workOrder.id),
    'RecordVisitFromArrival',
  );
  if (!claimed) return 'skipped';
  const live = context.liveAppointment;
  const visit: VisitFact | undefined =
    live === null
      ? undefined
      : {
          assignmentId: workOrder.assignmentId,
          appointmentId: live.appointmentId,
          appointmentState: live.state,
        };
  const catchUp: VisitCatchUp =
    visit === undefined
      ? { moves: [], reason: 'VISIT_NOT_REACHED' }
      : dueVisitMoves(workOrder, visit);
  const actor = systemActorOf(runtime, name);
  if (catchUp.reason === 'VISIT_NOT_REACHED') {
    // an arrival Fulfillment no longer shows (a reschedule, a no-show): a person looks at it
    await runtime.audit(tx, {
      actor: auditActorOf(actor),
      action: NEEDS_PERSON_ACTIONS.visitNotReached,
      resource: { type: 'work_order', id: workOrder.id },
      reason: catchUp.reason,
      before: { state: workOrder.state, version: workOrder.version },
    });
    // FIX-SVC-007 D-2: the record staff read, beside the audit row, in the same transaction
    await runtime.exceptions.recordNeedsPerson(tx, {
      id: derivedOperationId(NEEDS_PERSON_RECORD_SCOPE, name, eventId, workOrder.id),
      kind: 'VISIT_NOT_REACHED',
      errorCode: catchUp.reason,
      serviceRequestId: workOrder.serviceRequestId,
      assignmentId: workOrder.assignmentId,
      workOrderId: workOrder.id,
      sourceEventId: eventId,
      recordedAt: runtime.clock(),
    });
    logged(runtime, name, 'skipped', { work_order_id: workOrder.id, reason: catchUp.reason });
    return 'skipped';
  }
  if (catchUp.reason !== 'DUE' || visit === undefined) {
    logged(runtime, name, 'skipped', { work_order_id: workOrder.id, reason: catchUp.reason });
    return 'skipped';
  }
  let current = workOrder;
  const records: TransitionRecord[] = [];
  for (const move of catchUp.moves) {
    const step = VISIT_OPERATIONS[move](current, { visit });
    current = await runtime.workOrders.saveWorkOrder(tx, step.change);
    records.push(step.transition);
  }
  await handOver(runtime, tx, 'RecordVisitFromArrival', records, actor);
  logged(runtime, name, 'applied', { work_order_id: workOrder.id, state: current.state });
  return 'applied';
}

function consumer(
  runtime: ServiceRuntime,
  name: string,
  eventType: string,
  handle: (
    runtime: ServiceRuntime,
    tx: Transaction,
    event: EventEnvelope,
  ) => Promise<ConsumerEffect>,
): EventConsumer {
  return defineEventConsumer({
    name,
    eventType,
    versions: [1],
    handle: (tx, event) => handle(runtime, tx, event),
  });
}

export function createServiceConsumers(runtime: ServiceRuntime): readonly EventConsumer[] {
  return Object.freeze([
    consumer(
      runtime,
      TECHNICIAN_ASSIGNED_CONSUMER,
      TECHNICIAN_ASSIGNED_EVENT_TYPE,
      onTechnicianAssigned,
    ),
    consumer(
      runtime,
      TECHNICIAN_ARRIVED_CONSUMER,
      TECHNICIAN_ARRIVED_EVENT_TYPE,
      onTechnicianArrived,
    ),
    // G-SVC-DEL-1 (founder round 31): the held report in the ADR-0017 account-deletion run
    consumer(
      runtime,
      ERASURE_HELD_REPORT_CONSUMER,
      ACCOUNT_ERASURE_REQUESTED_EVENT_TYPE,
      onAccountErasureRequested,
    ),
  ]);
}
