import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  type HomeownerAppointmentDto,
  type HomeownerServiceRequestDto,
  type ServiceRequestDto,
  type TechnicianAppointmentDto,
  type TechnicianAssignmentDto,
  type TechnicianAssignmentListItemDto,
  type TechnicianOfferDto,
  toHomeownerAppointmentDto,
  toHomeownerServiceRequestDto,
  toServiceRequestDto,
  toTechnicianAppointmentDto,
} from '../../domain/aggregates/dto.js';
import type { Appointment, Assignment } from '../../domain/aggregates/model.js';
import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import type { VisitAction } from '../../domain/state-machines/visit-allowance.js';
import type { JobOfferState, ServiceRequestState } from '../../domain/value-objects/vocabulary.js';
import { ASSIGNED_TECHNICIAN_UNAVAILABLE } from '../../domain/value-objects/decisions.js';
import { technicianAssignmentView, technicianOfferView } from '../commands/offer-commands.js';
import { CANCEL_REASONS_PROVISIONAL } from '../commands/request-commands.js';
import type { FulfillmentRuntime } from '../commands/runtime.js';
import {
  actorNotPermitted,
  readId,
  requestInvalid,
  requireOwnTechnician,
  technicianIdsOf,
} from '../commands/runtime.js';
import { visitAllowance } from './visit-allowance.js';

/**
 * The Part A queries (FIX-FUL-002 plan section 4): purpose-built DTOs, never rows. Authorization is
 * the route's (ADR-0011 S5): each query here assumes the caller was already permitted for the
 * resource. No query returns an address, a name, a contact, a requester or a diagnostic case id:
 * technician-facing fields are area level only until OD-W4-09 is decided.
 */

const ASSIGNED_STATES: readonly ServiceRequestState[] = ['ASSIGNED', 'SCHEDULED'];
const CREATED_STATES: readonly ServiceRequestState[] = ['CREATED'];
/** The terminal marker of a job that failed past its limit (FIX-FUL-004 review item 3). */
const JOB_FAILED_REASON_CODE = 'JOB_FAILED';

/** A page bound for list queries (input hygiene, not a business value). */
export const LIST_LIMIT = 50;

/**
 * `GetServiceRequest` for the household (the route checked the property grant): the request and its
 * CURRENT appointment id (FIX-FUL-007 D-6; closes FIX-HO-009 H-1), so the homeowner's card is found
 * from the request and follows a replacement made by either side.
 */
