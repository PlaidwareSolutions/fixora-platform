import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { Appointment, Assignment, ServiceRequest } from '../../domain/aggregates/model.js';
import { FULFILLMENT_PORT_UNAVAILABLE } from '../../domain/errors/fulfillment-application-errors.js';
import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import { isVisitUnderWay } from '../../domain/state-machines/appointment-operations.js';
import { endAssignment } from '../../domain/state-machines/assignment-operations.js';
import { type TransitionRecord, precondition } from '../../domain/state-machines/common.js';
import { isOpenOffer, withdrawOffer } from '../../domain/state-machines/job-offer-operations.js';
import {
  cancelRequest,
  takeOverAssignment,
} from '../../domain/state-machines/service-request-operations.js';
import { isCode } from '../../domain/value-objects/checks.js';
import { SAFETY_REASON, STAFF_TAKEOVER_REASONS } from '../../domain/value-objects/staff-reasons.js';
import {
  type AssignmentWork,
  type VisitWork,
  workOfAssignment,
} from '../../domain/value-objects/visit-work.js';
import {
  type CommandResult,
  type FulfillmentRuntime,
  type UserActor,
  actorNotPermitted,
  claimOperation,
  handOver,
  observed,
  readId,
  requestInvalid,
  userActor,
} from './runtime.js';
import { readFact } from './read-fact.js';
import { independenceOf } from './staff-independence.js';
import {
  type TakeOverServiceRequestResult,
  endVisits,
  endedView,
  handBackToDispatch,
  loadRequest,
} from './takeover-commands.js';

/**
 * `EndVisitUnderWay` (G-FUL-002-1 step 1; founder direction 2026-12-28, statement 4: "never leave a
 * customer or work order stranded"). A person at Fixora ends a visit that nobody else can end.
 *
 * - `REPLACE`: the visit is on the way or arrived. The same writes as the
 *   takeover: the visit is cancelled, the assignment ends `STAFF_TAKEOVER`, the request goes back to
 *   `MANUAL_DISPATCH`. Its set-out and arrival times stay.
 * - `CLOSE`: the job ends, for work that has started, or whose "stop" staff already confirmed after a
 *   rejected change. The assignment ends `REQUEST_CANCELLED` and the request is `CANCELLED`.
 *
 * Work that has started is ended only when the person says that they know it (`workStartedSeen`; step
 * 3). Work that is seen to be completed is refused. No payment, hold, fee or work order is touched here:
 * the hold stays for a person to decide (founder direction 2026-12-28, statement 3), and Service
 * Execution tells Operations what became of the work (`WORK_STOPPED_UNFINISHED`, or
 * `WORK_COMPLETED_IN_ENDED_VISIT`).
 *
 * Two facts come from outside: whether the person is independent of the job, and whether the work has
 * started. Known and against: always refused. Not readable: refused and retryable, with nothing
 * written. The one exception is `REPLACE` for the safety reason: that visit ends, and the use of the
 * exemption is kept for a second person (`ListVisitsForStaff`). `CLOSE` has no exception: nobody waits
 * at a home for it, and it ends the whole request.
 *
 * The race with the technician's own commands: Service Execution refuses a start and a completion once
 * the assignment has ended, and the state of the work is read a second time as the last step, so what was
 * committed in between refuses the ending (`WORK_STARTED`, `WORK_COMPLETED`; nothing written). What is left
 * is a start or a completion that commits in the instant after that read. Then both stand, and Service
 * Execution, which looks after the ending was committed, announces it: a case tells staff that work goes on
 * in an ended visit, or that the work is finished and nobody else is to be sent.
 */
export const END_VISIT_NEXT_STEPS = Object.freeze(['REPLACE', 'CLOSE'] as const);
export type EndVisitNextStep = (typeof END_VISIT_NEXT_STEPS)[number];

export const INDEPENDENCE_NOT_CHECKED = 'INDEPENDENCE_NOT_CHECKED';
export const WORK_STATE_NOT_CHECKED = 'WORK_STATE_NOT_CHECKED';
/** The outcome codes of the attempt rows a second person looks at. */
export const NOT_CHECKED_CODES: readonly string[] = Object.freeze([
  INDEPENDENCE_NOT_CHECKED,
  WORK_STATE_NOT_CHECKED,
]);

