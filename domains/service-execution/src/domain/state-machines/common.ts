import { AppError } from '@fixora/platform-errors';

import type { WorkOrder } from '../aggregates/model.js';
import {
  SERVICE_ACTOR_NOT_PERMITTED,
  SERVICE_INVALID_STATE_TRANSITION,
  SERVICE_PRECONDITION_NOT_MET,
  SERVICE_WRITE_NOT_ALLOWED_IN_STATE,
} from '../errors/service-rule-errors.js';
import { assertThat, isDate, isRecord, isUuid } from '../value-objects/checks.js';
import { type CancellationCause, isWorkOrderState } from '../value-objects/vocabulary.js';
import {
  CHILD_WRITE_STATES,
  type ChildRecord,
  type MachineDefinition,
  targetOf,
} from './transitions.js';

/**
 * Helpers shared by the operations (FIX-SVC-003 plan section 4). Pure: no clock, no database.
 */

/** What an operation did, for FIX-SVC-002's audit and FIX-SVC-004's events: closed values and ids only. */
export interface TransitionRecord {
  readonly aggregate: string;
  readonly operation: string;
  readonly aggregateId: string;
  readonly versionRead: number;
  readonly from: string;
  readonly to: string;
  /** Set by the visit moves only: the live appointment whose fact the move followed (review m6). */
  readonly appointmentId?: string;
  /**
   * Set by the records of a child row (a finding, a task, a part, a sign-off, an outcome, a rejection
   * path choice): the work order the row belongs to, so the outbox sink of FIX-SVC-004 (D-2) can read
   * the saved row inside the transaction. Closed ids only, as every other field.
   */
  readonly workOrderId?: string;
  /**
   * Set by every record that enters `CANCELLED` (G-COM-004-1 step 1, D-1): why, as the rule that
   * decided it states it. The operation does not tell it: the staff close takes the table row of the
   * state it leaves, which may be the supersession's or the rejection's.
   */
  readonly cancellationCause?: CancellationCause;
  /** Set by the notice of stopped work only (G-FUL-002-1 step 3): when its assignment ended. */
  readonly assignmentEndedAt?: Date;
}

/**
 * The actor of an operation, authenticated by the caller (decision D-9). Only identity equality is
 * checked here; who a person may be (OD-W5-05) is FIX-SVC-002's and FIX-SVC-005's authorization.
 */
export type ServiceActor =
  | { readonly kind: 'TECHNICIAN'; readonly technicianId: string }
  | { readonly kind: 'PERSON'; readonly userId: string };

/** The first check of every operation: a pair the table does not hold is refused, nothing is written. */
export function moveTarget<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State {
  const to = targetOf(machine, from, operation);
  if (to === undefined) {
    throw new AppError(SERVICE_INVALID_STATE_TRANSITION, {
      details: { aggregate: machine.aggregate, from, operation },
    });
  }
  return to;
}

export const PRECONDITIONS = Object.freeze([
  'NO_SCOPE_VERSION',
  'NO_AUTHORISED_SCOPE',
  'SCOPE_CHANGE_NOT_PENDING',
  'SCOPE_CHANGE_STILL_PENDING',
  'DECISION_BEFORE_REQUEST',
  'SCOPE_VERSION_ALREADY_PROPOSED',
  'VISIT_NOT_REACHED',
  'NO_TECHNICIAN_COMPLETION',
  'NO_CUSTOMER_SIGNOFF',
  'SUPERSEDED_ROW_UNKNOWN',
  'ROW_ALREADY_SUPERSEDED',
  'RECORDER_IS_SIGNER',
  'TIME_BEFORE_UPLOAD_REQUEST',
  'ASSIGNMENT_NOT_ENDED',
  // FIX-FUL-008 D-11: rule N supersedes only an assignment Fulfillment ended through the takeover
  'ASSIGNMENT_NOT_TAKEN_OVER',
  'NOT_REASSIGNED',
  'REQUEST_CLOSED',
  'NO_REJECTION_PATH_CHOICE',
  // FIX-SVC-006 D-4: once a version of the work order is priced, every later one must be
  'PRICE_REQUIRED',
  // OD-SVC-003-02 D-2: a recorded CANCEL path is closed by its confirmation, not by the staff close
  'REJECTION_PATH_AWAITING_CONFIRMATION',
] as const);
export type Precondition = (typeof PRECONDITIONS)[number];

export function precondition(name: Precondition): AppError {
  return new AppError(SERVICE_PRECONDITION_NOT_MET, { details: { precondition: name } });
}

/** A field of an operation's input object, or `undefined` when the input is not an object. */
export const inputField = (input: unknown, name: string): unknown =>
  isRecord(input) ? input[name] : undefined;

