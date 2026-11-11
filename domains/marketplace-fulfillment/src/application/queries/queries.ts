import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { type ServiceRequestDto, toServiceRequestDto } from '../../domain/aggregates/dto.js';
import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import {
  type AppointmentDto,
  type TechnicianAssignmentDto,
  type TechnicianOfferDto,
  toAppointmentDto,
} from '../../domain/aggregates/dto.js';
import { FULFILLMENT_ASSIGNMENT_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import type { JobOfferState, ServiceRequestState } from '../../domain/value-objects/vocabulary.js';
import { technicianAssignmentView, technicianOfferView } from '../commands/offer-commands.js';
import type { FulfillmentRuntime } from '../commands/runtime.js';
import { actorNotPermitted, readId, technicianIdOf } from '../commands/runtime.js';

/**
 * The Part A queries (FIX-FUL-002 plan section 4): purpose-built DTOs, never rows. Authorization is
 * the route's (ADR-0011 S5): each query here assumes the caller was already permitted for the
 * resource. No query returns an address, a name, a contact, a requester or a diagnostic case id:
 * technician-facing fields are area level only until OD-W4-09 is decided.
 */

/** A page bound for list queries (input hygiene, not a business value). */
export const LIST_LIMIT = 50;

export async function getServiceRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  id: string,
): Promise<ServiceRequestDto> {
  const found = await runtime.requests.loadServiceRequest(tx, readId(id, 'id'));
  if (found === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  return toServiceRequestDto(found);
}

export interface MatchCandidateDto {
  readonly id: string;
  readonly technician_id: string;
  readonly eligibility_result: string;
  readonly rank: number | null;
  readonly withdrawn: boolean;
}

/** Staff only: who was admitted and in what order. Never shown to a homeowner or a technician. */
export async function getMatchCandidates(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
): Promise<readonly MatchCandidateDto[]> {
  const id = readId(requestId, 'requestId');
  if ((await runtime.requests.loadServiceRequest(tx, id)) === undefined) {
    throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  }
  const candidates = await runtime.candidates.listCandidates(tx, id);
  return Object.freeze(
    candidates.map((c) =>
      Object.freeze({
        id: c.id,
        technician_id: c.technicianId,
        eligibility_result: c.eligibilityResult,
        rank: c.rank,
        withdrawn: c.withdrawnAt !== null,
      }),
    ),
  );
}

export async function listMyServiceRequests(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requesterUserId: string,
): Promise<readonly ServiceRequestDto[]> {
  const rows = await runtime.requests.listServiceRequestsForRequester(
    tx,
    readId(requesterUserId, 'requesterUserId'),
    LIST_LIMIT,
  );
  return Object.freeze(rows.map(toServiceRequestDto));
}

export interface DispatchExceptionDto {
  readonly service_request_id: string;
  readonly state: ServiceRequestState;
  readonly state_changed_at: string;
  readonly trade_code: string;
  readonly postal_code: string | null;
  /** The closed reason of the latest recorded decision, or `null`. */
  readonly reason: string | null;
  readonly version: number;
}

/**
 * `ListOpenDispatchExceptions` (the read the audited script of OD-W4-01 uses): requests that
 * automation could not place, oldest first. `MANUAL_DISPATCH` requests, and `OFFERING` requests
 * with no live offer, an expired offer counting as none (the next offer is FIX-FUL-004's `DispatchRetry`; until then the script's).
 * No age threshold is invented: the state change time is returned, the reader decides.
 */
export async function listOpenDispatchExceptions(
  runtime: FulfillmentRuntime,
  tx: Transaction,
): Promise<readonly DispatchExceptionDto[]> {
  const requests = await runtime.requests.listServiceRequestsNeedingDispatch(
    tx,
    runtime.clock(),
    LIST_LIMIT,
  );
  const result: DispatchExceptionDto[] = [];
  for (const request of requests) {
    const decisions = await runtime.decisions.listDecisions(tx, request.id);
    // the decision that sent it to a person, else the latest (equal times are possible)
    const latest =
      decisions.findLast((d) => d.decisionCode === 'MANUAL_DISPATCH') ?? decisions.at(-1);
    result.push(
      Object.freeze({
        service_request_id: request.id,
        state: request.state,
        state_changed_at: request.stateChangedAt.toISOString(),
        trade_code: request.tradeCode,
        postal_code: request.postalCode,
        reason: latest === undefined ? null : (latest.reasonCodes[0] ?? latest.decisionCode),
        version: request.version,
      }),
    );
  }
  return Object.freeze(result);
}

// Part B: the technician's and the appointment's reads ------------------------------------------

/** The offers a technician still has to answer or has answered, by state (an input filter, not a vocabulary of its own). */
const OPEN_OFFER_STATES: readonly JobOfferState[] = ['OFFERED'];

/**
 * `GetJobOffer`: the offered technician's own offer, area level only (OD-W4-09 fails closed). An
 * unknown offer and another technician's answer alike (no existence oracle; lead ruling 13).
 */
export async function getJobOffer(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  userId: string,
  offerId: string,
): Promise<TechnicianOfferDto> {
  const technicianId = await technicianIdOf(runtime, readId(userId, 'userId'));
  const offer = await runtime.offers.loadJobOffer(tx, readId(offerId, 'offerId'));
  if (offer?.technicianId !== technicianId) throw actorNotPermitted();
  return technicianOfferView(runtime, tx, offer);
}

/** `ListMyJobOffers`: the technician's own offers still open to them, soonest expiry first. */
export async function listMyJobOffers(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  userId: string,
): Promise<readonly TechnicianOfferDto[]> {
  const technicianId = await technicianIdOf(runtime, readId(userId, 'userId'));
  const offers = await runtime.offers.listOffersForTechnician(
    tx,
    technicianId,
    OPEN_OFFER_STATES,
    LIST_LIMIT,
  );
  const live = offers.filter(
    (o) => o.expiresAt === null || o.expiresAt.getTime() > runtime.clock().getTime(),
  );
  const views: TechnicianOfferDto[] = [];
  for (const offer of live) views.push(await technicianOfferView(runtime, tx, offer));
  return Object.freeze(views);
}

/** `GetAssignment`: the active assignment of a request, for the assigned technician only. */
export async function getAssignment(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  userId: string,
  requestId: string,
): Promise<TechnicianAssignmentDto> {
  const technicianId = await technicianIdOf(runtime, readId(userId, 'userId'));
  const assignment = await runtime.assignments.loadActiveAssignment(
    tx,
    readId(requestId, 'requestId'),
  );
  if (assignment === undefined) {
    if ((await runtime.requests.loadServiceRequest(tx, requestId)) === undefined) {
      throw actorNotPermitted();
    }
    throw new AppError(FULFILLMENT_ASSIGNMENT_NOT_FOUND);
  }
  if (assignment.technicianId !== technicianId) throw actorNotPermitted();
  return technicianAssignmentView(runtime, tx, assignment);
}

export type AppointmentViewer =
  { readonly kind: 'HOMEOWNER' } | { readonly kind: 'TECHNICIAN'; readonly userId: string };

/**
 * `GetAppointment`: window, state and version. The homeowner's property grant was checked by the
 * route; a technician must be the assigned one. No technician, address or position is returned.
 */
export async function getAppointment(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  appointmentId: string,
  viewer: AppointmentViewer,
): Promise<AppointmentDto> {
  const appointment = await runtime.appointments.loadAppointment(
    tx,
    readId(appointmentId, 'appointmentId'),
  );
  if (appointment === undefined) throw actorNotPermitted();
  if (viewer.kind === 'TECHNICIAN') {
    const technicianId = await technicianIdOf(runtime, readId(viewer.userId, 'userId'));
    if (appointment.technicianId !== technicianId) throw actorNotPermitted();
  }
  return toAppointmentDto(appointment);
}

/** `ListMyAppointments`: the technician's own, soonest first. */
export async function listMyAppointments(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  userId: string,
): Promise<readonly AppointmentDto[]> {
  const technicianId = await technicianIdOf(runtime, readId(userId, 'userId'));
  const rows = await runtime.appointments.listAppointmentsForTechnician(
    tx,
    technicianId,
    LIST_LIMIT,
  );
  return Object.freeze(rows.map(toAppointmentDto));
}

export interface TechnicianEtaDto {
  readonly service_request_id: string;
  readonly available: false;
  readonly reason: 'NO_ETA_SOURCE';
}

/**
 * `GetTechnicianETA` (OD-W4-06 default: no ETA source): it answers that none exists and never
 * computes, estimates or returns a position. The route checked the requester's property grant.
 */
export async function getTechnicianEta(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
): Promise<TechnicianEtaDto> {
  const id = readId(requestId, 'requestId');
  if ((await runtime.requests.loadServiceRequest(tx, id)) === undefined) {
    throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  }
  return Object.freeze({ service_request_id: id, available: false, reason: 'NO_ETA_SOURCE' });
}
