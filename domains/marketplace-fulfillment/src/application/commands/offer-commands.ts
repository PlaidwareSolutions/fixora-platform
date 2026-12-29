import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  type JobOfferDto,
  type TechnicianAssignmentDto,
  type TechnicianOfferDto,
  toJobOfferDto,
  toTechnicianAssignmentDto,
  toTechnicianOfferDto,
} from '../../domain/aggregates/dto.js';
import type { Assignment, JobOffer, ServiceRequest } from '../../domain/aggregates/model.js';
import {
  FULFILLMENT_JOB_OFFER_NOT_FOUND,
  FULFILLMENT_SERVICE_REQUEST_NOT_FOUND,
} from '../../domain/errors/fulfillment-errors.js';
import {
  FULFILLMENT_ELIGIBILITY_UNDETERMINED,
  FULFILLMENT_OFFER_EXPIRED,
} from '../../domain/errors/fulfillment-rule-errors.js';
import {
  FULFILLMENT_BOOKING_POLICY_UNAVAILABLE,
  FULFILLMENT_POLICY_UNAVAILABLE,
  FULFILLMENT_PORT_UNAVAILABLE,
} from '../../domain/errors/fulfillment-application-errors.js';
import { FULFILLMENT_WRITE_CONFLICT } from '../../domain/errors/fulfillment-errors.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { assignTechnician } from '../../domain/state-machines/assignment-operations.js';
import {
  acceptOffer,
  declineOffer,
  expireOffer,
  isOpenOffer,
  withdrawOffer,
} from '../../domain/state-machines/job-offer-operations.js';
import { findingForTechnician } from '../../domain/state-machines/eligibility.js';
import { hasTimeLeft } from '../../domain/state-machines/windows.js';
import { isCode } from '../../domain/value-objects/checks.js';
import type { CandidateAssessment, PoolRequest } from '../ports/candidate-pool.js';
import { IndependenceUnavailable } from './candidate-assembly.js';
import {
  DecisionLedger,
  bookedScheduling,
  freshnessError,
  freshnessRefusal,
} from './decision-support.js';
import {
  type CommandResult,
  type FulfillmentRuntime,
  actorNotPermitted,
  claimOf,
  claimOperation,
  handOver,
  observed,
  offerExpiryJob,
  readId,
  requestInvalid,
  requireOwnTechnician,
  userActor,
  userOrMatchingJob,
} from './runtime.js';

/**
 * The offer-side commands of FIX-FUL-002 Part B: `AcceptJobOffer` (acceptance and assignment in ONE
 * transaction, request first), `DeclineJobOffer`, `ExpireJobOffer` and the internal
 * `WithdrawJobOffer` (plan sections 3 and 5.1). Lock order (binding): the request row, then offers in
 * ascending id, then admissions, then assignments. Every evaluation (the freshness policy) finishes
 * before the first domain write (ADR-0011 S3); the operation claim is the exempted idempotency claim.
 */

export interface OfferCommandInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly offerId: string;
}

export interface AcceptJobOfferResult {
  readonly offer: TechnicianOfferDto;
  readonly assignment: TechnicianAssignmentDto;
}

export interface OfferResponseResult {
  readonly offer: TechnicianOfferDto;
}

export interface OfferStateResult {
  readonly offer: JobOfferDto;
}

