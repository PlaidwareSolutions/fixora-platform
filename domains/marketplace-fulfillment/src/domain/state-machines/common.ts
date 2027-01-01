import { AppError } from '@fixora/platform-errors';

import {
  FULFILLMENT_INVALID_STATE_TRANSITION,
  FULFILLMENT_PRECONDITION_NOT_MET,
} from '../errors/fulfillment-rule-errors.js';
import { isRecord } from '../value-objects/checks.js';
import { type MachineDefinition, targetOf } from './transitions.js';

/**
 * Helpers shared by the operations (FIX-FUL-003 plan section 4). Pure: no clock, no database.
 */

/** What an operation did, for FIX-FUL-002's audit and FIX-FUL-004's events: closed values and ids only. */
export interface TransitionRecord {
  readonly aggregate: string;
  readonly operation: string;
  readonly aggregateId: string;
  readonly versionRead: number;
  readonly from: string;
  readonly to: string;
}

/** The first check of every operation: a pair the table does not hold is refused, nothing is written. */
export function moveTarget<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State {
  const to = targetOf(machine, from, operation);
  if (to === undefined) {
    throw new AppError(FULFILLMENT_INVALID_STATE_TRANSITION, {
      details: { aggregate: machine.aggregate, from, operation },
    });
  }
  return to;
}

export const PRECONDITIONS = Object.freeze([
  'REQUEST_NOT_OFFERING',
  'REQUEST_CLOSED',
  'REQUEST_NOT_MANUAL_DISPATCH',
  'REQUEST_NOT_CANCELLED',
  // FIX-SVC-004 D-10: the completion ends the assignment of a request still ASSIGNED or SCHEDULED
  'REQUEST_NOT_ASSIGNED',
  'CANDIDATE_OF_ANOTHER_REQUEST',
  'CANDIDATE_OF_ANOTHER_OFFER',
  'CANDIDATE_OF_ANOTHER_TECHNICIAN',
  'OVERRIDDEN_ADMISSION_CANNOT_BE_OFFERED',
  'MANUAL_DISPATCH_TAKES_NO_OFFER',
  'OFFER_OF_ANOTHER_REQUEST',
  'ASSIGNMENT_ENDED',
  'END_BEFORE_ASSIGNMENT',
  'REQUEST_NOT_OPEN_FOR_APPOINTMENT',
  'ASSIGNMENT_OF_ANOTHER_REQUEST',
  'APPOINTMENT_OF_ANOTHER_ASSIGNMENT',
  'LIVE_APPOINTMENT_EXISTS',
  'WINDOW_NOT_ORDERED',
  'WINDOW_NOT_STARTED',
  'EXPIRY_NOT_AFTER_OFFER',
  // FIX-FUL-008 (OD-FUL-008-01): a takeover while the visit is under way is refused
  'VISIT_UNDER_WAY',
  // G-FUL-002-1 step 1, `EndVisitUnderWay`: no visit is on the way or arrived (the takeover is the way)
  'VISIT_NOT_UNDER_WAY',
  // G-FUL-007-1: "on the way" is said on the visit's own day, never before it
  'VISIT_DAY_NOT_REACHED',
  // the work has started, or a stop that staff confirmed ended it: sending somebody else is refused
  'WORK_STARTED',
  'WORK_COMPLETED',
  'STOP_CONFIRMED',
  // closing needs the stop that staff confirmed after a rejected change
  'STOP_NOT_CONFIRMED',
  // G-FUL-002-1, Q7a, `CloseServiceRequestBeforeWork`: too few tries to reach the homeowner, too little
  // waiting since the first, no version of the rule in force, or no recorded wish of the homeowner
  'CONTACT_ATTEMPTS_TOO_FEW',
  'CONTACT_ATTEMPTS_TOO_RECENT',
  'CONTACT_RULE_NOT_SET',
  'HOMEOWNER_DID_NOT_ASK',
  // G-ID-009-4: the question to the homeowner in the app
  'QUESTION_OPEN',
  'QUESTION_NOT_FOUND',
  'QUESTION_OVER',
  'QUESTION_WORDING_NOT_SET',
] as const);
export type Precondition = (typeof PRECONDITIONS)[number];

/** `nextStep` names who can go on, where the caller cannot; a client shows its own words for it. */
export function precondition(name: Precondition, nextStep?: 'CONTACT_FIXORA'): AppError {
  return new AppError(FULFILLMENT_PRECONDITION_NOT_MET, {
    details: { precondition: name, ...(nextStep === undefined ? {} : { next_step: nextStep }) },
  });
}

/** Callers pass loaded aggregates; anything else is a programming error (the `TypeError` pattern). */
export function assertAggregate(
  value: unknown,
  operation: string,
  field: string,
): asserts value is { readonly id: string; readonly version: number } {
  if (!isRecord(value) || typeof value.id !== 'string' || !Number.isSafeInteger(value.version)) {
    throw new TypeError(`${operation}: ${field} must be a loaded aggregate`);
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
