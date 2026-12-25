import { AppError } from '@fixora/platform-errors';

import type {
  CompletionEvidence,
  CustomerSignoff,
  NewScopeChange,
  NewScopeConfirmation,
  NewTechnicianCompletion,
  NewWorkOrder,
  RejectionPathChoice,
  ScopeChange,
  ScopeChangeDecisionInput,
  TechnicianCompletion,
  WorkOrder,
  WorkOrderChange,
} from '../aggregates/model.js';
import {
  SERVICE_INVALID_STATE_TRANSITION,
  SERVICE_OPEN_WORK_ORDER_EXISTS,
  SERVICE_SCOPE_VERSION_STALE,
} from '../errors/service-rule-errors.js';
import { SERVICE_SCOPE_CHANGE_PENDING } from '../errors/service-errors.js';
import { assertThat, isRecord, isUuid } from '../value-objects/checks.js';
import type {
  CancellationCause,
  ScopeChangeDecision,
  WorkOrderState,
} from '../value-objects/vocabulary.js';
import {
  type ServiceActor,
  type TransitionRecord,
  assertAggregate,
  assertInstant,
  assertWorkOrder,
  inputField,
  moveTarget,
  precondition,
  record,
  requireOwnTechnician,
  requirePerson,
} from './common.js';
import { type CompletionConditions, requireCompletionConditions } from './completion.js';
import {
  type ScopeHistory,
  assertScopeHistory,
  authorisedScopeVersion,
  latestScopeVersion,
  pendingScopeChange,
} from './scope.js';
import {
  SCOPE_CHANGE_MACHINE,
  VISIT_REACHED,
  type VisitOperation,
  STAFF_CLOSABLE_STATES,
  WORK_ORDER_MACHINE,
  type WorkOrderOperation,
  isTerminalWorkOrderState,
} from './transitions.js';

/**
 * SERVICE-ONLY. The `WorkOrder` operations of FIX-SVC-003 (plan section 3), the scope-change branch
 * included. Each is a pure function of the loaded work order and explicit inputs: it returns the
 * change to save under the version it read (the FIX-SVC-001 compare-and-set) and a transition record
 * per aggregate moved, or throws and has written nothing. No controller, job or consumer sets a
 * work-order state: this is the only code that picks a target.
 *
 * Operations that also write a child record (`confirmScope`, `completeWork`) return it beside the
 * change: the caller saves the change first, then writes the child under the work-order version the
 * save returned, in the same transaction. Moves with no command (plan D-4) are legal operations whose
 * triggers FIX-SVC-002 and FIX-SVC-004 decide. `CANCELLED` is entered after a rejected scope change,
 * by supersession once Fulfillment has ended the assignment (OD-SVC-003-01 option N), or by the
 * audited staff close once the assignment has ended (OD-SVC-003-02, OD-SVC-003-05 option A).
 */

export interface WorkOrderResult {
  readonly change: WorkOrderChange;
  readonly transition: TransitionRecord;
}

function move(workOrder: WorkOrder, operation: WorkOrderOperation): WorkOrderResult {
  assertWorkOrder(workOrder, operation);
  const to: WorkOrderState = moveTarget(WORK_ORDER_MACHINE, workOrder.state, operation);
  return Object.freeze({
    change: Object.freeze({ id: workOrder.id, state: to, version: workOrder.version }),
    transition: record(WORK_ORDER_MACHINE, operation, workOrder, workOrder.state, to),
  });
}

/** A move into `CANCELLED`, with its cause stated on the record (G-COM-004-1 step 1, D-1). */
function cancelling(result: WorkOrderResult, cause: CancellationCause): WorkOrderResult {
  return Object.freeze({
    change: result.change,
    transition: Object.freeze({ ...result.transition, cancellationCause: cause }),
  });
}

// creation (decision D-6) -------------------------------------------------------------------------

/**
 * The input of `CreateWorkOrder`: refused with `SERVICE_OPEN_WORK_ORDER_EXISTS` while the request
 * has a work order that is not `CLOSED` or `CANCELLED`. `existing` is every work order of the
 * request; the partial unique index of migration `0054` decides a race the list cannot see.
 */
