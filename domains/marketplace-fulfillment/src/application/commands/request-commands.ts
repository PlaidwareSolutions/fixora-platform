import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { Appointment, ServiceRequest } from '../../domain/aggregates/model.js';
import { type ServiceRequestDto, toServiceRequestDto } from '../../domain/aggregates/dto.js';
import {
  MAX_WINDOWS_PER_REQUEST,
  type TimeWindow,
  isOrdered,
} from '../../domain/state-machines/windows.js';
import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import {
  cancelAppointment,
  isVisitUnderWay,
} from '../../domain/state-machines/appointment-operations.js';
import { endAssignment } from '../../domain/state-machines/assignment-operations.js';
import { type TransitionRecord, precondition } from '../../domain/state-machines/common.js';
import {
  isLiveOffer,
  isOpenOffer,
  withdrawOffer,
} from '../../domain/state-machines/job-offer-operations.js';
import {
  cancelRequest,
  startMatching as startMatchingRule,
} from '../../domain/state-machines/service-request-operations.js';
import { isCode, isDate, isRecord, isUuid, isZip } from '../../domain/value-objects/checks.js';
import { STAFF_DISPATCH_ESCALATION_REASONS } from '../../domain/value-objects/staff-reasons.js';
import type { AssignmentWork } from '../../domain/value-objects/visit-work.js';
import {
  FULFILLMENT_BOOKING_POLICY_UNAVAILABLE,
  FULFILLMENT_OPEN_REQUEST_EXISTS,
  FULFILLMENT_POLICY_UNAVAILABLE,
  FULFILLMENT_PORT_UNAVAILABLE,
  FULFILLMENT_TRADE_NOT_BOOKABLE,
  FULFILLMENT_URGENCY_NOT_SUPPORTED,
  FULFILLMENT_WINDOWS_INVALID,
} from '../../domain/errors/fulfillment-application-errors.js';
import { SCHEDULING_POLICY_NAME } from '../../policies/scheduling.js';
import { BOOKING_BLOCKS_POLICY_NAME } from '../../policies/booking-blocks.js';
import { blockContextOf } from '../../domain/state-machines/booking-blocks.js';
import { requireNoWork } from './no-work-started.js';
import { regionZoneOf } from './region-zone.js';
import { schedulingContextOf } from './scheduling-context.js';
import { escalateRequest, openOfferExists } from './escalation.js';
import { tiesOf } from './staff-independence.js';
import {
  type CommandResult,
  type FulfillmentRuntime,
  MATCHING_JOB_KEY,
  actorNotPermitted,
  auditActor,
  observedStaffRun,
  claimOperation,
  evaluatePolicy,
  handOver,
  observed,
  readId,
  recordPolicyDecision,
  requestInvalid,
  userActor,
  userOrMatchingJob,
  valuesOfDecision,
} from './runtime.js';

/**
 * The request-side commands of FIX-FUL-002 Part A (plan sections 2 and 3): `CreateServiceRequest`,
 * `StartMatching`, `EscalateManualDispatch` and `CancelServiceRequest` (specification amendment A-1).
 */

/**
 * The facts a route reads from Diagnosis (ADR-0011 S4), passed in typed. A request may be booked
 * only from a case whose result is published and awaits the customer's decision: `CUSTOMER_DECISION`
 * alone. The trade is the one the named reviewer gave the published result (FIX-DIAG-010, Diagnosis
 * amendment A-52), read by the route with the case and never taken from the client; the command
 * still checks it against the decided scheduling version's bookable list, and safety-escalated or
 * draft cases are refused. FIX-DIAG-010 review item 7 removed `PRELIMINARY_RESULT_READY`: a case in
 * that state has no served result (the household's result read refuses it) and therefore no trade,
 * so it could no longer be booked through the route; the constant now says so, and the command
 * refuses it with the same `FULFILLMENT_TRADE_NOT_BOOKABLE` as any case that is not ready.
 */