/** Callers pass loaded aggregates; anything else is a programming error (the `TypeError` pattern). */
export function assertAggregate(
  value: unknown,
  operation: string,
  field: string,
): asserts value is { readonly id: string; readonly version: number } {
  if (!isRecord(value) || !isUuid(value.id) || !Number.isSafeInteger(value.version)) {
    throw new TypeError(`${operation}: ${field} must be a loaded aggregate`);
  }
}

export function assertWorkOrder(value: unknown, operation: string): asserts value is WorkOrder {
  assertAggregate(value, operation, 'workOrder');
  const w = value as unknown as Record<string, unknown>;
  assertThat(isWorkOrderState(w.state), operation, 'workOrder.state', 'a known state');
  assertThat(isUuid(w.technicianId), operation, 'workOrder.technicianId', 'a lowercase uuid');
  assertThat(isUuid(w.serviceRequestId), operation, 'workOrder.serviceRequestId', 'a uuid');
  assertThat(isUuid(w.assignmentId), operation, 'workOrder.assignmentId', 'a uuid');
}

/** Rows handed in must belong to the work order: a foreign row is the caller's error. */
export function assertOwnRows(
  rows: unknown,
  workOrderId: string,
  operation: string,
  field: string,
): asserts rows is readonly { readonly id: string; readonly workOrderId: string }[] {
  if (!Array.isArray(rows)) throw new TypeError(`${operation}: ${field} must be an array`);
  // `Array.from` turns a hole into undefined, which then fails (the FIX-SUP-003 M1 lesson)
  for (const r of Array.from(rows as unknown[])) {
    if (!isRecord(r) || !isUuid(r.id) || r.workOrderId !== workOrderId) {
      throw new TypeError(`${operation}: ${field} must be rows of this work order`);
    }
  }
}

export function assertInstant(
  value: unknown,
  operation: string,
  field: string,
): asserts value is Date {
  assertThat(isDate(value), operation, field, 'a valid Date');
}

/** The work order's own technician, or `SERVICE_ACTOR_NOT_PERMITTED` (decision D-9). */
export function requireOwnTechnician(
  workOrder: WorkOrder,
  actor: unknown,
  operation: string,
): string {
  assertThat(isRecord(actor), operation, 'actor', 'an actor');
  const a = actor as Record<string, unknown>;
  if (a.kind === 'TECHNICIAN') {
    assertThat(isUuid(a.technicianId), operation, 'actor.technicianId', 'a lowercase uuid');
    if (a.technicianId === workOrder.technicianId) return workOrder.technicianId;
  } else if (a.kind === 'PERSON') {
    assertThat(isUuid(a.userId), operation, 'actor.userId', 'a lowercase uuid');
  } else {
    throw new TypeError(`${operation}: actor.kind must be TECHNICIAN or PERSON`);
  }
  throw new AppError(SERVICE_ACTOR_NOT_PERMITTED);
}

/** A person (never a technician acting as one), or `SERVICE_ACTOR_NOT_PERMITTED` (decision D-9). */
export function requirePerson(actor: unknown, operation: string, field = 'actor'): string {
  assertThat(isRecord(actor), operation, field, 'an actor');
  const a = actor as Record<string, unknown>;
  if (a.kind === 'PERSON') {
    const userId = a.userId;
    assertThat(isUuid(userId), operation, `${field}.userId`, 'a lowercase uuid');
    return userId as string;
  }
  if (a.kind === 'TECHNICIAN') {
    assertThat(isUuid(a.technicianId), operation, `${field}.technicianId`, 'a lowercase uuid');
    throw new AppError(SERVICE_ACTOR_NOT_PERMITTED);
  }
  throw new TypeError(`${operation}: ${field}.kind must be TECHNICIAN or PERSON`);
}

/** Decision D-12: a child record is written only in the states its row of `CHILD_WRITE_STATES` lists. */
export function requireChildWriteState(workOrder: WorkOrder, record: ChildRecord): void {
  const allowed: readonly string[] = CHILD_WRITE_STATES[record];
  if (!allowed.includes(workOrder.state)) {
    throw new AppError(SERVICE_WRITE_NOT_ALLOWED_IN_STATE, {
      details: { record, state: workOrder.state },
    });
  }
}

export function record(
  machine: MachineDefinition<string, string>,
  operation: string,
  subject: { readonly id: string; readonly version: number },
  from: string,
  to: string,
): TransitionRecord {
  return Object.freeze({
    aggregate: machine.aggregate,
    operation,
    aggregateId: subject.id,
    versionRead: subject.version,
    from,
    to,
  });
}