async function requestOf(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  id: string,
): Promise<ServiceRequest> {
  const found = await runtime.requests.loadServiceRequest(tx, id);
  if (found === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  return found;
}

async function offerOf(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  id: string,
): Promise<JobOffer> {
  const found = await runtime.offers.loadJobOffer(tx, id);
  if (found === undefined) throw new AppError(FULFILLMENT_JOB_OFFER_NOT_FOUND);
  return found;
}

/**
 * Per-resource identity: the offer's technician must be one of the caller's own rows. An unknown offer
 * and another technician's offer answer alike (no existence oracle; lead ruling 13).
 */
async function ownOffer(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  offerId: string,
  userId: string,
): Promise<JobOffer> {
  const found = await runtime.offers.loadJobOffer(tx, offerId);
  await requireOwnTechnician(runtime, userId, found?.technicianId);
  if (found === undefined) throw actorNotPermitted();
  return found;
}

export async function technicianOfferView(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  offer: JobOffer,
  request?: ServiceRequest,
): Promise<TechnicianOfferDto> {
  const loaded = request ?? (await requestOf(runtime, tx, offer.serviceRequestId));
  const windows = await runtime.availability.listWindows(tx, offer.serviceRequestId);
  return toTechnicianOfferDto(offer, loaded, windows);
}

export async function technicianAssignmentView(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  assignment: Assignment,
  request?: ServiceRequest,
): Promise<TechnicianAssignmentDto> {
  const loaded = request ?? (await requestOf(runtime, tx, assignment.serviceRequestId));
  const windows = await runtime.availability.listWindows(tx, assignment.serviceRequestId);
  return toTechnicianAssignmentDto(assignment, loaded, windows);
}

export const poolRequestOf = (request: ServiceRequest): PoolRequest => ({
  serviceRequestId: request.id,
  tradeCode: request.tradeCode,
  serviceRegionId: request.serviceRegionId,
  postalCode: request.postalCode,
  requesterUserId: request.requesterUserId,
  propertyId: request.propertyId,
});

/**
 * The technician's finding for this request, assessed now through the pool (the composition root's
 * one assembly point). Absent pool, rejection, an unknown technician or any other doubt is "cannot
 * be determined": refused for Operations review, nothing written (ADR-0011 S6). Only the independence
 * read failing is the retryable port error: it says nothing about the technician.
 */
export async function assessNow(
  runtime: FulfillmentRuntime,
  request: ServiceRequest,
  technicianId: string,
): Promise<CandidateAssessment> {
  const undetermined = (): AppError =>
    new AppError(FULFILLMENT_ELIGIBILITY_UNDETERMINED, { details: { ops_review: true } });
  if (runtime.pool === undefined) throw undetermined();
  let assessment: CandidateAssessment | null;
  try {
    assessment = await runtime.pool.assessOne(poolRequestOf(request), technicianId);
  } catch (error) {
    if (error instanceof IndependenceUnavailable) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
    throw undetermined();
  }
  if (assessment === null) throw undetermined();
  return assessment;
}

/** `assessNow` for a command of the technician: its refusal never says that they are a party to the job. */
export async function assessForTechnician(
  runtime: FulfillmentRuntime,
  request: ServiceRequest,
  technicianId: string,
): Promise<CandidateAssessment> {
  const assessment = await assessNow(runtime, request, technicianId);
  return { ...assessment, finding: findingForTechnician(assessment.finding) };
}

export async function acceptJobOffer(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: OfferCommandInput,
): Promise<CommandResult<AcceptJobOfferResult>> {
  const operation = 'AcceptJobOffer';
  const user = userActor(input.actor, operation);
  const offerId = readId(input.offerId, 'offerId');
  readId(input.operationId, 'operationId');
  return observed(runtime, operation, offerId, async () => {
    // the technician is the authenticated user's own (never a body field); reads only until the claim
    const first = await ownOffer(runtime, tx, offerId, user.userId);
    // the technician is the offer's own row, one of the caller's (never a body field)
    const technicianId = first.technicianId;

    const prior = async (): Promise<CommandResult<AcceptJobOfferResult> | undefined> => {
      const current = await offerOf(runtime, tx, offerId);
      if (current.state !== 'ACCEPTED') return undefined;
      const active = await runtime.assignments.loadActiveAssignment(tx, current.serviceRequestId);
      if (active?.jobOfferId !== current.id) return undefined;
      const request = await requestOf(runtime, tx, current.serviceRequestId);
      return {
        outcome: 'unchanged',
        aggregateId: offerId,
        data: {
          offer: await technicianOfferView(runtime, tx, current, request),
          assignment: await technicianAssignmentView(runtime, tx, active, request),
        },
      };
    };
    // natural idempotency: an offer already accepted by this technician returns its result, unchanged
    const replayed = await prior();
    if (replayed !== undefined) return replayed;
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'JobOffer', id: offerId },
        input.operationId,
        operation,
      ))
    ) {
      const again = await prior();
      if (again !== undefined) return again;
      // the same operation id ran before and did not accept: the rules below refuse it as they would any retry
    }

    // read order (FUL-003 hand-off b): offer, then the request, then the admission, then the siblings
    const request = await requestOf(runtime, tx, first.serviceRequestId);
    // the offer is read again after the request: a winner that committed between the two reads must
    // never leave a stale OFFERED offer beside a fresh ASSIGNED request (an unlisted refusal code)
    const offer = await offerOf(runtime, tx, offerId);
    const candidate = await runtime.candidates.loadCandidate(tx, offer.matchCandidateId);
    if (candidate === undefined) throw new AppError(FULFILLMENT_JOB_OFFER_NOT_FOUND);
    const siblings = await runtime.offers.listOffersForRequest(tx, offer.serviceRequestId);
    if (request.geographyScope === null) {
      throw new AppError(FULFILLMENT_ELIGIBILITY_UNDETERMINED, { details: { ops_review: true } });
    }

    // a fresh finding, assessed outside any row lock (only reads have happened); stamped at compute time
    const assessment = await assessForTechnician(runtime, request, technicianId);
    const now = runtime.clock();
    const ledger = new DecisionLedger(runtime, tx, request.id);
    const stale = await freshnessRefusal(
      runtime,
      ledger,
      request,
      request.geographyScope,
      user,
      [assessment.finding],
      now,
    );
    if (stale !== null) throw freshnessError(stale);

    const accepted = acceptOffer(offer, {
      actor: { kind: 'TECHNICIAN', technicianId },
      request,
      candidate,
      finding: assessment.finding,
      siblingOffers: siblings,
      now,
    });

    // an offer ends with the homeowner's times (`offerExpiry`); asked again here for one that is still
    // open because the decided length changed since. Whether the technician's own times meet
    // these is not looked at: eligibility asks only that they declared some, no rule asks more of an
    // acceptance, and they can change them before planning the visit
    const windows = await runtime.availability.listWindows(tx, request.id);
    const scheduling = await bookedScheduling(runtime, ledger, request, windows, user);
    // the booking cannot be judged: this says nothing of the technician, so it is no eligibility answer
    if ('reason' in scheduling) {
      throw new AppError(
        scheduling.unavailable
          ? FULFILLMENT_POLICY_UNAVAILABLE
          : FULFILLMENT_BOOKING_POLICY_UNAVAILABLE,
      );
    }
    if (!hasTimeLeft(windows, now, scheduling.arrivalMinutes)) {
      throw new AppError(FULFILLMENT_OFFER_EXPIRED);
    }

    // every evaluation is done: the decision rows and the first domain write follow (S3)
    await ledger.flush();
    // (i) the claim, FIRST: the exclusivity primitive and the first row lock
    await runtime.requests.saveServiceRequest(tx, accepted.requestClaim);
    // (ii, iii) the offer and every sibling withdrawal, in ascending id order
    const writes = [
      { change: accepted.change, transition: accepted.transition },
      ...accepted.withdrawals,
    ].sort((a, b) => (a.change.id < b.change.id ? -1 : a.change.id > b.change.id ? 1 : 0));
    const records: TransitionRecord[] = [];
    let savedOffer: JobOffer | undefined;
    for (const write of writes) {
      const saved = await runtime.offers.saveJobOffer(tx, write.change);
      if (saved.id === offer.id) savedOffer = saved;
      records.push(write.transition);
    }
    if (savedOffer === undefined) throw new AppError(FULFILLMENT_WRITE_CONFLICT);
    // hand-off d: no open offer may remain on an accepted request (a late CREATED one included)
    const after = await runtime.offers.listOffersForRequest(tx, request.id);
    if (after.some(isOpenOffer)) throw new AppError(FULFILLMENT_WRITE_CONFLICT);

    // (iv) the claim moved the version: assign on the request as it now is
    const claimed = await requestOf(runtime, tx, request.id);
    const assigned = assignTechnician({
      request: claimed,
      candidate,
      offer: savedOffer,
      finding: assessment.finding,
      activeAssignment: await runtime.assignments.loadActiveAssignment(tx, request.id),
      assignedAt: now,
    });
    const movedRequest = await runtime.requests.saveServiceRequest(tx, assigned.request);
    const assignment = await runtime.assignments.createAssignment(tx, assigned.assignment);
    records.push(assigned.transition);
    await runtime.attempts.appendAttempt(tx, {
      serviceRequestId: request.id,
      mode: 'AUTOMATED',
      outcomeCode: 'ACCEPTED',
      attemptedAt: now,
    });
    await handOver(runtime, tx, operation, records, user);
    return {
      outcome: 'changed',
      aggregateId: offerId,
      data: {
        offer: await technicianOfferView(runtime, tx, savedOffer, movedRequest),
        assignment: await technicianAssignmentView(runtime, tx, assignment, movedRequest),
      },
    };
  });
}