export const BOOKABLE_CASE_STATUSES = Object.freeze(['CUSTOMER_DECISION']);

/** The urgency words the policy context schema enumerates: structural, not founder data (OD-W4-12 decides which is bookable). */
const URGENCY_WORDS: readonly string[] = ['STANDARD', 'URGENT', 'EMERGENCY'];

export interface CreateServiceRequestInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly propertyId: string;
  /** What the route read from Diagnosis: the case, its status and its trade (S4). */
  readonly diagnosis: {
    readonly caseId: string;
    readonly status: string;
    readonly tradeCode: string;
  };
  /** `STANDARD` only (OD-W4-12 A); anything else is refused by the scheduling policy. */
  readonly urgency: string;
  readonly windows: readonly TimeWindow[];
  readonly serviceRegionId?: string | null;
  readonly postalCode?: string | null;
  /** The PE-3 geography path the route read from Home Intelligence (S4). */
  readonly scope: unknown;
  /**
   * The open requests of this case the person has been shown and still asks for another one. An own
   * open request that is not named here refuses the booking; an id that is not one changes nothing.
   */
  readonly knownRequestIds?: readonly string[];
}

/** The most requests a booking can name; an engineering bound of the input, not a limit of bookings. */
export const MAX_KNOWN_REQUESTS = 50;

export interface ServiceRequestResult {
  readonly request: ServiceRequestDto;
}

const toResult = (request: ServiceRequest): ServiceRequestResult => ({
  request: toServiceRequestDto(request),
});

