import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  type AssignmentDto,
  type ServiceRequestDto,
  toAssignmentDto,
  toServiceRequestDto,
} from '../../domain/aggregates/dto.js';
import type { Assignment, ServiceRequest } from '../../domain/aggregates/model.js';
import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import { cancelAppointment } from '../../domain/state-machines/appointment-operations.js';
import { endAssignment } from '../../domain/state-machines/assignment-operations.js';
import { type TransitionRecord, precondition } from '../../domain/state-machines/common.js';
import { isOpenOffer, withdrawOffer } from '../../domain/state-machines/job-offer-operations.js';
import { takeOverAssignment } from '../../domain/state-machines/service-request-operations.js';
import { isCode } from '../../domain/value-objects/checks.js';
import { STAFF_TAKEOVER_REASONS } from '../../domain/value-objects/staff-reasons.js';
import {
  type CommandResult,
  type FulfillmentRuntime,
  claimOperation,
  handOver,
  observed,
  readId,
  requestInvalid,
  userActor,
} from './runtime.js';

/**
 * `TakeOverServiceRequest` (FIX-FUL-008; founder round 17, GAP-2: "a new staff transition from
 * `ASSIGNED`/`SCHEDULED` to `MANUAL_DISPATCH` (actor and reason recorded; the assignment and open
 * offers withdrawn), after which the already-proven person-resolves path (`assignTechnician`)
 * completes the takeover"). One transaction, the request row first (the claim, under the version the
 * caller read): the request moves to `MANUAL_DISPATCH`; every open offer is withdrawn; the live
 * assignment ends with the reason `STAFF_TAKEOVER`; every cancellable visit is cancelled; one decision,
 * one attempt and one audit row are written; the events go through the outbox
 * (`MANUAL_DISPATCH_REQUIRED` naming the ended assignment and its reason, `APPOINTMENT_CANCELLED` per
 * visit). A visit already under way (`EN_ROUTE`, `ARRIVED`) has no cancel move: the takeover is
 * refused and writes nothing (OD-FUL-008-01, fails closed).
 */

/** The closed first code of the takeover's decision: why the request is back with a person. */
export const STAFF_TAKEOVER = 'STAFF_TAKEOVER';
/** The visit states a takeover cannot end (no cancel move; OD-FUL-008-01). */
const UNDER_WAY: readonly string[] = ['EN_ROUTE', 'ARRIVED'];
const CANCELLABLE: readonly string[] = ['UNSCHEDULED', 'SCHEDULED', 'CONFIRMED'];

export interface TakeOverServiceRequestInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  /** The request version the staff member read (the dispatch exception list carries it). */
  readonly expectedVersion: unknown;
  /** A closed, upper-case reason code (recorded; never free text). */
  readonly reasonCode: string;
}

export interface TakeOverServiceRequestResult {
  readonly request: ServiceRequestDto;
  readonly ended_assignment: AssignmentDto;
  readonly cancelled_appointment_ids: readonly string[];
}