export interface EndVisitUnderWayInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  /** The request version the staff member read. */
  readonly expectedVersion: unknown;
  readonly nextStep: unknown;
  /** A code of the takeover list (founder round 34 item 4); never free text. */
  readonly reasonCode: string;
  /** `true`: the person knows that the work has started. Needed only then. */
  readonly workStartedSeen?: unknown;
  /** What Service Execution says about the work of this request, handed over by the route (ADR-0011 S4). */
  readonly readWork: () => Promise<readonly AssignmentWork[]>;
}

export interface EndVisitUnderWayResult extends TakeOverServiceRequestResult {
  /** The checks that were passed over for safety; empty in every other case. */
  readonly not_checked: readonly string[];
}

const isWorkList = (value: unknown): value is readonly AssignmentWork[] => Array.isArray(value);

/** Refuses a step that does not fit the state of the work. `NOT_KNOWN` is the caller's. */
function requireStepFits(step: EndVisitNextStep, work: VisitWork, startedSeen: boolean): void {
  if (work === 'COMPLETED') throw precondition('WORK_COMPLETED');
  if (work === 'STARTED') {
    if (!startedSeen) throw precondition('WORK_STARTED');
    return;
  }
  if (step === 'CLOSE' && work !== 'STOP_CONFIRMED') throw precondition('STOP_NOT_CONFIRMED');
  if (step === 'REPLACE' && work === 'STOP_CONFIRMED') throw precondition('STOP_CONFIRMED');
}

export async function endVisitUnderWay(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: EndVisitUnderWayInput,
): Promise<CommandResult<EndVisitUnderWayResult>> {
  const operation = 'EndVisitUnderWay';
  const actor = userActor(input.actor, operation);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  const expected = input.expectedVersion;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
    throw requestInvalid(['expectedVersion']);
  }
  const step = END_VISIT_NEXT_STEPS.find((known) => known === input.nextStep);
  if (step === undefined) throw requestInvalid(['nextStep']);
  if (!isCode(input.reasonCode) || !STAFF_TAKEOVER_REASONS.includes(input.reasonCode)) {
    throw requestInvalid(['reasonCode']);
  }
  const seen = input.workStartedSeen;
  if (seen !== undefined && typeof seen !== 'boolean') throw requestInvalid(['workStartedSeen']);
  // the only case in which a check that cannot be made does not stop the ending
  const mayPassOver = step === 'REPLACE' && input.reasonCode === SAFETY_REASON;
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
      return {
        outcome: 'unchanged',
        aggregateId: requestId,
        data: await answer(runtime, tx, requestId),
      };
    }
    const request = await loadRequest(runtime, tx, requestId);
    if (request.version !== expected) {
      throw new AppError(VERSION_CONFLICT, { details: { current_version: request.version } });
    }
    // the table refuses every state but ASSIGNED and SCHEDULED, before anything else is read
    takeOverAssignment(request);
    const active = await runtime.assignments.loadActiveAssignment(tx, requestId);
    if (active === undefined) throw precondition('ASSIGNMENT_ENDED');
    const visits = (await runtime.appointments.listAppointmentsForRequest(tx, requestId)).filter(
      (a) => a.assignmentId === active.id,
    );

    const notChecked: string[] = [];
    const independence = await independenceOf(
      { parties: runtime.jobParties, logger: runtime.logger },
      actor.userId,
      { request, technicianId: active.technicianId },
    );
    if (independence === 'TIED') throw actorNotPermitted();
    if (independence === 'NOT_KNOWN') {
      if (!mayPassOver) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
      notChecked.push(INDEPENDENCE_NOT_CHECKED);
    }
    const readWork = async (): Promise<VisitWork> =>
      workOfAssignment(
        (await readFact(runtime.logger, 'state of the work', input.readWork, isWorkList)) ?? null,
        active.id,
      );
    const work = await readWork();
    if (work === 'NOT_KNOWN') {
      if (!mayPassOver) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
      notChecked.push(WORK_STATE_NOT_CHECKED);
    } else {
      requireStepFits(step, work, seen === true);
    }
    if (step === 'REPLACE' && !visits.some(isVisitUnderWay))
      throw precondition('VISIT_NOT_UNDER_WAY');

    const facts = { operation, actor, request, active, visits, notChecked, work };
    await (step === 'REPLACE'
      ? handBackToDispatch(runtime, tx, {
          ...facts,
          reasonCode: input.reasonCode,
          action: AUDIT_ACTION,
          auditAfter: { next_step: step, work, not_checked: notChecked },
        })
      : closeJob(runtime, tx, { ...facts, reasonCode: input.reasonCode }));
    for (const code of notChecked) {
      await runtime.attempts.appendAttempt(tx, {
        serviceRequestId: requestId,
        mode: 'MANUAL',
        outcomeCode: code,
        actorUserId: actor.userId,
        attemptedAt: runtime.clock(),
      });
    }
    const data = await answer(runtime, tx, requestId);
    if (work !== 'NOT_KNOWN') {
      // what was committed meanwhile refuses the ending (the person has not seen it, and the records
      // would be wrong); an unreadable second read refuses nothing
      const now = await readWork();
      if (now !== work && now !== 'NOT_KNOWN') requireStepFits(step, now, false);
    }
    return { outcome: 'changed', aggregateId: requestId, data };
  });
}