async function loadOrThrow(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  id: string,
): Promise<ServiceRequest> {
  const found = await runtime.requests.loadServiceRequest(tx, id);
  if (found === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  return found;
}

const SCHEDULING_REFUSALS: Readonly<Record<string, 'WINDOWS' | 'URGENCY' | 'TRADE'>> = {
  NO_WINDOWS: 'WINDOWS',
  TOO_SOON: 'WINDOWS',
  TOO_FAR: 'WINDOWS',
  WINDOW_TOO_SHORT: 'WINDOWS',
  VALUES_INVALID: 'WINDOWS',
  URGENCY_NOT_SUPPORTED: 'URGENCY',
  TRADE_NOT_BOOKABLE: 'TRADE',
};

export async function createServiceRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: CreateServiceRequestInput,
): Promise<CommandResult<ServiceRequestResult>> {
  const operation = 'CreateServiceRequest';
  const actor = userActor(input.actor, operation);
  const id = readId(input.operationId, 'operationId');
  return observed(runtime, operation, id, async () => {
    const fields: string[] = [];
    if (!isRecord(input.diagnosis)) fields.push('diagnosis');
    else {
      if (!isCode(input.diagnosis.tradeCode)) fields.push('diagnosis.tradeCode');
      if (typeof input.diagnosis.status !== 'string') fields.push('diagnosis.status');
    }
    readId(input.propertyId, 'propertyId');
    readId(input.diagnosis.caseId, 'diagnosis.caseId');
    if (typeof input.urgency !== 'string') fields.push('urgency');
    const regionId = input.serviceRegionId ?? null;
    const zip = input.postalCode ?? null;
    if (regionId !== null) readId(regionId, 'serviceRegionId');
    if (zip !== null && !isZip(zip)) fields.push('postalCode');
    if (regionId === null && zip === null) fields.push('area');
    if (
      !Array.isArray(input.windows) ||
      !input.windows.every((w: TimeWindow) => isDate(w.startsAt) && isDate(w.endsAt))
    ) {
      fields.push('windows');
    }
    if (!isRecord(input.scope)) fields.push('scope');
    const known: unknown = input.knownRequestIds ?? [];
    if (!Array.isArray(known) || known.length > MAX_KNOWN_REQUESTS || !known.every(isUuid)) {
      fields.push('knownRequestIds');
    }
    if (fields.length > 0) throw requestInvalid(fields);
    // F5: caller-shaped input is checked structurally HERE, never left to the policy source to reject
    // (a context the schema refuses would surface as a retryable 503)
    if (!URGENCY_WORDS.includes(input.urgency))
      throw new AppError(FULFILLMENT_URGENCY_NOT_SUPPORTED);
    if (input.windows.length === 0) {
      throw new AppError(FULFILLMENT_WINDOWS_INVALID, { details: { reason: 'NO_WINDOWS' } });
    }
    if (input.windows.length > MAX_WINDOWS_PER_REQUEST) {
      throw new AppError(FULFILLMENT_WINDOWS_INVALID, { details: { reason: 'TOO_MANY_WINDOWS' } });
    }
    if (!input.windows.every(isOrdered)) {
      throw new AppError(FULFILLMENT_WINDOWS_INVALID, { details: { reason: 'WINDOW_ORDER' } });
    }

    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'ServiceRequest', id },
        input.operationId,
        operation,
      ))
    ) {
      const existing = await loadOrThrow(runtime, tx, id);
      if (existing.requesterUserId !== actor.userId) throw actorNotPermitted();
      return { outcome: 'unchanged', aggregateId: id, data: toResult(existing) };
    }

    // a case that is not ready, or whose trade the route read differently, is not bookable
    if (!BOOKABLE_CASE_STATUSES.includes(input.diagnosis.status)) {
      throw new AppError(FULFILLMENT_TRADE_NOT_BOOKABLE);
    }
    // FIX-FUL-006 D-4: without a zone no window can be judged a block: booking is not available here
    // (the region's zone through the declared port; a failing source is the retryable port error)
    const regionZone = await regionZoneOf(runtime, regionId);
    if (regionZone.kind === 'UNAVAILABLE') throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
    if (regionZone.kind === 'NONE') throw new AppError(FULFILLMENT_BOOKING_POLICY_UNAVAILABLE);
    const zone = regionZone.zone;
    const now = runtime.clock();
    // a stand-in subject: the request does not exist yet, so the decision names its future id
    const answer = await evaluatePolicy(runtime, {
      policyName: SCHEDULING_POLICY_NAME,
      request: { id },
      scope: input.scope,
      // the ONE context builder the booking offer judges each block with (plan D-5)
      context: schedulingContextOf(input.urgency, now, input.windows),
      actor,
    });
    if (answer.kind === 'NO_ACTIVE_POLICY') {
      throw new AppError(FULFILLMENT_BOOKING_POLICY_UNAVAILABLE);
    }
    // a context the schema refused is a defect in what this command built from the caller's input,
    // not a source outage: never the retryable unavailable code
    if (answer.kind === 'CONTEXT_INVALID') throw requestInvalid(['availability_windows']);
    if (answer.kind === 'UNAVAILABLE') throw new AppError(FULFILLMENT_POLICY_UNAVAILABLE);
    const { decision } = answer;
    if (decision.outcome !== 'allow') {
      const reason = decision.reasonCodes[0] ?? 'VALUES_INVALID';
      const kind = SCHEDULING_REFUSALS[reason] ?? 'WINDOWS';
      if (kind === 'TRADE') throw new AppError(FULFILLMENT_TRADE_NOT_BOOKABLE);
      if (kind === 'URGENCY') throw new AppError(FULFILLMENT_URGENCY_NOT_SUPPORTED);
      throw new AppError(FULFILLMENT_WINDOWS_INVALID, { details: { reason } });
    }
    // the trade list is data of the decided version: a trade not on it is not bookable (OD-W4-12 A)
    const values = await valuesOfDecision(runtime, decision);
    const bookable = values.bookableTradeCodes;
    if (!Array.isArray(bookable) || !bookable.includes(input.diagnosis.tradeCode)) {
      throw new AppError(FULFILLMENT_TRADE_NOT_BOOKABLE);
    }
    // FIX-FUL-006 D-2, D-7: every window must be exactly one offered block (OD-W4-17), judged by the
    // booking-blocks version over the windows' wall clock in the property's zone; recorded
    const blocks = await evaluatePolicy(runtime, {
      policyName: BOOKING_BLOCKS_POLICY_NAME,
      request: { id },
      scope: input.scope,
      context: blockContextOf(input.windows, zone),
      actor,
    });
    if (blocks.kind === 'NO_ACTIVE_POLICY') {
      throw new AppError(FULFILLMENT_BOOKING_POLICY_UNAVAILABLE);
    }
    if (blocks.kind === 'CONTEXT_INVALID') throw requestInvalid(['availability_windows']);
    if (blocks.kind === 'UNAVAILABLE') throw new AppError(FULFILLMENT_POLICY_UNAVAILABLE);
    if (blocks.decision.outcome !== 'allow') {
      throw new AppError(FULFILLMENT_WINDOWS_INVALID, {
        details: { reason: blocks.decision.reasonCodes[0] ?? 'VALUES_INVALID' },
      });
    }

    // A lost answer followed by other times is a new request to the server. One result may be booked
    // more than once (founder round 20, D-9), but only by a person who knows of the open ones. The
    // lock makes two bookings of the case follow each other, so the later one sees the earlier.
    await runtime.requests.lockCaseBookings(tx, input.diagnosis.caseId);
    const unnamed = (
      await runtime.requests.listOpenRequestIdsForCase(tx, input.diagnosis.caseId, actor.userId)
    ).filter((open) => !(known as readonly string[]).includes(open));
    if (unnamed.length > 0) {
      throw new AppError(FULFILLMENT_OPEN_REQUEST_EXISTS, {
        details: { open_request_ids: unnamed },
      });
    }

    const created = await runtime.requests.createServiceRequest(tx, {
      id,
      requestedAt: now,
      requesterUserId: actor.userId,
      propertyId: input.propertyId,
      diagnosticCaseId: input.diagnosis.caseId,
      tradeCode: input.diagnosis.tradeCode,
      serviceRegionId: regionId,
      postalCode: zip,
      geographyScope: input.scope as Readonly<Record<string, unknown>>,
    });
    await runtime.availability.addWindows(tx, id, input.windows);
    await recordPolicyDecision(runtime, tx, id, decision, now);
    await recordPolicyDecision(runtime, tx, id, blocks.decision, now);
    await handOver(
      runtime,
      tx,
      operation,
      [
        {
          aggregate: 'ServiceRequest',
          operation: 'createServiceRequest',
          aggregateId: id,
          versionRead: 0,
          from: 'NONE',
          to: created.state,
        },
      ],
      actor,
    );
    return { outcome: 'created', aggregateId: id, data: toResult(created) };
  });
}