export async function declineJobOffer(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: OfferCommandInput,
): Promise<CommandResult<OfferResponseResult>> {
  const operation = 'DeclineJobOffer';
  const user = userActor(input.actor, operation);
  const offerId = readId(input.offerId, 'offerId');
  readId(input.operationId, 'operationId');
  return observed(runtime, operation, offerId, async () => {
    const offer = await ownOffer(runtime, tx, offerId, user.userId);
    const technicianId = offer.technicianId;
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'JobOffer', id: offerId },
        input.operationId,
        operation,
      ))
    ) {
      return {
        outcome: 'unchanged',
        aggregateId: offerId,
        data: {
          offer: await technicianOfferView(runtime, tx, await offerOf(runtime, tx, offerId)),
        },
      };
    }
    // request first, then the claim, so a decline racing an acceptance is serialised the same way
    const request = await requestOf(runtime, tx, offer.serviceRequestId);
    const now = runtime.clock();
    const declined = declineOffer(offer, { actor: { kind: 'TECHNICIAN', technicianId }, now });
    await runtime.requests.saveServiceRequest(tx, claimOf(request));
    const saved = await runtime.offers.saveJobOffer(tx, declined.change);
    await runtime.attempts.appendAttempt(tx, {
      serviceRequestId: request.id,
      mode: 'AUTOMATED',
      outcomeCode: 'DECLINED',
      attemptedAt: now,
    });
    await handOver(runtime, tx, operation, [declined.transition], user);
    return {
      outcome: 'changed',
      aggregateId: offerId,
      data: { offer: await technicianOfferView(runtime, tx, saved, request) },
    };
  });
}

