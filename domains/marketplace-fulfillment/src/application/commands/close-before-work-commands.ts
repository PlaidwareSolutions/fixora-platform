import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { type ServiceRequestDto, toServiceRequestDto } from '../../domain/aggregates/dto.js';
import type { ServiceRequest } from '../../domain/aggregates/model.js';
import {
  FULFILLMENT_POLICY_UNAVAILABLE,
  FULFILLMENT_PORT_UNAVAILABLE,
} from '../../domain/errors/fulfillment-application-errors.js';
import { precondition } from '../../domain/state-machines/common.js';
import { closeRequestBeforeWork } from '../../domain/state-machines/service-request-operations.js';
import {
  CONTACT_CHANNELS,
  CONTACT_OUTCOMES,
  type ContactChannel,
  type ContactOutcome,
  type HomeownerContact,
  contactCode,
  contactStanding,
  contactsOf,
  questionsOf,
} from '../../domain/value-objects/homeowner-contact.js';
import { STAFF_CLOSE_REASONS } from '../../domain/value-objects/staff-reasons.js';
import type { AssignmentWork } from '../../domain/value-objects/visit-work.js';
import { UNREACHED_HOMEOWNER_POLICY_NAME } from '../../policies/unreached-homeowner.js';
import { readFact } from './read-fact.js';
import {
  type CommandResult,
  type FulfillmentRuntime,
  type UserActor,
  actorNotPermitted,
  claimOf,
  claimOperation,
  evaluatePolicy,
  handOver,
  observed,
  readId,
  recordPolicyDecision,
  requestInvalid,
  userActor,
} from './runtime.js';
import { independenceOf } from './staff-independence.js';
import { loadRequest } from './takeover-commands.js';

/**
 * Staff close a job before its work starts (G-FUL-002-1, Q7a; founder direction 2026-12-28, statement 2,
 * "allow staff-assisted cancellation", and statement 4, "never leave a customer or work order stranded").
 *
 * `RecordHomeownerContact` keeps each try to reach the homeowner. `CloseServiceRequestBeforeWork` closes
 * the request (`CANCELLED`) for one of two reasons: `HOMEOWNER_NOT_REACHED`, after as many tries and as
 * much waiting as the active version of `fulfillment.unreached-homeowner` asks for, or
 * `HOMEOWNER_ASKED`, when the last recorded talk with the homeowner was their wish to close it, and no
 * question in the app waits for their answer: its page says that the request stays open (G-ID-009-4).
 *
 * Both work only while the request waits for a person (`MANUAL_DISPATCH`). A job with a technician comes
 * there first by the takeover or by the ending of the visit, so there is one way to end a visit and no
 * visit or assignment is open here. Every check that cannot be made refuses, with nothing written: no
 * version of the rule, a person with a tie to the job, work that has started or cannot be read. No fee,
 * payment or hold is touched. The homeowner is told by `REQUEST_CLOSED_BEFORE_WORK`.
 *
 * Each record moves the version of the request, so a talk recorded meanwhile refuses a close that did
 * not see it (`VERSION_CONFLICT`). The state of the work is read a second time as the last step.
 */
export interface HomeownerContactDto {
  readonly channel: ContactChannel;
  readonly outcome: ContactOutcome;
  readonly recorded_at: string;
}

export interface HomeownerContactResult {
  readonly request: ServiceRequestDto;
  /** The tries since the request last came to a person, oldest first. */
  readonly homeowner_contacts: readonly HomeownerContactDto[];
}

export interface RecordHomeownerContactInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  readonly channel: unknown;
  readonly outcome: unknown;
}

export interface CloseBeforeWorkInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  /** The request version the staff member read. */
  readonly expectedVersion: unknown;
  /** A code of `STAFF_CLOSE_REASONS`; never free text. */
  readonly reasonCode: string;
  /** What Service Execution says about the work of this request, handed over by the route (ADR-0011 S4). */
  readonly readWork: () => Promise<readonly AssignmentWork[]>;
}

const HOUR_MS = 60 * 60 * 1000;
const isWorkList = (value: unknown): value is readonly AssignmentWork[] => Array.isArray(value);