export interface StartMatchingInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
}

export async function startMatching(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: StartMatchingInput,
): Promise<CommandResult<ServiceRequestResult>> {
  const operation = 'StartMatching';
  const actor = userOrMatchingJob(runtime, operation, input.actor);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  return observedStaffRun(
    runtime,
    tx,
    {
      operation,
      actor: input.actor,
      requestId,
      action: 'service_request.start_matching',
      authority: 'dispatch.match',
    },
    async () => {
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
          data: toResult(await loadOrThrow(runtime, tx, requestId)),
        };
      }
      const request = await loadOrThrow(runtime, tx, requestId);
      const move = startMatchingRule(request);
      const saved = await runtime.requests.saveServiceRequest(tx, move.change);
      await handOver(runtime, tx, operation, [move.transition], actor);
      return { outcome: 'changed', aggregateId: requestId, data: toResult(saved) };
    },
  );
}

export interface EscalateManualDispatchInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  /** A closed, upper-case reason code (recorded; never free text). */
  readonly reasonCode: string;
  /**
   * The matching job's own escalation after its failures: an offer a technician still holds is an answer
   * to come, so the escalation is refused (`FULFILLMENT_OPEN_OFFER_EXISTS`) and nothing is written. An
   * offer made after this read moves the request's version, so the escalation fails on its claim. Never
   * set for a person, whose escalation withdraws the open offers.
   */
  readonly keepLiveOffer?: true;
}