const AUDIT_ACTION = 'service_request.end_visit';

/** The answer, read back from the rows, so that a repeated call says the same. */
async function answer(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
): Promise<EndVisitUnderWayResult> {
  const ended = await runtime.assignments.loadLastEndedAssignment(tx, requestId);
  if (ended === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  const { endedAt } = ended;
  const attempts = await runtime.attempts.listAttempts(tx, requestId);
  return Object.freeze({
    ...(await endedView(runtime, tx, requestId, ended)),
    not_checked: Object.freeze(
      attempts
        .filter(
          (a) =>
            NOT_CHECKED_CODES.includes(a.outcomeCode) &&
            endedAt !== null &&
            a.attemptedAt.getTime() >= endedAt.getTime(),
        )
        .map((a) => a.outcomeCode),
    ),
  });
}

/** `CLOSE`: the writes of the homeowner's cancellation, made by staff. */
async function closeJob(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: {
    readonly operation: string;
    readonly actor: UserActor;
    readonly request: ServiceRequest;
    readonly active: Assignment;
    readonly visits: readonly Appointment[];
    readonly reasonCode: string;
    readonly notChecked: readonly string[];
    readonly work: VisitWork;
  },
): Promise<void> {
  const { operation, actor, request, active, reasonCode } = input;
  const now = runtime.clock();
  const move = cancelRequest(request);
  // the claim: the request first, under the version read (plan section 5.2 of FIX-FUL-002)
  const saved = await runtime.requests.saveServiceRequest(tx, move.change);
  const records: TransitionRecord[] = [move.transition];
  for (const offer of await runtime.offers.listOffersForRequest(tx, request.id)) {
    if (!isOpenOffer(offer)) continue;
    const withdrawal = withdrawOffer(offer, { reasonCode: 'REQUEST_CANCELLED' });
    await runtime.offers.saveJobOffer(tx, withdrawal.change);
    records.push(withdrawal.transition);
  }
  const ending = endAssignment(active, {
    request: saved,
    endedAt: now,
    reason: 'REQUEST_CANCELLED',
  });
  const ended = await runtime.assignments.endAssignment(tx, ending.end);
  records.push(ending.transition);
  const cancelledIds = await endVisits(runtime, tx, input.visits, saved, now, records);
  await runtime.decisions.appendDecision(tx, {
    serviceRequestId: request.id,
    technicianId: active.technicianId,
    decisionCode: 'REQUEST_CANCELLED',
    reasonCodes: [reasonCode, 'CLOSED_BY_STAFF', ...input.notChecked],
    evaluatedAt: now,
  });
  await runtime.audit(tx, {
    actor: { type: 'user', id: actor.userId },
    action: AUDIT_ACTION,
    resource: { type: 'service_request', id: request.id },
    reason: reasonCode,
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
      end_reason: 'REQUEST_CANCELLED',
      cancelled_appointment_ids: cancelledIds,
      authority: 'dispatch.assign',
      next_step: 'CLOSE',
      work: input.work,
      not_checked: [...input.notChecked],
    },
  });
  await handOver(runtime, tx, operation, records, actor);
}