export function prepareWorkOrder(
  input: NewWorkOrder,
  existing: readonly WorkOrder[],
): NewWorkOrder {
  const operation = 'prepareWorkOrder';
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isUuid(input.serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
  assertThat(isUuid(input.assignmentId), operation, 'assignmentId', 'a lowercase uuid');
  assertThat(isUuid(input.technicianId), operation, 'technicianId', 'a lowercase uuid');
  assertThat(input.id === undefined || isUuid(input.id), operation, 'id', 'a lowercase uuid');
  if (!Array.isArray(existing)) throw new TypeError(`${operation}: existing must be an array`);
  for (const w of Array.from(existing as unknown[])) {
    assertWorkOrder(w, operation);
    if (w.serviceRequestId !== input.serviceRequestId) {
      throw new TypeError(`${operation}: existing must be work orders of the same request`);
    }
    if (!isTerminalWorkOrderState(w.state)) throw new AppError(SERVICE_OPEN_WORK_ORDER_EXISTS);
  }
  return Object.freeze({
    ...(input.id === undefined ? {} : { id: input.id }),
    serviceRequestId: input.serviceRequestId,
    assignmentId: input.assignmentId,
    technicianId: input.technicianId,
  });
}

// the chain of specification section 5 ------------------------------------------------------------

/** `AcceptWorkOrder`: the work order's own technician accepts it. */
export function acceptWorkOrder(
  workOrder: WorkOrder,
  input: { readonly actor: ServiceActor },
): WorkOrderResult {
  assertWorkOrder(workOrder, 'acceptWorkOrder');
  requireOwnTechnician(workOrder, inputField(input, 'actor'), 'acceptWorkOrder');
  return move(workOrder, 'acceptWorkOrder');
}

/** No command (A-2): the technician begins reviewing the brief. Trigger: FIX-SVC-002. */
export const beginTechnicianReview = (workOrder: WorkOrder): WorkOrderResult =>
  move(workOrder, 'beginTechnicianReview');

/**
 * FIX-TECH-007 (lead ruling, G-TECH-007-1): whether `AcceptWorkOrder` would move the work order now,
 * through the command's OWN pure steps (`acceptWorkOrder`, then `beginTechnicianReview` on its result,
 * as the command runs them), for the work order's own technician. Only a state refusal
 * (`SERVICE_INVALID_STATE_TRANSITION`) is "no"; any other failure propagates. The actor's standing and
 * the live assignment are the caller's: the technician read that uses this has already applied the
 * command's own checks.
 */
export function mayAcceptWorkOrder(workOrder: WorkOrder): boolean {
  assertWorkOrder(workOrder, 'mayAcceptWorkOrder');
  try {
    const accepted = acceptWorkOrder(workOrder, {
      actor: { kind: 'TECHNICIAN', technicianId: workOrder.technicianId },
    });
    beginTechnicianReview({ ...workOrder, state: accepted.change.state });
    return true;
  } catch (failure) {
    if (failure instanceof AppError && failure.code === SERVICE_INVALID_STATE_TRANSITION.code) {
      return false;
    }
    throw failure;
  }
}

export interface ConfirmScopeInput {
  readonly actor: ServiceActor;
  /** The version the technician confirms: must be the latest (decision D-8). */
  readonly scopeVersionId: string;
  readonly scope: ScopeHistory;
  readonly confirmedAt: Date;
}

export interface ConfirmScopeResult extends WorkOrderResult {
  /** Written after the change is saved, under the version the save returned. */
  readonly confirmation: NewScopeConfirmation;
}

/**
 * `ConfirmScope` (invariant 2, OD-W5-03): the work order's own technician confirms the latest scope
 * version. An older version is `SERVICE_SCOPE_VERSION_STALE`; no version is `NO_SCOPE_VERSION`.
 */
export function confirmScope(workOrder: WorkOrder, input: ConfirmScopeInput): ConfirmScopeResult {
  const operation = 'confirmScope';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const technicianId = requireOwnTechnician(workOrder, input.actor, operation);
  const result = move(workOrder, operation);
  assertScopeHistory(input.scope, workOrder.id, operation);
  assertThat(isUuid(input.scopeVersionId), operation, 'scopeVersionId', 'a lowercase uuid');
  assertInstant(input.confirmedAt, operation, 'confirmedAt');
  const latest = latestScopeVersion(input.scope.versions);
  if (latest === undefined) throw precondition('NO_SCOPE_VERSION');
  if (latest.id !== input.scopeVersionId) throw new AppError(SERVICE_SCOPE_VERSION_STALE);
  return Object.freeze({
    ...result,
    confirmation: Object.freeze({
      scopeVersionId: latest.id,
      confirmedByTechnicianId: technicianId,
      confirmedAt: input.confirmedAt,
    }),
  });
}

/**
 * Decision D-3 (outline G-8): the Fulfillment appointment fact the caller read through the port.
 * Fulfillment owns the visit; the work order follows it.
 */
export interface VisitFact {
  readonly assignmentId: string;
  /** The live appointment of the assignment (a reschedule retires one and opens another). */
  readonly appointmentId: string;
  /** The Fulfillment appointment state, as read. Anything not listed in `VISIT_REACHED` refuses. */
  readonly appointmentState: string;
}

function visitMove(
  workOrder: WorkOrder,
  operation: VisitOperation,
  visit: unknown,
): WorkOrderResult {
  const result = move(workOrder, operation);
  const appointmentId = assertVisitFact(workOrder, visit, operation);
  const fact = visit as Record<string, unknown>;
  const reached: readonly string[] = VISIT_REACHED[operation];
  if (!reached.includes(fact.appointmentState as string)) throw precondition('VISIT_NOT_REACHED');
  return Object.freeze({
    change: result.change,
    transition: Object.freeze({ ...result.transition, appointmentId }),
  });
}

function assertVisitFact(workOrder: WorkOrder, visit: unknown, operation: string): string {
  assertThat(isRecord(visit), operation, 'visit', 'a visit fact');
  const fact = visit as Record<string, unknown>;
  if (fact.assignmentId !== workOrder.assignmentId) {
    throw new TypeError(`${operation}: visit must be the work order's own assignment`);
  }
  assertThat(isUuid(fact.appointmentId), operation, 'visit.appointmentId', 'a lowercase uuid');
  assertThat(
    typeof fact.appointmentState === 'string',
    operation,
    'visit.appointmentState',
    'a string',
  );
  return fact.appointmentId as string;
}

/** The visit moves in chain order; each starts from the state the previous one enters. */
export const VISIT_MOVES: readonly VisitOperation[] = Object.freeze([
  'recordVisitScheduled',
  'recordTechnicianEnRoute',
  'recordTechnicianArrived',
]);

/**
 * How far along the visit chain a work order is: 0 at `SCOPE_CONFIRMED`, 3 at `ARRIVED` and every
 * state reachable only through it, -1 before `SCOPE_CONFIRMED`. A test derives the same levels from
 * the transition table.
 */
const VISIT_LEVEL: Readonly<Record<WorkOrderState, number>> = Object.freeze({
  CREATED: -1,
  ACCEPTED: -1,
  TECH_REVIEW: -1,
  SCOPE_CONFIRMED: 0,
  SCHEDULED: 1,
  EN_ROUTE: 2,
  ARRIVED: 3,
  IN_PROGRESS: 3,
  COMPLETED: 3,
  CUSTOMER_REVIEW: 3,
  CLOSED: 3,
  SCOPE_CHANGE_PENDING: 3,
  CUSTOMER_APPROVED: 3,
  CUSTOMER_REJECTED: 3,
  CANCELLED: 3,
});

export type VisitCatchUpReason =
  /** `moves` is not empty: run them in order, each under the version the previous save returned. */
  | 'DUE'
  /** The work order is already at or past every move the visit has reached: nothing to do. */
  | 'ALREADY_DONE'
  /**
   * The work order has not reached `SCOPE_CONFIRMED`: nothing can move now. Not done and not lost:
   * the `ConfirmScope` command (FIX-SVC-002) runs this helper again after it confirms the scope.
   */
  | 'WORK_ORDER_BEHIND'
  /** The appointment has not reached a visit state (or is retired, cancelled, a no-show, unknown). */
  | 'VISIT_NOT_REACHED';

export interface VisitCatchUp {
  readonly moves: readonly VisitOperation[];
  readonly reason: VisitCatchUpReason;
}

/**
 * Review M1: the visit moves now due for a work order, given the Fulfillment fact of its live
 * appointment. Lets a caller tell "already at or past this move" from "not yet at the state the move
 * starts from", which the operations' single refusal code cannot.
 */
export function dueVisitMoves(workOrder: WorkOrder, visit: VisitFact): VisitCatchUp {
  const operation = 'dueVisitMoves';
  assertWorkOrder(workOrder, operation);
  assertVisitFact(workOrder, visit, operation);
  const visitLevel = VISIT_MOVES.filter((m) =>
    (VISIT_REACHED[m] as readonly string[]).includes(visit.appointmentState),
  ).length;
  const level = VISIT_LEVEL[workOrder.state];
  const result = (moves: readonly VisitOperation[], reason: VisitCatchUpReason): VisitCatchUp =>
    Object.freeze({ moves: Object.freeze([...moves]), reason });
  if (visitLevel === 0) return result([], 'VISIT_NOT_REACHED');
  if (level < 0) return result([], 'WORK_ORDER_BEHIND');
  if (level >= visitLevel) return result([], 'ALREADY_DONE');
  return result(VISIT_MOVES.slice(level, visitLevel), 'DUE');
}

/** No command: the appointment is scheduled (or further). Trigger: FIX-SVC-002 after `confirmScope`. */
export const recordVisitScheduled = (workOrder: WorkOrder, input: { readonly visit: VisitFact }) =>
  visitMove(workOrder, 'recordVisitScheduled', inputField(input, 'visit'));

/** No command: the technician is on the way (or has arrived). Trigger: the FIX-SVC-004 consumer. */
export const recordTechnicianEnRoute = (
  workOrder: WorkOrder,
  input: { readonly visit: VisitFact },
) => visitMove(workOrder, 'recordTechnicianEnRoute', inputField(input, 'visit'));

/** Section 10 `TECHNICIAN_ARRIVED`: the technician has arrived. Trigger: the FIX-SVC-004 consumer. */
export const recordTechnicianArrived = (
  workOrder: WorkOrder,
  input: { readonly visit: VisitFact },
) => visitMove(workOrder, 'recordTechnicianArrived', inputField(input, 'visit'));

/** `StartWork`: the work order's own technician starts the confirmed work. */
export function startWork(
  workOrder: WorkOrder,
  input: { readonly actor: ServiceActor },
): WorkOrderResult {
  assertWorkOrder(workOrder, 'startWork');
  requireOwnTechnician(workOrder, inputField(input, 'actor'), 'startWork');
  return move(workOrder, 'startWork');
}

export interface CompleteWorkInput {
  readonly actor: ServiceActor;
  /** The governed configuration (OD-W5-08), or null while none is supplied: then refused. */
  readonly conditions: CompletionConditions | null;
  /** Every evidence object of the work order. */
  readonly evidence: readonly CompletionEvidence[];
  readonly completedAt: Date;
}

export interface CompleteWorkResult extends WorkOrderResult {
  /** Written after the change is saved, under the version the save returned. */
  readonly completion: NewTechnicianCompletion;
  /** The configuration applied, for the caller's audit. */
  readonly conditionsApplied: CompletionConditions;
}

/** `CompleteWork` (invariant 5): the configured evidence conditions must hold (decision D-7). */
export function completeWork(workOrder: WorkOrder, input: CompleteWorkInput): CompleteWorkResult {
  const operation = 'completeWork';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const technicianId = requireOwnTechnician(workOrder, input.actor, operation);
  const result = move(workOrder, operation);
  assertInstant(input.completedAt, operation, 'completedAt');
  const conditionsApplied = requireCompletionConditions(
    input.conditions,
    input.evidence,
    workOrder.id,
    operation,
  );
  return Object.freeze({
    ...result,
    completion: Object.freeze({
      completedByTechnicianId: technicianId,
      completedAt: input.completedAt,
    }),
    conditionsApplied,
  });
}

/** No command (OD-W5-09: no trigger in the alpha; the work order stays COMPLETED). */
export function openCustomerReview(
  workOrder: WorkOrder,
  input: { readonly completion: TechnicianCompletion | undefined },
): WorkOrderResult {
  const operation = 'openCustomerReview';
  const result = move(workOrder, operation);
  const completion = inputField(input, 'completion') as TechnicianCompletion | undefined;
  if (completion === undefined) throw precondition('NO_TECHNICIAN_COMPLETION');
  assertThat(
    isRecord(completion) && completion.workOrderId === workOrder.id,
    operation,
    'completion',
    "the work order's own completion",
  );
  return result;
}

/**
 * `CloseWorkOrder`: needs a recorded sign-off of this work order. Closing a work order nobody signed
 * off is OD-W5-09's open part and is not offered (fail closed).
 */
export function closeWorkOrder(
  workOrder: WorkOrder,
  input: { readonly signoff: CustomerSignoff | undefined },
): WorkOrderResult {
  const operation = 'closeWorkOrder';
  const result = move(workOrder, operation);
  const signoff = inputField(input, 'signoff') as CustomerSignoff | undefined;
  if (signoff === undefined) throw precondition('NO_CUSTOMER_SIGNOFF');
  assertThat(
    isRecord(signoff) && signoff.workOrderId === workOrder.id,
    operation,
    'signoff',
    "the work order's own sign-off",
  );
  return result;
}

// the scope-change branch ---------------------------------------------------------------------------

export interface RequestScopeChangeInput {
  readonly actor: ServiceActor;
  /** The proposal, already appended (decision D-8): the latest version, based on the authorised one. */
  readonly proposedScopeVersionId: string;
  readonly scope: ScopeHistory;
  readonly requestedAt: Date;
  readonly id?: string;
}

export interface RequestScopeChangeResult extends WorkOrderResult {
  readonly scopeChange: NewScopeChange;
}

/**
 * `RequestScopeChange` (OD-W5-03, OD-W5-06): the work order's own technician proposes the latest
 * scope version, based on the current authorised one. The change is created `PENDING`; nothing
 * auto-approves it. A second pending change is `SERVICE_SCOPE_CHANGE_PENDING`.
 */
export function requestScopeChange(
  workOrder: WorkOrder,
  input: RequestScopeChangeInput,
): RequestScopeChangeResult {
  const operation = 'requestScopeChange';
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const technicianId = requireOwnTechnician(workOrder, input.actor, operation);
  const result = move(workOrder, operation);
  assertScopeHistory(input.scope, workOrder.id, operation);
  assertThat(isUuid(input.proposedScopeVersionId), operation, 'proposedScopeVersionId', 'a uuid');
  assertThat(input.id === undefined || isUuid(input.id), operation, 'id', 'a lowercase uuid');
  assertInstant(input.requestedAt, operation, 'requestedAt');
  if (pendingScopeChange(input.scope) !== undefined)
    throw new AppError(SERVICE_SCOPE_CHANGE_PENDING);
  const base = authorisedScopeVersion(input.scope);
  if (base === undefined) throw precondition('NO_AUTHORISED_SCOPE');
  const proposed = latestScopeVersion(input.scope.versions);
  if (
    proposed?.id !== input.proposedScopeVersionId ||
    proposed.id === base.id ||
    proposed.basedOnScopeVersionId !== base.id
  ) {
    throw new AppError(SERVICE_SCOPE_VERSION_STALE);
  }
  if (input.scope.changes.some((c) => c.proposedScopeVersionId === proposed.id)) {
    throw precondition('SCOPE_VERSION_ALREADY_PROPOSED');
  }
  return Object.freeze({
    ...result,
    scopeChange: Object.freeze({
      ...(input.id === undefined ? {} : { id: input.id }),
      workOrderId: workOrder.id,
      baseScopeVersionId: base.id,
      proposedScopeVersionId: proposed.id,
      requestedByTechnicianId: technicianId,
      requestedAt: input.requestedAt,
    }),
  });
}

export interface DecideScopeChangeInput {
  /** The deciding person, authenticated; who may decide (OD-W5-05) is FIX-SVC-002's authorization. */
  readonly actor: ServiceActor;
  /** The change version the person saw (decision D-14). */
  readonly expectedChangeVersion: number;
  /** The proposed scope version the person saw (decision D-14). */
  readonly proposedScopeVersionId: string;
  readonly scope: ScopeHistory;
  readonly decidedAt: Date;
}

export interface DecideScopeChangeResult {
  readonly change: WorkOrderChange;
  readonly decision: ScopeChangeDecisionInput;
  /** The work-order record first, then the scope-change record. */
  readonly transitions: readonly [TransitionRecord, TransitionRecord];
}

function decide(
  workOrder: WorkOrder,
  scopeChange: ScopeChange,
  input: DecideScopeChangeInput,
  operation: 'approveScopeChange' | 'rejectScopeChange',
  status: ScopeChangeDecision,
): DecideScopeChangeResult {
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const userId = requirePerson(input.actor, operation);
  const woResult = move(workOrder, operation);
  assertAggregate(scopeChange, operation, 'scopeChange');
  if (scopeChange.workOrderId !== workOrder.id) {
    throw new TypeError(`${operation}: scopeChange must be the work order's own`);
  }
  const changeTo = moveTarget(SCOPE_CHANGE_MACHINE, scopeChange.status, operation);
  assertScopeHistory(input.scope, workOrder.id, operation);
  assertThat(
    Number.isSafeInteger(input.expectedChangeVersion),
    operation,
    'expectedChangeVersion',
    'an integer',
  );
  assertThat(isUuid(input.proposedScopeVersionId), operation, 'proposedScopeVersionId', 'a uuid');
  assertInstant(input.decidedAt, operation, 'decidedAt');
  assertInstant(scopeChange.requestedAt, operation, 'scopeChange.requestedAt');
  // invariant 4: the person decides exactly the change and the version they saw, on the current scope
  if (
    input.expectedChangeVersion !== scopeChange.version ||
    input.proposedScopeVersionId !== scopeChange.proposedScopeVersionId ||
    authorisedScopeVersion(input.scope)?.id !== scopeChange.baseScopeVersionId
  ) {
    throw new AppError(SERVICE_SCOPE_VERSION_STALE);
  }
  if (input.decidedAt.getTime() < scopeChange.requestedAt.getTime()) {
    throw precondition('DECISION_BEFORE_REQUEST');
  }
  const transitions: readonly [TransitionRecord, TransitionRecord] = [
    woResult.transition,
    record(SCOPE_CHANGE_MACHINE, operation, scopeChange, scopeChange.status, changeTo),
  ];
  return Object.freeze({
    change: woResult.change,
    decision: Object.freeze({
      id: scopeChange.id,
      status,
      decidedByUserId: userId,
      decidedAt: input.decidedAt,
      version: input.expectedChangeVersion,
    }),
    transitions: Object.freeze(transitions),
  });
}

/** `ApproveScopeChange` (invariants 2 and 4): the change and the work order move together. */
export const approveScopeChange = (
  workOrder: WorkOrder,
  scopeChange: ScopeChange,
  input: DecideScopeChangeInput,
): DecideScopeChangeResult =>
  decide(workOrder, scopeChange, input, 'approveScopeChange', 'APPROVED');

/** `RejectScopeChange`: the change and the work order move together; the work stays unauthorised. */
export const rejectScopeChange = (
  workOrder: WorkOrder,
  scopeChange: ScopeChange,
  input: DecideScopeChangeInput,
): DecideScopeChangeResult =>
  decide(workOrder, scopeChange, input, 'rejectScopeChange', 'REJECTED');

/** No command: work resumes under the newly approved scope. Trigger: FIX-SVC-002. */
export function resumeApprovedWork(
  workOrder: WorkOrder,
  input: { readonly scope: ScopeHistory },
): WorkOrderResult {
  const operation = 'resumeApprovedWork';
  const result = move(workOrder, operation);
  const scope = inputField(input, 'scope');
  assertScopeHistory(scope, workOrder.id, operation);
  if (pendingScopeChange(scope) !== undefined) throw precondition('SCOPE_CHANGE_STILL_PENDING');
  return result;
}

export interface AfterRejectionInput {
  /** The technician who recorded the choice: the work order's own (OD-W5-06). */
  readonly chosenBy: ServiceActor;
  /** The person who confirmed it (OD-W5-06). */
  readonly confirmedBy: ServiceActor;
  readonly scope: ScopeHistory;
}

export interface AfterRejectionResult extends WorkOrderResult {
  readonly chosenByTechnicianId: string;
  readonly confirmedByUserId: string;
}

function afterRejection(
  workOrder: WorkOrder,
  input: AfterRejectionInput,
  operation: 'resumeAfterRejection' | 'cancelAfterRejection',
): AfterRejectionResult {
  assertWorkOrder(workOrder, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  const chosenByTechnicianId = requireOwnTechnician(workOrder, input.chosenBy, operation);
  const confirmedByUserId = requirePerson(input.confirmedBy, operation, 'confirmedBy');
  const moved = move(workOrder, operation);
  const result =
    operation === 'cancelAfterRejection' ? cancelling(moved, 'REJECTED_SCOPE_CHANGE') : moved;
  assertScopeHistory(input.scope, workOrder.id, operation);
  if (pendingScopeChange(input.scope) !== undefined)
    throw precondition('SCOPE_CHANGE_STILL_PENDING');
  return Object.freeze({ ...result, chosenByTechnicianId, confirmedByUserId });
}

/** OD-W5-06: after a rejection, work resumes on the last approved scope (technician records, a person confirms). */
export const resumeAfterRejection = (workOrder: WorkOrder, input: AfterRejectionInput) =>
  afterRejection(workOrder, input, 'resumeAfterRejection');

/** OD-W5-06: after a rejection, the work order is cancelled (technician records, a person confirms). */
export const cancelAfterRejection = (workOrder: WorkOrder, input: AfterRejectionInput) =>
  afterRejection(workOrder, input, 'cancelAfterRejection');

// the staff close after the assignment ended (OD-SVC-003-02) ---------------------------------------

export interface CloseAfterAssignmentEndedInput {
  /** The work order's own Fulfillment assignment, read through the port (`endedAt` null while live). */
  readonly assignment: AssignmentEndFact;
  /**
   * The recorded path awaiting a person's confirmation (`rejectionPathAwaitingConfirmation`), or
   * `undefined` when none awaits.
   */
  readonly awaiting: RejectionPathChoice | undefined;
}

export interface CloseAfterAssignmentEndedResult extends WorkOrderResult {
  /** The instant Fulfillment ended the assignment, for the caller's audit. */
  readonly assignmentEndedAt: Date;
}

/** The assignment fact and the awaiting choice, checked after the state (both close rules). */
function requireEndedAndNotAwaitingCancel(
  workOrder: WorkOrder,
  input: CloseAfterAssignmentEndedInput,
  operation: WorkOrderOperation,
): Date {
  const fact = inputField(input, 'assignment');
  assertThat(isRecord(fact), operation, 'assignment', 'an assignment fact');
  const a = fact as Record<string, unknown>;
  if (a.assignmentId !== workOrder.assignmentId) {
    throw new TypeError(`${operation}: assignment must be the work order's own`);
  }
  const endedAt = a.endedAt ?? null;
  if (endedAt === null) throw precondition('ASSIGNMENT_NOT_ENDED');
  assertInstant(endedAt, operation, 'assignment.endedAt');
  const awaiting = inputField(input, 'awaiting');
  if (awaiting !== undefined) {
    assertThat(
      isRecord(awaiting) && awaiting.workOrderId === workOrder.id,
      operation,
      'awaiting',
      "the work order's own awaiting choice",
    );
    if ((awaiting as RejectionPathChoice).choice === 'CANCEL') {
      throw precondition('REJECTION_PATH_AWAITING_CONFIRMATION');
    }
  }
  return endedAt;
}

/**
 * OD-SVC-003-05 option A (founder round 25, 2026-11-28; amendment of 2026-11-28): the table's own
 * operation of the three in-work arrows `IN_PROGRESS`, `SCOPE_CHANGE_PENDING`, `CUSTOMER_APPROVED ->
 * CANCELLED`, taken only once Fulfillment has ended the work order's assignment. Strict: every other
 * state is refused by the table. The staff close reaches it through `closeAfterAssignmentEnded`.
 */
export function cancelAfterAssignmentEnded(
  workOrder: WorkOrder,
  input: CloseAfterAssignmentEndedInput,
): CloseAfterAssignmentEndedResult {
  const operation = 'cancelAfterAssignmentEnded';
  assertWorkOrder(workOrder, operation);
  const result = cancelling(move(workOrder, operation), 'ASSIGNMENT_ENDED');
  const assignmentEndedAt = requireEndedAndNotAwaitingCancel(workOrder, input, operation);
  return Object.freeze({ ...result, assignmentEndedAt });
}

/**
 * The table's one row into `CANCELLED` that the staff close takes from a state (one operation per
 * arrow): the existing `cancelAfterRejection` and supersession rows, whose own preconditions (the
 * technician's recorded choice; the takeover and the reassignment) are NOT applied here, and the
 * in-work rows of 2026-11-28. Any other state names the in-work operation, which the table refuses.
 */
function staffCloseOperationOf(state: WorkOrderState): WorkOrderOperation {
  const fallback = 'cancelAfterAssignmentEnded';
  if (!(STAFF_CLOSABLE_STATES as readonly WorkOrderState[]).includes(state)) return fallback;
  const into = WORK_ORDER_MACHINE.transitions.find((t) => t.from === state && t.to === 'CANCELLED');
  return into?.operation ?? fallback;
}

/**
 * OD-SVC-003-02 (founder round 21) widened by OD-SVC-003-05 option A (founder round 25; plan section
 * 8, D-R4): the one rule of the staff close and its list. A work order in any non-terminal state
 * before `COMPLETED` (`STAFF_CLOSABLE_STATES`) whose Fulfillment assignment has ENDED (any end
 * reason) is closed as `CANCELLED` by a person, through the table's one row for its arrow
 * (`staffCloseOperationOf`); `COMPLETED`, `CUSTOMER_REVIEW` and the terminal states are refused by
 * the table, and a live assignment is `ASSIGNMENT_NOT_ENDED`: no general cancel. A recorded `CANCEL`
 * awaiting confirmation is refused (`ConfirmRejectionPath` closes it, needing no live assignment); a
 * frozen `RESUME`, or no recorded path, may be closed. It takes no actor: who may run it (a person
 * independent of the job) is the command's check, as `supersedeWorkOrder` leaves it.
 */
export function closeAfterAssignmentEnded(
  workOrder: WorkOrder,
  input: CloseAfterAssignmentEndedInput,
): CloseAfterAssignmentEndedResult {
  assertWorkOrder(workOrder, 'closeAfterAssignmentEnded');
  const operation = staffCloseOperationOf(workOrder.state);
  // the staff close's own cause, whichever arrow it takes (G-COM-004-1 step 1, D-1)
  const result = cancelling(move(workOrder, operation), 'ASSIGNMENT_ENDED');
  const assignmentEndedAt = requireEndedAndNotAwaitingCancel(workOrder, input, operation);
  return Object.freeze({ ...result, assignmentEndedAt });
}

// supersession on reassignment (OD-SVC-003-01 option N) --------------------------------------------

/**
 * The end reason Fulfillment records for the GAP-2 staff takeover (FIX-FUL-008; founder round 17). It
 * is a fact of this domain's Fulfillment port, compared as a value: nothing of Fulfillment is imported.
 */
export const ASSIGNMENT_ENDED_BY_TAKEOVER = 'STAFF_TAKEOVER';

/**
 * The Fulfillment fact a supersession needs, read through the Fulfillment port: the work order's own
 * assignment, the instant Fulfillment ended it (`null` while it is live) and why (FIX-FUL-008).
 */
export interface AssignmentEndFact {
  readonly assignmentId: string;
  readonly endedAt: Date | null;
  readonly endReason: string | null;
}

/** The request's current live assignment, the one the new work order is created for. */
export interface ReassignmentFact {
  readonly assignmentId: string;
  readonly serviceRequestId: string;
  readonly assignedAt: Date;
}

export interface SupersedeWorkOrderResult extends WorkOrderResult {
  /** The instant Fulfillment ended the assignment, for the caller's audit. */
  readonly assignmentEndedAt: Date;
}

/**
 * OD-SVC-003-01 option N (founder, 2026-11-24; FIX-SVC-002 D-3, narrowed by FIX-FUL-008 D-11): a work
 * order is closed as `CANCELLED` only as a consequence of Fulfillment having already ended its
 * assignment through the staff takeover (the end reason `STAFF_TAKEOVER`; any other end, a
 * cancellation or an unrecorded one, is `ASSIGNMENT_NOT_TAKEN_OVER`), after which `assignTechnician`
 * made a new assignment of the same request at or after that end (`NOT_REASSIGNED` otherwise), and
 * only before `IN_PROGRESS`. It takes no actor: nobody chooses it.
 */
export function supersedeWorkOrder(
  workOrder: WorkOrder,
  input: { readonly assignment: AssignmentEndFact; readonly reassignment: ReassignmentFact },
): SupersedeWorkOrderResult {
  const operation = 'supersedeWorkOrder';
  assertWorkOrder(workOrder, operation);
  const result = cancelling(move(workOrder, operation), 'SUPERSEDED');
  const fact = inputField(input, 'assignment');
  assertThat(isRecord(fact), operation, 'assignment', 'an assignment fact');
  const a = fact as Record<string, unknown>;
  if (a.assignmentId !== workOrder.assignmentId) {
    throw new TypeError(`${operation}: assignment must be the work order's own`);
  }
  const endedAt = a.endedAt ?? null;
  if (endedAt === null) throw precondition('ASSIGNMENT_NOT_ENDED');
  assertInstant(endedAt, operation, 'assignment.endedAt');
  // FIX-FUL-008 D-11: the founder's words, "ended its assignment through the staff takeover"
  if (a.endReason !== ASSIGNMENT_ENDED_BY_TAKEOVER) throw precondition('ASSIGNMENT_NOT_TAKEN_OVER');
  const next = inputField(input, 'reassignment');
  assertThat(isRecord(next), operation, 'reassignment', 'a reassignment fact');
  const r = next as Record<string, unknown>;
  assertThat(isUuid(r.assignmentId), operation, 'reassignment.assignmentId', 'a lowercase uuid');
  assertInstant(r.assignedAt, operation, 'reassignment.assignedAt');
  if (
    r.assignmentId === workOrder.assignmentId ||
    r.serviceRequestId !== workOrder.serviceRequestId ||
    r.assignedAt.getTime() < endedAt.getTime()
  ) {
    throw precondition('NOT_REASSIGNED');
  }
  return Object.freeze({ ...result, assignmentEndedAt: endedAt });
}