export async function escalateManualDispatch(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: EscalateManualDispatchInput,
): Promise<CommandResult<ServiceRequestResult>> {
  const operation = 'EscalateManualDispatch';
  const actor = userOrMatchingJob(runtime, operation, input.actor);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  // founder round 34 item 4 (G-OPSW-006-1 A): a person records a code of the approved list; the
  // matching job's own codes are system codes and keep the pattern check only
  if (
    !isCode(input.reasonCode) ||
    (actor.type === 'user' && !STAFF_DISPATCH_ESCALATION_REASONS.includes(input.reasonCode))
  ) {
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
      return {
        outcome: 'unchanged',
        aggregateId: requestId,
        data: toResult(await loadOrThrow(runtime, tx, requestId)),
      };
    }
    const request = await loadOrThrow(runtime, tx, requestId);
    // it withdraws every open offer: not for a job of the person's own (G-FUL-002-2); the matching job has none
    if (actor.type === 'user') {
      const ties = tiesOf({ parties: runtime.jobParties, logger: runtime.logger }, actor.userId);
      const independence = await ties.household(request);
      if (independence === 'TIED') throw actorNotPermitted();
      if (independence === 'NOT_KNOWN') throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
    }
    const at = runtime.clock();
    if (input.keepLiveOffer === true) {
      const offers = await runtime.offers.listOffersForRequest(tx, requestId);
      if (offers.some((offer) => isLiveOffer(offer, at))) throw openOfferExists();
    }
    const records = await escalateRequest(runtime, tx, request, {
      reasonCode: input.reasonCode,
      actor,
      at,
    });
    // a person's escalation, and since FIX-FUL-009 second review item 1 the matching job's (its
    // `JOB_FAILED` routing), as the other dispatch steps (D-11): the system actor, its registered key as
    // the authority, and the escalation's reason code, as each automatic step records its result's reason
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'service_request.escalate',
      resource: { type: 'service_request', id: requestId },
      reason: input.reasonCode,
      before: { state: request.state, version: request.version },
      after: {
        state: records.find((r) => r.aggregate === 'ServiceRequest')?.to ?? null,
        authority: actor.type === 'user' ? 'dispatch.escalate' : MATCHING_JOB_KEY,
      },
    });
    await handOver(runtime, tx, operation, records, actor);
    return {
      outcome: 'changed',
      aggregateId: requestId,
      data: toResult(await loadOrThrow(runtime, tx, requestId)),
    };
  });
}

/**
 * PROVISIONAL closed reason list for a homeowner cancellation: provisional pending OD-W4-10 and
 * counsel (lead ruling 2026-11-10). The founder or counsel may replace it; nothing keys behaviour on
 * a reason, and no consequence follows from any of them.
 */
export const CANCEL_REASONS_PROVISIONAL = Object.freeze([
  'NO_LONGER_NEEDED',
  'FOUND_ANOTHER_PROVIDER',
  'SCHEDULING_CONFLICT',
  'OTHER',
] as const);

/**
 * The homeowner's cancellation, or its refusal; nothing is written. The command makes this move and the
 * request read asks it (`allowed_actions`), so the screen offers what the command accepts.
 *
 * G-FUL-002-1: free until the technician is on the way; from then on only staff end the visit
 * (`EndVisitUnderWay`), so the refusal says whom to ask. A visit stays ARRIVED after the work, so this
 * holds then too. The second half of the rule is the work of every assignment of the request
 * (`requireNoWork`), which the command and the read ask for.
 */
export function homeownerCancellation(
  request: ServiceRequest,
  appointments: readonly Appointment[],
): ReturnType<typeof cancelRequest> {
  const move = cancelRequest(request);
  if (appointments.some(isVisitUnderWay)) {
    throw precondition('VISIT_UNDER_WAY', 'CONTACT_FIXORA');
  }
  return move;
}