export async function getServiceRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  id: string,
): Promise<HomeownerServiceRequestDto> {
  const found = await runtime.requests.loadServiceRequest(tx, readId(id, 'id'));
  if (found === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  return toHomeownerServiceRequestDto(
    found,
    await runtime.appointments.currentAppointmentIdOfRequest(tx, found.id),
  );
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
  const requests = [
    ...(await runtime.requests.listServiceRequestsNeedingDispatch(tx, runtime.clock(), LIST_LIMIT)),
  ];
  // FIX-FUL-004 D-9: an assigned request whose technician was suspended or blocked is a third source;
  // the machines have no way out of ASSIGNED (A-9), so a person decides and the list shows it
  const flagged = [
    ...(await runtime.jobs.listAssignedRequestsFlagged(tx, {
      states: ASSIGNED_STATES,
      decisionCode: ASSIGNED_TECHNICIAN_UNAVAILABLE,
      limit: LIST_LIMIT,
    })),
    // a request no state edge can send to a person (CREATED) that a job failed past its limit on
    ...(await runtime.jobs.listRequestsWithDecision(tx, {
      states: CREATED_STATES,
      decisionCode: JOB_FAILED_REASON_CODE,
      limit: LIST_LIMIT,
    })),
  ];
  for (const stub of flagged) {
    const request = await runtime.requests.loadServiceRequest(tx, stub.id);
    if (request !== undefined && !requests.some((r) => r.id === request.id)) requests.push(request);
  }
  requests.sort(
    (a, b) =>
      a.stateChangedAt.getTime() - b.stateChangedAt.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const result: DispatchExceptionDto[] = [];
  for (const request of requests.slice(0, LIST_LIMIT)) {
    const decisions = await runtime.decisions.listDecisions(tx, request.id);
    // the decision that sent it to a person, else the latest (equal times are possible)
    const latest =
      decisions.findLast(
        (d) =>
          d.decisionCode === 'MANUAL_DISPATCH' ||
          d.decisionCode === ASSIGNED_TECHNICIAN_UNAVAILABLE,
      ) ?? decisions.at(-1);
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
  const offer = await runtime.offers.loadJobOffer(tx, readId(offerId, 'offerId'));
  await requireOwnTechnician(runtime, readId(userId, 'userId'), offer?.technicianId);
  if (offer === undefined) throw actorNotPermitted();
  return technicianOfferView(runtime, tx, offer);
}

/** `ListMyJobOffers`: the technician's own offers still open to them, soonest expiry first. */
export async function listMyJobOffers(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  userId: string,
): Promise<readonly TechnicianOfferDto[]> {
  // every one of the user's technician rows (a user at two companies sees both companies' offers)
  const technicianIds = await technicianIdsOf(runtime, readId(userId, 'userId'));
  if (technicianIds.length === 0) return Object.freeze([]);
  // expired but unclosed offers are excluded in SQL, before the page limit
  const live = await runtime.offers.listOffersForTechnician(
    tx,
    technicianIds,
    OPEN_OFFER_STATES,
    LIST_LIMIT,
    runtime.clock(),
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
  const assignment = await runtime.assignments.loadActiveAssignment(
    tx,
    readId(requestId, 'requestId'),
  );
  // an unknown request, a request with no assignment and another technician's all answer alike
  // (lead ruling 13: no existence oracle)
  await requireOwnTechnician(runtime, readId(userId, 'userId'), assignment?.technicianId);
  if (assignment === undefined) throw actorNotPermitted();
  return technicianAssignmentView(runtime, tx, assignment);
}

// FIX-FUL-007: the visit read model ---------------------------------------------------------------

/** No action, the answer for a row the viewer holds no action permission on. */
const NO_ACTIONS: ReadonlySet<VisitAction> = new Set<VisitAction>();

/**
 * The homeowner's replacement windows (OD-FUL-007-01, fails closed): none is offered until the lead
 * or founder rules how a homeowner is offered a replacement time, so the client shows no reschedule.
 */
const NO_REPLACEMENT_WINDOWS = Object.freeze([]) as readonly never[];

/** The household viewer of an appointment: who they are and the action permissions the route found. */
export interface HomeownerAppointmentViewer {
  readonly userId: string;
  readonly permitted: ReadonlySet<VisitAction>;
}

/**
 * The technician rows the caller may read through, each with the action permissions held in its
 * organization (FIX-FUL-007 D-8), resolved by the route BEFORE any read transaction opens. A row of an
 * organization the caller is not authorised in is absent.
 */
export type TechnicianRows = ReadonlyMap<string, ReadonlySet<VisitAction>>;

/**
 * Asked by the route for one of the caller's technician rows: the action permissions held in that
 * row's organization, or `undefined` when the caller may not read there at all.
 */
export type TechnicianRowScope = (
  technicianId: string,
) => Promise<ReadonlySet<VisitAction> | undefined>;

/** The caller's own technician rows, kept only where the scope authorises them (no transaction). */
export async function authorisedTechnicianRows(
  runtime: FulfillmentRuntime,
  userId: string,
  scope: TechnicianRowScope,
): Promise<TechnicianRows> {
  const rows = new Map<string, ReadonlySet<VisitAction>>();
  for (const technicianId of await technicianIdsOf(runtime, readId(userId, 'userId'))) {
    const permitted = await scope(technicianId);
    if (permitted !== undefined) rows.set(technicianId, permitted);
  }
  return rows;
}

interface Located {
  readonly appointment: Appointment;
  readonly assignment: Assignment;
}

/**
 * The appointment and its assignment, when the caller owns the technician row of that assignment
 * AND the assignment is live. An unknown appointment, a colleague's, another company's, a user who is
 * no technician and the displaced technician of an ended assignment all answer the one
 * `FULFILLMENT_ACTOR_NOT_PERMITTED` (no existence oracle; the access-after period is undecided).
 */
async function locateForAssignee(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  userId: string,
  appointmentId: string,
): Promise<Located> {
  const appointment = await runtime.appointments.loadAppointment(
    tx,
    readId(appointmentId, 'appointmentId'),
  );
  const assignment =
    appointment === undefined
      ? undefined
      : await runtime.assignments.loadAssignment(tx, appointment.assignmentId);
  // the identity read runs for every caller, so an unknown id costs what a foreign one costs
  await requireOwnTechnician(
    runtime,
    readId(userId, 'userId'),
    assignment?.endedAt === null ? assignment.technicianId : undefined,
  );
  if (appointment === undefined || assignment === undefined) throw actorNotPermitted();
  return { appointment, assignment };
}

/** The technician row of the caller's own LIVE appointment, for the route's organization (proven first). */
export async function appointmentAssignee(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  userId: string,
  appointmentId: string,
): Promise<string> {
  return (await locateForAssignee(runtime, tx, userId, appointmentId)).assignment.technicianId;
}

async function requestOfVisit(runtime: FulfillmentRuntime, tx: Transaction, id: string) {
  const request = await runtime.requests.loadServiceRequest(tx, id);
  if (request === undefined) throw actorNotPermitted();
  return request;
}

/**
 * `GetAppointment` for the household (the route checked `service-request.read` on the property): the
 * window, state and version, and what THIS viewer may do now in the homeowner's shape (FIX-HO-009
 * H-3). Only the requester can be a party; the reasons are the command's closed list (OD-W4-10 open).
 * No technician, address or position is returned.
 */
export async function getAppointment(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  appointmentId: string,
  viewer: HomeownerAppointmentViewer,
): Promise<HomeownerAppointmentDto> {
  const appointment = await runtime.appointments.loadAppointment(
    tx,
    readId(appointmentId, 'appointmentId'),
  );
  if (appointment === undefined) throw actorNotPermitted();
  const request = await requestOfVisit(runtime, tx, appointment.serviceRequestId);
  const assignment = await runtime.assignments.loadAssignment(tx, appointment.assignmentId);
  if (assignment === undefined) throw actorNotPermitted();
  const allowed = await visitAllowance(
    runtime,
    tx,
    { appointment, request, assignment },
    {
      side: 'HOMEOWNER',
      isParty: request.requesterUserId === readId(viewer.userId, 'userId'),
      permitted: viewer.permitted,
    },
  );
  return toHomeownerAppointmentDto(appointment, {
    reschedule: { windows: allowed.includes('RESCHEDULE') ? NO_REPLACEMENT_WINDOWS : [] },
    cancel: { reason_codes: allowed.includes('CANCEL') ? [...CANCEL_REASONS_PROVISIONAL] : [] },
  });
}

/**
 * `GetAppointment` for the assigned technician (FIX-FUL-007 D-5; closes FIX-TECH-004 H4): the caller's
 * own appointment of a LIVE assignment, with the server's words for what the caller may do now.
 */
export async function getTechnicianAppointment(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  userId: string,
  appointmentId: string,
  permitted: ReadonlySet<VisitAction>,
): Promise<TechnicianAppointmentDto> {
  const { appointment, assignment } = await locateForAssignee(runtime, tx, userId, appointmentId);
  const request = await requestOfVisit(runtime, tx, appointment.serviceRequestId);
  const allowed = await visitAllowance(
    runtime,
    tx,
    { appointment, request, assignment },
    { side: 'TECHNICIAN', isParty: true, permitted },
  );
  return toTechnicianAppointmentDto(appointment, allowed);
}

/**
 * `ListMyAppointments`: the caller's own appointments of live assignments, soonest first, in the
 * organizations the caller is authorised in (D-8), each with the server's words.
 */
export async function listMyAppointments(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  rows: TechnicianRows,
): Promise<readonly TechnicianAppointmentDto[]> {
  if (rows.size === 0) return Object.freeze([]);
  const list = await runtime.appointments.listAppointmentsForTechnician(
    tx,
    [...rows.keys()],
    LIST_LIMIT,
  );
  const views: TechnicianAppointmentDto[] = [];
  for (const appointment of list) {
    const assignment = await runtime.assignments.loadAssignment(tx, appointment.assignmentId);
    if (assignment === undefined) continue;
    const request = await requestOfVisit(runtime, tx, appointment.serviceRequestId);
    const allowed = await visitAllowance(
      runtime,
      tx,
      { appointment, request, assignment },
      {
        side: 'TECHNICIAN',
        isParty: true,
        permitted: rows.get(assignment.technicianId) ?? NO_ACTIONS,
      },
    );
    views.push(toTechnicianAppointmentDto(appointment, allowed));
  }
  return Object.freeze(views);
}

export interface AssignmentPage {
  readonly limit: number;
  /** The `next_after` of the previous page. */
  readonly after?: string;
}

export interface TechnicianAssignmentListDto {
  readonly assignments: readonly TechnicianAssignmentListItemDto[];
  /** The last item's id when the page is full, else `null`. */
  readonly next_after: string | null;
}

/**
 * `ListMyAssignments` (FIX-FUL-007 D-7; gap G-6): every LIVE assignment of the caller's technician rows
 * in the organizations the caller is authorised in, offer-born and staff-assigned alike, oldest first,
 * one keyset page bounded in SQL. Area level only (OD-W4-09): trade, ZIP, service region and the
 * homeowner's windows, plus the request's current appointment id.
 */
export async function listMyAssignments(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  rows: TechnicianRows,
  page: AssignmentPage,
): Promise<TechnicianAssignmentListDto> {
  if (!Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > LIST_LIMIT) {
    throw requestInvalid(['limit']);
  }
  const after = page.after === undefined ? undefined : readId(page.after, 'after');
  if (rows.size === 0) return Object.freeze({ assignments: Object.freeze([]), next_after: null });
  const list = await runtime.assignments.listLiveAssignmentsForTechnicians(
    tx,
    [...rows.keys()],
    page.limit,
    after,
  );
  const items: TechnicianAssignmentListItemDto[] = [];
  for (const assignment of list) {
    const view = await technicianAssignmentView(runtime, tx, assignment);
    items.push(
      Object.freeze({
        ...view,
        current_appointment_id: await runtime.appointments.currentAppointmentIdOfRequest(
          tx,
          assignment.serviceRequestId,
        ),
      }),
    );
  }
  return Object.freeze({
    assignments: Object.freeze(items),
    next_after: list.length === page.limit ? (list.at(-1)?.id ?? null) : null,
  });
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