async function loadRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  id: string,
): Promise<ServiceRequest> {
  const found = await runtime.requests.loadServiceRequest(tx, id);
  if (found === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  return found;
}

/** The answer, read back: the request, the assignment the takeover ended and its cancelled visits. */
async function view(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
  ended: Assignment,
): Promise<TakeOverServiceRequestResult> {
  const request = await loadRequest(runtime, tx, requestId);
  const cancelled = (await runtime.appointments.listAppointmentsForRequest(tx, requestId))
    .filter((a) => a.assignmentId === ended.id && a.state === 'CANCELLED')
    .map((a) => a.id);
  return Object.freeze({
    request: toServiceRequestDto(request),
    ended_assignment: toAssignmentDto(ended),
    cancelled_appointment_ids: Object.freeze(cancelled),
  });
}

export async function takeOverServiceRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: TakeOverServiceRequestInput,
): Promise<CommandResult<TakeOverServiceRequestResult>> {
  const operation = 'TakeOverServiceRequest';
  const actor = userActor(input.actor, operation);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  const expected = input.expectedVersion;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
    throw requestInvalid(['expectedVersion']);
  }
  // founder round 34 item 4 (G-OPSW-006-1 A): a code of the approved takeover list only
  if (!isCode(input.reasonCode) || !STAFF_TAKEOVER_REASONS.includes(input.reasonCode)) {
    throw requestInvalid(['reasonCode']);
  }
  return observed(runtime, operation, requestId, async () => {
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'ServiceRequest', id: requestId },
        input.operationId,
        operation,
      ))
    ) {
      const ended = await runtime.assignments.loadLastEndedAssignment(tx, requestId);
      if (ended === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
      return {
        outcome: 'unchanged',
        aggregateId: requestId,
        data: await view(runtime, tx, requestId, ended),
      };
    }
    const request = await loadRequest(runtime, tx, requestId);
    if (request.version !== expected) {
      throw new AppError(VERSION_CONFLICT, { details: { current_version: request.version } });
    }
    // the table refuses every state but ASSIGNED and SCHEDULED, before anything else is read
    const move = takeOverAssignment(request);
    const active = await runtime.assignments.loadActiveAssignment(tx, requestId);
    if (active === undefined) throw precondition('ASSIGNMENT_ENDED');
    const visits = (await runtime.appointments.listAppointmentsForRequest(tx, requestId)).filter(
      (a) => a.assignmentId === active.id,
    );
    // OD-FUL-008-01: a visit under way has no cancel move, and ending the assignment under it is
    // undecided; refused before any write
    if (visits.some((a) => UNDER_WAY.includes(a.state))) throw precondition('VISIT_UNDER_WAY');

    const now = runtime.clock();
    // the claim: the request first, under the version read (plan section 5.2 of FIX-FUL-002)
    const saved = await runtime.requests.saveServiceRequest(tx, move.change);
    const records: TransitionRecord[] = [move.transition];
    for (const offer of await runtime.offers.listOffersForRequest(tx, requestId)) {
      if (!isOpenOffer(offer)) continue;
      const withdrawal = withdrawOffer(offer, { reasonCode: 'REQUEST_TAKEN_OVER' });
      await runtime.offers.saveJobOffer(tx, withdrawal.change);
      records.push(withdrawal.transition);
    }
    const ending = endAssignment(active, {
      request: saved,
      endedAt: now,
      reason: 'STAFF_TAKEOVER',
    });
    const ended = await runtime.assignments.endAssignment(tx, ending.end);
    records.push(ending.transition);
    const cancelledIds: string[] = [];
    for (const visit of visits) {
      if (!CANCELLABLE.includes(visit.state)) continue;
      const cancelled = cancelAppointment(visit, { request: saved, now });
      await runtime.appointments.saveAppointment(tx, cancelled.change);
      records.push(cancelled.transition);
      cancelledIds.push(visit.id);
    }
    await runtime.attempts.appendAttempt(tx, {
      serviceRequestId: requestId,
      mode: 'MANUAL',
      outcomeCode: `ESCALATED_${STAFF_TAKEOVER}`,
      actorUserId: actor.userId,
      attemptedAt: now,
    });
    // why the request is back with a person: the closed STAFF_TAKEOVER first (the dispatch list and
    // the event read it), then the staff member's bounded reason
    await runtime.decisions.appendDecision(tx, {
      serviceRequestId: requestId,
      technicianId: active.technicianId,
      decisionCode: 'MANUAL_DISPATCH',
      reasonCodes: [STAFF_TAKEOVER, input.reasonCode],
      evaluatedAt: now,
    });
    await runtime.audit(tx, {
      actor: { type: 'user', id: actor.userId },
      action: 'service_request.take_over',
      resource: { type: 'service_request', id: requestId },
      reason: input.reasonCode,
      before: {
        state: request.state,
        version: request.version,
        assignment_id: active.id,
        technician_id: active.technicianId,
      },
      after: {
        state: saved.state,
        version: saved.version,
        ended_assignment_id: ended.id,
        end_reason: 'STAFF_TAKEOVER',
        cancelled_appointment_ids: cancelledIds,
        authority: 'dispatch.assign',
      },
    });
    await handOver(runtime, tx, operation, records, actor);
    return {
      outcome: 'changed',
      aggregateId: requestId,
      data: await view(runtime, tx, requestId, ended),
    };
  });
}