export interface CancelServiceRequestInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  readonly reasonCode: string;
  /** What Service Execution says about the work of this request, handed over by the route (ADR-0011 S4). */
  readonly readWork: () => Promise<readonly AssignmentWork[]>;
}

/**
 * The homeowner cancels the whole request, while no visit is under way and no work was ever started.
 *
 * The state of the work is read a second time as the last step, as the staff close does: a start that was
 * committed in between refuses the cancellation and nothing is written. What is left is a start that
 * commits in the instant after that read. Then both stand, and Service Execution, which looks after the
 * ending was committed, tells staff (`WORK_STOPPED_UNFINISHED`).
 */
export async function cancelServiceRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: CancelServiceRequestInput,
): Promise<CommandResult<ServiceRequestResult>> {
  const operation = 'CancelServiceRequest';
  const actor = userActor(input.actor, operation);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  if (!(CANCEL_REASONS_PROVISIONAL as readonly string[]).includes(input.reasonCode)) {
    throw requestInvalid(['reasonCode']);
  }
  return observed(runtime, operation, requestId, async () => {
    const request = await loadOrThrow(runtime, tx, requestId);
    // the homeowner cancels their OWN request (lead ruling 9); never another person's
    if (request.requesterUserId !== actor.userId) throw actorNotPermitted();
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'ServiceRequest', id: requestId },
        input.operationId,
        operation,
      ))
    ) {
      return { outcome: 'unchanged', aggregateId: requestId, data: toResult(request) };
    }
    const now = runtime.clock();
    const appointments = await runtime.appointments.listAppointmentsForRequest(tx, requestId);
    const move = homeownerCancellation(request, appointments);
    await requireNoWork(runtime, input.readWork, 'CONTACT_FIXORA');
    // the claim: the request first, under the version read (plan section 5.2)
    const saved = await runtime.requests.saveServiceRequest(tx, move.change);
    const records: TransitionRecord[] = [move.transition];
    for (const offer of await runtime.offers.listOffersForRequest(tx, requestId)) {
      if (!isOpenOffer(offer)) continue;
      const withdrawal = withdrawOffer(offer, { reasonCode: 'REQUEST_CANCELLED' });
      await runtime.offers.saveJobOffer(tx, withdrawal.change);
      records.push(withdrawal.transition);
    }
    const active = await runtime.assignments.loadActiveAssignment(tx, requestId);
    if (active !== undefined) {
      const ended = endAssignment(active, {
        request: saved,
        endedAt: now,
        reason: 'REQUEST_CANCELLED',
      });
      await runtime.assignments.endAssignment(tx, ended.end);
      records.push(ended.transition);
    }
    for (const appointment of appointments) {
      if (
        appointment.state !== 'UNSCHEDULED' &&
        appointment.state !== 'SCHEDULED' &&
        appointment.state !== 'CONFIRMED'
      ) {
        continue;
      }
      const cancelled = cancelAppointment(appointment, { request: saved, now });
      await runtime.appointments.saveAppointment(tx, cancelled.change);
      records.push(cancelled.transition);
    }
    // OD-W4-10 A: the outcome is recorded; no fee, penalty or suspension follows
    await runtime.decisions.appendDecision(tx, {
      serviceRequestId: requestId,
      decisionCode: 'REQUEST_CANCELLED',
      reasonCodes: [input.reasonCode],
      evaluatedAt: now,
    });
    await runtime.audit(tx, {
      actor: { type: 'user', id: actor.userId },
      action: 'service_request.cancel',
      resource: { type: 'service_request', id: requestId },
      reason: input.reasonCode,
      before: { state: request.state, version: request.version },
      after: { state: saved.state, version: saved.version, authority: 'service-request.cancel' },
    });
    await handOver(runtime, tx, operation, records, actor);
    await requireNoWork(runtime, input.readWork, 'CONTACT_FIXORA');
    return { outcome: 'changed', aggregateId: requestId, data: toResult(saved) };
  });
}
