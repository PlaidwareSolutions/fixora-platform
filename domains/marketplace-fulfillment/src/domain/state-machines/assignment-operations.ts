import { AppError } from '@fixora/platform-errors';

import type {
  Assignment,
  JobOffer,
  MatchCandidate,
  NewAssignment,
  ServiceRequest,
  ServiceRequestChange,
} from '../aggregates/model.js';
import {
  FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS,
  FULFILLMENT_ADMISSION_WITHDRAWN,
  FULFILLMENT_OFFER_NOT_ACCEPTED,
} from '../errors/fulfillment-rule-errors.js';
import { assertThat, isDate, isRecord, isUuid } from '../value-objects/checks.js';
import { RECORDABLE_END_REASONS, type RecordableEndReason } from '../value-objects/vocabulary.js';
import {
  type TransitionRecord,
  assertAggregate,
  moveTarget,
  precondition,
  record,
} from './common.js';
import {
  type PolicyOverride,
  findingContextOf,
  requireDispatchEligibility,
  requireEligible,
} from './eligibility.js';
import { requestMove } from './service-request-operations.js';
import { ASSIGNMENT_MACHINE, SERVICE_REQUEST_MACHINE } from './transitions.js';

/**
 * SERVICE-ONLY. The `Assignment` rules of FIX-FUL-003 (plan section 3). An assignment has no status
 * column: it is active until it ends (FIX-FUL-001 D-10). Creating one also moves the request
 * `OFFERING|MANUAL_DISPATCH -> ASSIGNED`; both changes come back together and the caller saves them
 * in one transaction. Pure: each function returns what to write, or throws having written nothing.
 *
 * Invariant 2 is held twice: here, from the active assignment the caller loaded, and by the database
 * (`assignments_one_active_per_request_key`), which decides a race.
 */

export interface AssignmentResult {
  readonly assignment: NewAssignment;
  readonly request: ServiceRequestChange;
  readonly transition: TransitionRecord;
}

function requireCurrentAdmission(candidate: MatchCandidate, request: ServiceRequest): void {
  if (!isRecord(candidate) || !isUuid(candidate.id)) {
    throw new TypeError('assignment: candidate must be a loaded admission');
  }
  if (candidate.serviceRequestId !== request.id) {
    throw precondition('CANDIDATE_OF_ANOTHER_REQUEST');
  }
  if (candidate.withdrawnAt !== null) throw new AppError(FULFILLMENT_ADMISSION_WITHDRAWN);
}

/**
 * Invariant 2, from what the caller loaded. Only a record whose `endedAt` is a Date is an ended one;
 * anything else that is present (an `undefined` or malformed `endedAt` included) counts as active.
 */
function requireNoActiveAssignment(active: Assignment | undefined | null): void {
  if (active !== undefined && active !== null && !(active.endedAt instanceof Date)) {
    throw new AppError(FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS);
  }
}

function result(
  request: ServiceRequest,
  candidate: MatchCandidate,
  jobOfferId: string | null,
  assignedAt: Date,
): AssignmentResult {
  const move = requestMove(request, 'assignRequest');
  return Object.freeze({
    assignment: Object.freeze({ matchCandidateId: candidate.id, jobOfferId, assignedAt }),
    request: move.change,
    transition: move.transition,
  });
}

/**
 * Assigns the technician whose offer was accepted (`OFFERING -> ASSIGNED`). The assignment rests on
 * an ACCEPTED offer (review note n-1), made under the same current admission, for this request and
 * this technician, and the technician is still eligible.
 */
export function assignTechnician(input: {
  readonly request: ServiceRequest;
  readonly candidate: MatchCandidate;
  readonly offer: JobOffer | null;
  readonly finding: unknown;
  readonly activeAssignment: Assignment | undefined | null;
  readonly assignedAt: Date;
}): AssignmentResult {
  const { request, candidate, offer } = input;
  assertAggregate(request, 'assignTechnician', 'request');
  assertThat(isDate(input.assignedAt), 'assignTechnician', 'assignedAt', 'a valid date');
  if (request.state !== 'OFFERING') {
    // The table refuses every state with no assignRequest row; MANUAL_DISPATCH has a row but its own rule.
    moveTarget(SERVICE_REQUEST_MACHINE, request.state, 'assignRequest');
    throw precondition('REQUEST_NOT_OFFERING');
  }
  requireNoActiveAssignment(input.activeAssignment);
  requireCurrentAdmission(candidate, request);
  if (offer === null || !isRecord(offer) || offer.state !== 'ACCEPTED') {
    throw new AppError(FULFILLMENT_OFFER_NOT_ACCEPTED);
  }
  if (offer.serviceRequestId !== request.id) throw precondition('OFFER_OF_ANOTHER_REQUEST');
  if (offer.matchCandidateId !== candidate.id) throw precondition('CANDIDATE_OF_ANOTHER_OFFER');
  if (offer.technicianId !== candidate.technicianId) {
    throw precondition('CANDIDATE_OF_ANOTHER_TECHNICIAN');
  }
  if (candidate.eligibilityResult !== 'ELIGIBLE') {
    throw precondition('OVERRIDDEN_ADMISSION_CANNOT_BE_OFFERED');
  }
  requireEligible(input.finding, findingContextOf(candidate, input.assignedAt));
  return result(request, candidate, offer.id, input.assignedAt);
}

/** The caller of a manual dispatch, as the application layer authenticated them. */
export interface OperationsActor {
  readonly kind: 'OPERATIONS';
  readonly userId: string;
}