/** What staff read about the tries. */
export async function homeownerContacts(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
): Promise<readonly HomeownerContactDto[]> {
  return Object.freeze(
    contactsOf(await runtime.attempts.listAttempts(tx, requestId)).map((contact) =>
      Object.freeze({
        channel: contact.channel,
        outcome: contact.outcome,
        recorded_at: contact.at.toISOString(),
      }),
    ),
  );
}

async function answer(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
): Promise<HomeownerContactResult> {
  return Object.freeze({
    request: toServiceRequestDto(await loadRequest(runtime, tx, requestId)),
    homeowner_contacts: await homeownerContacts(runtime, tx, requestId),
  });
}

/** Refuses a person with a tie to the job, and one of whom that cannot be said. */
export async function requireIndependent(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  actor: UserActor,
  request: ServiceRequest,
): Promise<void> {
  const last = await runtime.assignments.loadLastEndedAssignment(tx, request.id);
  const independence = await independenceOf(
    { parties: runtime.jobParties, logger: runtime.logger },
    actor.userId,
    { request, technicianId: last?.technicianId ?? null },
  );
  if (independence === 'TIED') throw actorNotPermitted();
  if (independence === 'NOT_KNOWN') throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
}

export async function recordHomeownerContact(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: RecordHomeownerContactInput,
): Promise<CommandResult<HomeownerContactResult>> {
  const operation = 'RecordHomeownerContact';
  const actor = userActor(input.actor, operation);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  const channel = CONTACT_CHANNELS.find((known) => known === input.channel);
  const outcome = CONTACT_OUTCOMES.find((known) => known === input.outcome);
  if (channel === undefined) throw requestInvalid(['channel']);
  if (outcome === undefined) throw requestInvalid(['outcome']);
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
    if (request.state !== 'MANUAL_DISPATCH') throw precondition('REQUEST_NOT_MANUAL_DISPATCH');
    await requireIndependent(runtime, tx, actor, request);
    // the claim: the state stays, the version moves, so a close that did not see this try is refused
    const saved = await runtime.requests.saveServiceRequest(tx, claimOf(request));
    const code = contactCode(channel, outcome);
    await runtime.attempts.appendAttempt(tx, {
      serviceRequestId: requestId,
      mode: 'MANUAL',
      outcomeCode: code,
      actorUserId: actor.userId,
      attemptedAt: runtime.clock(),
    });
    await runtime.audit(tx, {
      actor: { type: 'user', id: actor.userId },
      action: 'service_request.record_homeowner_contact',
      resource: { type: 'service_request', id: requestId },
      reason: code,
      before: { state: request.state, version: request.version },
      after: { state: saved.state, version: saved.version, authority: 'dispatch.assign' },
    });
    return {
      outcome: 'changed',
      aggregateId: requestId,
      data: await answer(runtime, tx, requestId),
    };
  });
}

/** The tries and the waiting against the active version of the rule; the decision is recorded. */
async function requireTriedEnough(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  actor: UserActor,
  request: ServiceRequest,
  unanswered: readonly HomeownerContact[],
  now: Date,
): Promise<string> {
  const [first] = unanswered;
  const waited = first === undefined ? 0 : now.getTime() - first.at.getTime();
  const result = await evaluatePolicy(runtime, {
    policyName: UNREACHED_HOMEOWNER_POLICY_NAME,
    request,
    // a request whose area is not known meets only a rule that holds for every area; it waits for a
    // person for that very reason, so it must not be the one request nobody can close
    scope: request.geographyScope ?? {},
    context: {
      attempt_seconds: unanswered.map((one) =>
        Math.max(0, Math.floor((one.at.getTime() - (first ?? one).at.getTime()) / 1000)),
      ),
      hours_since_first: Math.max(0, Math.floor(waited / HOUR_MS)),
      placeholder_accepted: runtime.acceptPlaceholderValues,
    },
    actor,
  });
  if (result.kind === 'NO_ACTIVE_POLICY') throw precondition('CONTACT_RULE_NOT_SET');
  if (result.kind !== 'DECIDED') throw new AppError(FULFILLMENT_POLICY_UNAVAILABLE);
  const { decision } = result;
  if (decision.policyName !== UNREACHED_HOMEOWNER_POLICY_NAME) {
    throw new AppError(FULFILLMENT_POLICY_UNAVAILABLE);
  }
  if (decision.outcome !== 'allow') {
    if (decision.reasonCodes.includes('ATTEMPTS_TOO_FEW')) {
      throw precondition('CONTACT_ATTEMPTS_TOO_FEW');
    }
    if (decision.reasonCodes.includes('FIRST_ATTEMPT_TOO_RECENT')) {
      throw precondition('CONTACT_ATTEMPTS_TOO_RECENT');
    }
    // a placeholder in Production, or values no version may carry: no rule is set
    throw precondition('CONTACT_RULE_NOT_SET');
  }
  await recordPolicyDecision(runtime, tx, request.id, decision, now);
  return decision.policyVersion;
}