export async function expireJobOffer(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: OfferCommandInput,
): Promise<CommandResult<OfferStateResult>> {
  const operation = 'ExpireJobOffer';
  const actor = offerExpiryJob(runtime, operation, input.actor);
  const offerId = readId(input.offerId, 'offerId');
  readId(input.operationId, 'operationId');
  return observed(runtime, operation, offerId, async () => {
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'JobOffer', id: offerId },
        input.operationId,
        operation,
      ))
    ) {
      return {
        outcome: 'unchanged',
        aggregateId: offerId,
        data: { offer: toJobOfferDto(await offerOf(runtime, tx, offerId)) },
      };
    }
    const offer = await offerOf(runtime, tx, offerId);
    const request = await requestOf(runtime, tx, offer.serviceRequestId);
    const now = runtime.clock();
    const expired = expireOffer(offer, { now });
    await runtime.requests.saveServiceRequest(tx, claimOf(request));
    const saved = await runtime.offers.saveJobOffer(tx, expired.change);
    await runtime.attempts.appendAttempt(tx, {
      serviceRequestId: request.id,
      mode: 'AUTOMATED',
      outcomeCode: 'EXPIRED',
      attemptedAt: now,
    });
    await handOver(runtime, tx, operation, [expired.transition], actor);
    return { outcome: 'changed', aggregateId: offerId, data: { offer: toJobOfferDto(saved) } };
  });
}

export interface WithdrawJobOfferInput extends OfferCommandInput {
  /** A closed, upper-case reason code (recorded in the attempt; never free text). */
  readonly reasonCode: string;
}

/**
 * Internal: closes an open offer the system can no longer honour (specification ambiguity A-2: no
 * route). Callers are the matching job and FIX-FUL-004's consumers.
 */
export async function withdrawJobOffer(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: WithdrawJobOfferInput,
): Promise<CommandResult<OfferStateResult>> {
  const operation = 'WithdrawJobOffer';
  const actor = userOrMatchingJob(runtime, operation, input.actor);
  const offerId = readId(input.offerId, 'offerId');
  readId(input.operationId, 'operationId');
  if (!isCode(input.reasonCode)) throw requestInvalid(['reasonCode']);
  return observed(runtime, operation, offerId, async () => {
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'JobOffer', id: offerId },
        input.operationId,
        operation,
      ))
    ) {
      return {
        outcome: 'unchanged',
        aggregateId: offerId,
        data: { offer: toJobOfferDto(await offerOf(runtime, tx, offerId)) },
      };
    }
    const offer = await offerOf(runtime, tx, offerId);
    const request = await requestOf(runtime, tx, offer.serviceRequestId);
    const withdrawn = withdrawOffer(offer, { reasonCode: input.reasonCode });
    await runtime.requests.saveServiceRequest(tx, claimOf(request));
    const saved = await runtime.offers.saveJobOffer(tx, withdrawn.change);
    await runtime.attempts.appendAttempt(tx, {
      serviceRequestId: request.id,
      mode: actor.type === 'user' ? 'MANUAL' : 'AUTOMATED',
      outcomeCode: `WITHDRAWN_${input.reasonCode}`.slice(0, 64),
      attemptedAt: runtime.clock(),
      ...(actor.type === 'user' ? { actorUserId: actor.userId } : {}),
    });
    await handOver(runtime, tx, operation, [withdrawn.transition], actor);
    return { outcome: 'changed', aggregateId: offerId, data: { offer: toJobOfferDto(saved) } };
  });
}