/**
 * Manual dispatch (`MANUAL_DISPATCH -> ASSIGNED`, invariant 6): an Operations actor assigns a
 * technician with no offer, and the SAME eligibility check applies as to an automated one. An
 * ineligible technician is refused whatever the actor's standing; an `OVERRIDDEN` admission is
 * refused until a source authorises the override path (`override-path.ts`).
 */
export function dispatchTechnicianManually(input: {
  readonly actor: OperationsActor;
  readonly request: ServiceRequest;
  readonly candidate: MatchCandidate;
  readonly finding: unknown;
  readonly override?: PolicyOverride | null | undefined;
  readonly activeAssignment: Assignment | undefined | null;
  readonly assignedAt: Date;
}): AssignmentResult {
  const { request, candidate } = input;
  assertAggregate(request, 'dispatchTechnicianManually', 'request');
  assertThat(isRecord(input.actor), 'dispatchTechnicianManually', 'actor', 'an object');
  assertThat(
    (input.actor as { kind: unknown }).kind === 'OPERATIONS' && isUuid(input.actor.userId),
    'dispatchTechnicianManually',
    'actor',
    'an Operations actor with a lowercase uuid',
  );
  assertThat(isDate(input.assignedAt), 'dispatchTechnicianManually', 'assignedAt', 'a valid date');
  if (request.state !== 'MANUAL_DISPATCH') {
    moveTarget(SERVICE_REQUEST_MACHINE, request.state, 'assignRequest');
    throw precondition('REQUEST_NOT_MANUAL_DISPATCH');
  }
  requireNoActiveAssignment(input.activeAssignment);
  requireCurrentAdmission(candidate, request);
  requireDispatchEligibility({
    candidate,
    finding: input.finding,
    override: input.override ?? null,
    now: input.assignedAt,
  });
  return result(request, candidate, null, input.assignedAt);
}

export interface AssignmentEnd {
  readonly id: string;
  readonly endedAt: Date;
  readonly version: number;
  readonly reason: RecordableEndReason;
}

/**
 * The request states each recordable end reason requires, read AFTER the request's own move was
 * saved: a cancellation ends the assignment of a `CANCELLED` request; the staff takeover (FIX-FUL-008,
 * founder round 17 GAP-2) the assignment of a request it moved to `MANUAL_DISPATCH`; the technician's
 * completion of the work (FIX-SVC-004 D-10, OD-W5-11 option A) the assignment of a request still
 * `ASSIGNED` or `SCHEDULED` (the request machine has no later state, and none is invented).
 */
const REQUEST_STATES_OF_END: Readonly<
  Record<RecordableEndReason, readonly ServiceRequest['state'][]>
> = Object.freeze({
  REQUEST_CANCELLED: Object.freeze(['CANCELLED'] as const),
  STAFF_TAKEOVER: Object.freeze(['MANUAL_DISPATCH'] as const),
  WORK_COMPLETED: Object.freeze(['ASSIGNED', 'SCHEDULED'] as const),
});

const PRECONDITION_OF_END = Object.freeze({
  REQUEST_CANCELLED: 'REQUEST_NOT_CANCELLED',
  STAFF_TAKEOVER: 'REQUEST_NOT_MANUAL_DISPATCH',
  WORK_COMPLETED: 'REQUEST_NOT_ASSIGNED',
} as const satisfies Readonly<Record<RecordableEndReason, string>>);

/**
 * `ACTIVE -> ENDED`, with the reason (FIX-FUL-008 D-8, D-9; FIX-SVC-004 D-10). Three paths end an
 * assignment: the homeowner's cancellation (`REQUEST_CANCELLED`, the request is `CANCELLED`), the
 * staff takeover (`STAFF_TAKEOVER`, the request is back in `MANUAL_DISPATCH`) and the completion of
 * the work (`WORK_COMPLETED`, the request is still `ASSIGNED` or `SCHEDULED`). Any other reason or
 * request state is refused: an end needs a source.
 */
export function endAssignment(
  assignment: Assignment,
  input: {
    readonly request: ServiceRequest;
    readonly endedAt: Date;
    readonly reason: RecordableEndReason;
  },
): { readonly end: AssignmentEnd; readonly transition: TransitionRecord } {
  assertAggregate(assignment, 'endAssignment', 'assignment');
  assertThat(isDate(input.endedAt), 'endAssignment', 'endedAt', 'a valid date');
  assertThat(
    (RECORDABLE_END_REASONS as readonly unknown[]).includes(input.reason),
    'endAssignment',
    'reason',
    'a recordable end reason',
  );
  const phase = assignment.endedAt === null ? 'ACTIVE' : 'ENDED';
  const to = moveTarget(ASSIGNMENT_MACHINE, phase, 'endAssignment');
  if (input.request.id !== assignment.serviceRequestId) {
    throw precondition('ASSIGNMENT_OF_ANOTHER_REQUEST');
  }
  if (!REQUEST_STATES_OF_END[input.reason].includes(input.request.state)) {
    throw precondition(PRECONDITION_OF_END[input.reason]);
  }
  if (input.endedAt.getTime() < assignment.assignedAt.getTime()) {
    throw precondition('END_BEFORE_ASSIGNMENT');
  }
  return Object.freeze({
    end: Object.freeze({
      id: assignment.id,
      endedAt: input.endedAt,
      version: assignment.version,
      reason: input.reason,
    }),
    transition: record(ASSIGNMENT_MACHINE, 'endAssignment', assignment, phase, to),
  });
}