/** Refuses once work has started, for any assignment the request ever had. */
async function requireNoWork(
  runtime: FulfillmentRuntime,
  readWork: CloseBeforeWorkInput['readWork'],
): Promise<void> {
  const work = await readFact(runtime.logger, 'state of the work', readWork, isWorkList);
  if (work === undefined) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  if (work.some((one) => one.work === 'COMPLETED')) throw precondition('WORK_COMPLETED');
  if (work.some((one) => one.work === 'STARTED' || one.work === 'STOP_CONFIRMED')) {
    throw precondition('WORK_STARTED');
  }
  if (work.some((one) => one.work !== 'NOT_STARTED')) {
    throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  }
}

export async function closeServiceRequestBeforeWork(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: CloseBeforeWorkInput,
): Promise<CommandResult<HomeownerContactResult>> {
  const operation = 'CloseServiceRequestBeforeWork';
  const actor = userActor(input.actor, operation);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  const expected = input.expectedVersion;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
    throw requestInvalid(['expectedVersion']);
  }
  const reasonCode = STAFF_CLOSE_REASONS.find((known) => known === input.reasonCode);
  if (reasonCode === undefined) throw requestInvalid(['reasonCode']);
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
    // the table refuses every state but MANUAL_DISPATCH, before anything else is read
    const move = closeRequestBeforeWork(request);
    await requireIndependent(runtime, tx, actor, request);
    const attempts = await runtime.attempts.listAttempts(tx, requestId);
    const { wish, unanswered } = contactStanding(attempts);
    if (reasonCode === 'HOMEOWNER_ASKED') {
      if (wish !== 'ASKED_TO_CLOSE') throw precondition('HOMEOWNER_DID_NOT_ASK');
      // staff who hear the wish again record that talk, which ends the question
      if (questionsOf(attempts).some((one) => one.open)) throw precondition('QUESTION_OPEN');
    }
    await requireNoWork(runtime, input.readWork);
    const now = runtime.clock();
    const policyVersion =
      reasonCode === 'HOMEOWNER_NOT_REACHED'
        ? await requireTriedEnough(runtime, tx, actor, request, unanswered, now)
        : null;
    const saved = await runtime.requests.saveServiceRequest(tx, move.change);
    await runtime.decisions.appendDecision(tx, {
      serviceRequestId: requestId,
      decisionCode: 'REQUEST_CANCELLED',
      reasonCodes: [reasonCode, 'CLOSED_BY_STAFF'],
      evaluatedAt: now,
    });
    await runtime.audit(tx, {
      actor: { type: 'user', id: actor.userId },
      action: 'service_request.close_before_work',
      resource: { type: 'service_request', id: requestId },
      reason: reasonCode,
      before: { state: request.state, version: request.version },
      after: {
        state: saved.state,
        version: saved.version,
        authority: 'dispatch.assign',
        contact_attempts: unanswered.length,
        policy_version: policyVersion,
      },
    });
    await handOver(runtime, tx, operation, [move.transition], actor);
    const data = await answer(runtime, tx, requestId);
    // the last step: work that was committed meanwhile refuses the close, as for the ending of a visit
    await requireNoWork(runtime, input.readWork);
    return { outcome: 'changed', aggregateId: requestId, data };
  });
}
