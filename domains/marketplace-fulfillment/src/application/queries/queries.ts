import type { Transaction } from '@fixora/platform-database';
import { regionZoneOf } from '../commands/region-zone.js';
import { AppError, isAppError } from '@fixora/platform-errors';

import {
  type HomeownerAppointmentDto,
  type HomeownerServiceRequestDto,
  type ServiceRequestDto,
  type TechnicianAppointmentDto,
  type TechnicianAssignmentDto,
  type TechnicianAssignmentListItemDto,
  type TechnicianOfferDto,
  type TechnicianScheduleFactsDto,
  toHomeownerAppointmentDto,
  toHomeownerServiceRequestDto,
  toServiceRequestDto,
  toTechnicianAppointmentDto,
  toTechnicianAssignmentDto,
  toTechnicianOfferDto,
} from '../../domain/aggregates/dto.js';
import type {
  Appointment,
  Assignment,
  FulfillmentDecision,
  ServiceRequest,
} from '../../domain/aggregates/model.js';
import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import {
  isLiveAppointment,
  openAppointment,
} from '../../domain/state-machines/appointment-operations.js';
import {
  type AssigneeStanding,
  type VisitAction,
  assigneeMayAct,
} from '../../domain/state-machines/visit-allowance.js';
import { APPOINTMENT_MACHINE } from '../../domain/state-machines/transitions.js';
import { isTimeZone } from '../../domain/state-machines/booking-blocks.js';
import {
  type HomeownerWish,
  contactStanding,
  questionsOf,
} from '../../domain/value-objects/homeowner-contact.js';
import { STAFF_CLOSE_REASONS } from '../../domain/value-objects/staff-reasons.js';
import type { AssignmentWork } from '../../domain/value-objects/visit-work.js';
import type { JobOfferState, ServiceRequestState } from '../../domain/value-objects/vocabulary.js';
import { ASSIGNED_TECHNICIAN_UNAVAILABLE } from '../../domain/value-objects/decisions.js';
import {
  type HomeownerContactDto,
  homeownerContacts,
} from '../commands/close-before-work-commands.js';
import {
  type HomeownerQuestionDto,
  openQuestion,
  lastQuestionOf,
} from '../commands/homeowner-question-commands.js';
import { technicianAssignmentView, technicianOfferView } from '../commands/offer-commands.js';
import { requireNoWork } from '../commands/no-work-started.js';
import { CANCEL_REASONS_PROVISIONAL, homeownerCancellation } from '../commands/request-commands.js';
import type { FulfillmentRuntime } from '../commands/runtime.js';
import {
  actorNotPermitted,
  readId,
  requestInvalid,
  requireOwnTechnician,
  technicianIdsOf,
} from '../commands/runtime.js';
import type { RegionTimeZonePort } from '../ports/region-time-zone.js';
import {
  type ScheduleFactsInput,
  arrivalMinutesByRequest,
  timeZonesByRegion,
} from './technician-schedule-facts.js';
import { type LocatedVisit, type RescheduleFacts, visitAllowance } from './visit-allowance.js';

/**
 * The Part A queries (FIX-FUL-002 plan section 4): purpose-built DTOs, never rows. Authorization is
 * the route's (ADR-0011 S5): each query here assumes the caller was already permitted for the
 * resource. No query returns an address, a name, a contact or a requester, and only the household's own
 * `getServiceRequest` names the home and the diagnostic case:
 * technician-facing fields are area level only until OD-W4-09 is decided.
 */

const ASSIGNED_STATES: readonly ServiceRequestState[] = ['ASSIGNED', 'SCHEDULED'];
/** Why staff find such a job: every time the homeowner gave is over and no visit is booked. */
export const ASSIGNED_TIMES_PASSED = 'ASSIGNED_TIMES_PASSED';
/**
 * Where a request marked `JOB_FAILED` is listed for the marker: not placed, and in no other source of the
 * list. `MANUAL_DISPATCH` is always listed, and `OFFERING` whenever no offer is live.
 */
const MARKED_STATES: readonly ServiceRequestState[] = ['CREATED', 'MATCHING'];
/** The marker of a job that failed past its limit (FIX-FUL-004 review item 3). */
const JOB_FAILED_REASON_CODE = 'JOB_FAILED';

/**
 * A page bound for list queries (input hygiene, not a business value). The dispatch list of the operations
 * app says when its page is full and holds the same number (`dispatch-list.tsx`): change both.
 */
export const LIST_LIMIT = 50;

/** Where a request waits for a person: nobody has it and no visit is on it. */
const WAITING_STATES: readonly ServiceRequestState[] = ['MANUAL_DISPATCH'];

/** What both reads below ask with: the server's clock, and the same states. */
const jobsWithoutVisit = (runtime: FulfillmentRuntime) => ({
  assignedStates: ASSIGNED_STATES,
  closedVisitStates: APPOINTMENT_MACHINE.terminal,
  now: runtime.clock(),
});

/**
 * Whether no open visit and no homeowner time is left: the scheduling command then refuses every window.
 * Read when asked, so nothing is stored or cleared.
 */
const hasTimesPassed = async (
  runtime: FulfillmentRuntime,
  tx: Transaction,
  request: ServiceRequest,
): Promise<boolean> =>
  [...ASSIGNED_STATES, ...WAITING_STATES].includes(request.state) &&
  (await runtime.jobs.hasTimesPassed(tx, {
    ...jobsWithoutVisit(runtime),
    waitingStates: WAITING_STATES,
    requestId: request.id,
  }));

/**
 * `GetServiceRequest` for the household (the route checked the property grant): the request and its
 * CURRENT appointment id (FIX-FUL-007 D-6; closes FIX-HO-009 H-1), so the homeowner's card is found
 * from the request and follows a replacement made by either side. With a `viewer`, also whether THIS
 * person may cancel the whole request now (G-FUL-002-1 step 1b): only the one who made it, asked of the
 * command's own rule. The same person gets the question staff asked in the app, while it is open.
 */
export async function getServiceRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  id: string,
  viewer?: ServiceRequestViewer,
): Promise<HomeownerServiceRequestDto> {
  const found = await runtime.requests.loadServiceRequest(tx, readId(id, 'id'));
  if (found === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  return toHomeownerServiceRequestDto(
    found,
    await runtime.appointments.currentAppointmentIdOfRequest(tx, found.id),
    viewer === undefined ? undefined : await cancelReasonsFor(runtime, tx, found, viewer),
    await closedByStaff(runtime, tx, found),
    viewer !== undefined && mayEnd(found, viewer)
      ? await openQuestion(runtime, tx, found)
      : undefined,
    await hasTimesPassed(runtime, tx, found),
  );
}

/** Who may cancel the whole request, and so who may answer whether to go on with it (G-ID-009-4, A-4). */
const mayEnd = (request: ServiceRequest, viewer: ServiceRequestViewer): boolean =>
  viewer.mayCancel && request.requesterUserId === readId(viewer.userId, 'userId');

/**
 * Whether a person at Fixora closed the request, and why when it was closed before the work (Q7a). The
 * reason of an ended visit is the staff's own word and is not told.
 */
async function closedByStaff(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  request: ServiceRequest,
): Promise<{ readonly reasonCode: string | null } | undefined> {
  if (request.state !== 'CANCELLED') return undefined;
  const closing = (await runtime.decisions.listDecisions(tx, request.id)).findLast(
    (one) => one.decisionCode === 'REQUEST_CANCELLED',
  );
  if (closing?.reasonCodes.includes('CLOSED_BY_STAFF') !== true) return undefined;
  const told = STAFF_CLOSE_REASONS.find((reason) => closing.reasonCodes.includes(reason));
  return { reasonCode: told ?? null };
}

export interface ServiceRequestViewer {
  readonly userId: string;
  /** The caller holds the permission of the cancel route on this request. */
  readonly mayCancel: boolean;
  /** What Service Execution says about the work of this request, handed over by the route (ADR-0011 S4). */
  readonly readWork: () => Promise<readonly AssignmentWork[]>;
}

/**
 * The read for a viewer, with the second half of the command's rule: nothing is offered once work started
 * or when that cannot be known. The work is asked for only where cancelling is offered otherwise, and after
 * the transaction of the read, so that no connection waits for another one.
 */
export async function offerNoCancelAfterStart(
  runtime: FulfillmentRuntime,
  found: HomeownerServiceRequestDto,
  viewer: ServiceRequestViewer,
): Promise<HomeownerServiceRequestDto> {
  const reasons = found.allowed_actions?.cancel.reason_codes ?? [];
  if (reasons.length === 0) return found;
  try {
    await requireNoWork(runtime, viewer.readWork);
    return found;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return Object.freeze({ ...found, allowed_actions: { cancel: { reason_codes: [] } } });
  }
}

async function cancelReasonsFor(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  request: ServiceRequest,
  viewer: ServiceRequestViewer,
): Promise<readonly string[]> {
  if (!mayEnd(request, viewer)) return [];
  const visits = await runtime.appointments.listAppointmentsForRequest(tx, request.id);
  try {
    homeownerCancellation(request, visits);
  } catch (error) {
    if (isAppError(error)) return [];
    throw error;
  }
  return CANCEL_REASONS_PROVISIONAL;
}

export interface MatchCandidateDto {
  readonly id: string;
  readonly technician_id: string;
  readonly eligibility_result: string;
  readonly rank: number | null;
  readonly withdrawn: boolean;
  /** The technician's latest assignment to this request was ended by a staff takeover. */
  readonly assignment_ended_by_takeover: boolean;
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
  const takenOff = await runtime.assignments.listTechniciansTakenOff(tx, id);
  return Object.freeze(
    candidates.map((c) =>
      Object.freeze({
        id: c.id,
        technician_id: c.technicianId,
        eligibility_result: c.eligibilityResult,
        rank: c.rank,
        withdrawn: c.withdrawnAt !== null,
        assignment_ended_by_takeover: takenOff.has(c.technicianId),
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

/**
 * FIX-FUL-006 plan D-8 (founder round 20, D-9): the caller's OWN requests booked from one diagnostic
 * case, newest first, one page; the existing request DTO, nothing more. The route has already
 * authorised `service-request.read` on the case's property.
 */
export async function listCaseServiceRequests(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  diagnosticCaseId: string,
  propertyId: string,
  requesterUserId: string,
): Promise<readonly ServiceRequestDto[]> {
  const rows = await runtime.requests.listServiceRequestsForCase(
    tx,
    readId(diagnosticCaseId, 'diagnosticCaseId'),
    readId(propertyId, 'propertyId'),
    readId(requesterUserId, 'requesterUserId'),
    LIST_LIMIT,
  );
  return Object.freeze(rows.map(toServiceRequestDto));
}

/**
 * One request as dispatch staff read it: an entry of the open exceptions and the answer of
 * `getDispatchRequest` alike. Area level only: no address, name, contact, requester, property or case.
 */
export interface DispatchExceptionDto {
  readonly service_request_id: string;
  readonly state: ServiceRequestState;
  readonly state_changed_at: string;
  readonly trade_code: string;
  readonly postal_code: string | null;
  /** The closed reason of the latest recorded decision, or `null`. */
  readonly reason: string | null;
  /** Every time the homeowner gave is over and no visit stands, so none can be set; else absent. */
  readonly times_passed?: true;
  readonly version: number;
}

/**
 * The decisions a reason is read from. "The assigned technician is not available" is about one
 * assignment: it counts only while that assignment is live, the rule `listAssignedRequestsFlagged`
 * reads the list by. A record written while the request was being taken over says nothing any more.
 */
async function currentDecisions(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
): Promise<readonly FulfillmentDecision[]> {
  const decisions = await runtime.decisions.listDecisions(tx, requestId);
  if (!decisions.some((d) => d.decisionCode === ASSIGNED_TECHNICIAN_UNAVAILABLE)) return decisions;
  const live = await runtime.assignments.loadActiveAssignment(tx, requestId);
  return decisions.filter((d) => {
    if (d.decisionCode !== ASSIGNED_TECHNICIAN_UNAVAILABLE) return true;
    if (live === undefined) return false;
    return (
      d.technicianId === live.technicianId && d.evaluatedAt.getTime() >= live.assignedAt.getTime()
    );
  });
}

/** The one mapping of a request to the staff dispatch view, the rule for `reason` included. */
async function dispatchView(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  request: ServiceRequest,
): Promise<DispatchExceptionDto> {
  const decisions = await currentDecisions(runtime, tx, request.id);
  // the decision that sent it to a person, else the latest (equal times are possible)
  const latest =
    decisions.findLast(
      (d) =>
        d.decisionCode === 'MANUAL_DISPATCH' || d.decisionCode === ASSIGNED_TECHNICIAN_UNAVAILABLE,
    ) ?? decisions.at(-1);
  const passed = await hasTimesPassed(runtime, tx, request);
  // the reason of a job with a technician, unless its technician may not do it any more: a takeover
  // answers both. What brought a request to a person stays its reason
  const byTimes =
    passed &&
    ASSIGNED_STATES.includes(request.state) &&
    latest?.decisionCode !== ASSIGNED_TECHNICIAN_UNAVAILABLE;
  return Object.freeze({
    service_request_id: request.id,
    state: request.state,
    state_changed_at: request.stateChangedAt.toISOString(),
    trade_code: request.tradeCode,
    postal_code: request.postalCode,
    reason: byTimes
      ? ASSIGNED_TIMES_PASSED
      : latest === undefined
        ? null
        : (latest.reasonCodes[0] ?? latest.decisionCode),
    ...(passed ? { times_passed: true as const } : {}),
    version: request.version,
  });
}

/**
 * `ListOpenDispatchExceptions` (the read the audited script of OD-W4-01 uses): requests that
 * automation could not place, oldest first, at most `LIST_LIMIT`. One a job gave up on in `CREATED` has
 * its place before the others: it is in no job, so this page is all that shows it. One that is here only
 * because its times have passed has its place after them, so that many of those hide nobody else.
 * `MANUAL_DISPATCH` requests, and `OFFERING` requests with no live offer, an expired offer counting as none (the next offer is FIX-FUL-004's `DispatchRetry`; until then the script's).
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
  const assigned = await runtime.jobs.listAssignedRequestsFlagged(tx, {
    states: ASSIGNED_STATES,
    decisionCode: ASSIGNED_TECHNICIAN_UNAVAILABLE,
    limit: LIST_LIMIT,
  });
  // a request a job failed past its limit on and could not send to a person. Read per state: the ones in
  // `CREATED` are in no job, so others must not take their place in this read either
  const marked = [];
  for (const state of MARKED_STATES) {
    marked.push(
      ...(await runtime.jobs.listRequestsWithDecision(tx, {
        states: [state],
        decisionCode: JOB_FAILED_REASON_CODE,
        limit: LIST_LIMIT,
      })),
    );
  }
  // a fourth source: a job whose technician can set no visit any more, because the homeowner's times are
  // over. No job looks at an assigned request and no event says that time went by. A request that waits
  // for a person is not asked for here: the first source lists it already
  const over = await runtime.jobs.listWithTimesPassed(tx, {
    ...jobsWithoutVisit(runtime),
    limit: LIST_LIMIT,
  });
  const onlyOver = new Set<string>();
  for (const [stubs, byTimes] of [
    [[...assigned, ...marked], false],
    [over, true],
  ] as const) {
    for (const stub of stubs) {
      const request = await runtime.requests.loadServiceRequest(tx, stub.id);
      if (request === undefined || requests.some((r) => r.id === request.id)) continue;
      requests.push(request);
      if (byTimes) onlyOver.add(request.id);
    }
  }
  const inNoJob = new Set(marked.filter((stub) => stub.state === 'CREATED').map((stub) => stub.id));
  const byAge = (a: ServiceRequest, b: ServiceRequest): number =>
    a.stateChangedAt.getTime() - b.stateChangedAt.getTime() ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  /** Whether only one of the two is in the set, and which: the one in it comes later. */
  const later = (set: ReadonlySet<string>, a: ServiceRequest, b: ServiceRequest): number =>
    Number(set.has(a.id)) - Number(set.has(b.id));
  // the page is cut after each was given its place, then shown oldest first
  const page = requests
    .sort((a, b) => later(inNoJob, b, a) || later(onlyOver, a, b) || byAge(a, b))
    .slice(0, LIST_LIMIT)
    .sort(byAge);
  const result: DispatchExceptionDto[] = [];
  for (const request of page) {
    result.push(await dispatchView(runtime, tx, request));
  }
  return Object.freeze(result);
}

/**
 * `GetDispatchRequest` (FIX-OPSW-006, closes G-OPSW-006-2): one request in any state, so a person can
 * act on one the open exceptions do not list (an `ASSIGNED` request whose technician is still active,
 * or one past the first page). It returns what the list returns, and the tries to reach the homeowner
 * (G-FUL-002-1, Q7a); it decides nothing.
 */
export interface DispatchRequestDto extends DispatchExceptionDto {
  readonly homeowner_contacts: readonly HomeownerContactDto[];
  /** What the homeowner wants, as the close reads it: a client never works it out from the tries. */
  readonly homeowner_wish: HomeownerWish;
  /** The last question asked in the app since the request last came to a person (G-ID-009-4), if any. */
  readonly homeowner_question?: HomeownerQuestionDto;
}

export async function getDispatchRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  requestId: string,
): Promise<DispatchRequestDto> {
  const found = await runtime.requests.loadServiceRequest(tx, readId(requestId, 'requestId'));
  if (found === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  const attempts = await runtime.attempts.listAttempts(tx, found.id);
  const question = lastQuestionOf(found, questionsOf(attempts));
  return Object.freeze({
    ...(await dispatchView(runtime, tx, found)),
    homeowner_contacts: await homeownerContacts(runtime, tx, found.id),
    homeowner_wish: contactStanding(attempts).wish,
    ...(question === undefined ? {} : { homeowner_question: question }),
  });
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

/**
 * `ListMyJobOffers`: the caller's own offers still open to them, soonest expiry first, only of the
 * technician rows whose organization authorises the caller (FIX-FUL-007 review M1: `rows`, resolved
 * by the route before this transaction opens). The requests and windows are read set-based (M3).
 */
export async function listMyJobOffers(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  rows: TechnicianRows,
): Promise<readonly TechnicianOfferDto[]> {
  if (rows.size === 0) return Object.freeze([]);
  // expired but unclosed offers are excluded in SQL, before the page limit
  const live = await runtime.offers.listOffersForTechnician(
    tx,
    [...rows.keys()],
    OPEN_OFFER_STATES,
    LIST_LIMIT,
    runtime.clock(),
  );
  const requestIds = [...new Set(live.map((o) => o.serviceRequestId))];
  const requests = await runtime.requests.loadServiceRequests(tx, requestIds);
  const windows = await runtime.availability.listWindowsForRequests(tx, requestIds);
  const views: TechnicianOfferDto[] = [];
  for (const offer of live) {
    const request = requests.get(offer.serviceRequestId);
    if (request === undefined) continue;
    views.push(toTechnicianOfferDto(offer, request, windows.get(request.id) ?? []));
  }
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
 * `proven`: the technician row the route already proved for this user in this request (review M3:
 * proved once); it is held against the live assignment read here, so an assignment that ended since
 * still refuses.
 */
async function locateForAssignee(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  userId: string,
  appointmentId: string,
  proven?: string,
): Promise<Located> {
  const appointment = await runtime.appointments.loadAppointment(
    tx,
    readId(appointmentId, 'appointmentId'),
  );
  const assignment =
    appointment === undefined
      ? undefined
      : await runtime.assignments.loadAssignment(tx, appointment.assignmentId);
  const live = assignment?.endedAt === null ? assignment.technicianId : undefined;
  if (proven === undefined) {
    // the identity read runs for every caller, so an unknown id costs what a foreign one costs
    await requireOwnTechnician(runtime, readId(userId, 'userId'), live);
  } else if (live === undefined || live !== proven) {
    throw actorNotPermitted();
  }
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

/** The household's visit, gathered in the read transaction (3 statements). */
export async function gatherHomeownerVisit(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  appointmentId: string,
): Promise<LocatedVisit> {
  const appointment = await runtime.appointments.loadAppointment(
    tx,
    readId(appointmentId, 'appointmentId'),
  );
  if (appointment === undefined) throw actorNotPermitted();
  const request = await requestOfVisit(runtime, tx, appointment.serviceRequestId);
  const assignment = await runtime.assignments.loadAssignment(tx, appointment.assignmentId);
  if (assignment === undefined) throw actorNotPermitted();
  return { appointment, request, assignment };
}

/**
 * `GetAppointment` for the household (the route checked `service-request.read` on the property): the
 * window, state and version, and what THIS viewer may do now in the homeowner's shape (FIX-HO-009
 * H-3). Only the requester can be a party; the reasons are the command's closed list (OD-W4-10 open).
 * No outside read is made: the homeowner side is never previewed (OD-FUL-007-01).
 */
export async function homeownerAppointmentView(
  runtime: FulfillmentRuntime,
  visit: LocatedVisit,
  viewer: HomeownerAppointmentViewer,
): Promise<HomeownerAppointmentDto> {
  const allowed = await visitAllowance(runtime, visit, {
    side: 'HOMEOWNER',
    isParty: visit.request.requesterUserId === readId(viewer.userId, 'userId'),
    permitted: viewer.permitted,
  });
  // FIX-FUL-006 review m7: the zone the household's times are shown in, from the one zone source
  const zone = await regionZoneOf(runtime, visit.request.serviceRegionId);
  return toHomeownerAppointmentDto(
    visit.appointment,
    {
      reschedule: { windows: allowed.includes('RESCHEDULE') ? NO_REPLACEMENT_WINDOWS : [] },
      cancel: { reason_codes: allowed.includes('CANCEL') ? [...CANCEL_REASONS_PROVISIONAL] : [] },
    },
    zone.kind === 'ZONE' ? zone.zone : null,
  );
}

export interface TechnicianVisit {
  readonly visit: LocatedVisit;
  readonly reschedule: RescheduleFacts;
}

/**
 * The assignee's visit and the facts its reschedule reads, gathered in the read transaction (6
 * statements, plus one identity read when `proven` is absent). Nothing outside Fulfillment is asked
 * here: the policy, the pool and the clock are asked after the transaction closed (review M3).
 */
export async function gatherTechnicianVisit(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  userId: string,
  appointmentId: string,
  proven?: string,
): Promise<TechnicianVisit> {
  const { appointment, assignment } = await locateForAssignee(
    runtime,
    tx,
    userId,
    appointmentId,
    proven,
  );
  const request = await requestOfVisit(runtime, tx, appointment.serviceRequestId);
  return {
    visit: { appointment, request, assignment },
    reschedule: {
      homeownerWindows: await runtime.availability.listWindows(tx, request.id),
      rescheduleCount: await runtime.reschedules.countBySide(tx, request.id, 'TECHNICIAN'),
      live: await runtime.appointments.listLiveAppointmentsForTechnician(
        tx,
        assignment.technicianId,
      ),
    },
  };
}

/**
 * `GetAppointment` for the assigned technician (FIX-FUL-007 D-5; closes FIX-TECH-004 H4): the caller's
 * own appointment of a LIVE assignment, with the server's words for what the caller may do now,
 * RESCHEDULE included (this read is its authority).
 */
export async function technicianAppointmentView(
  runtime: FulfillmentRuntime,
  gathered: TechnicianVisit,
  permitted: ReadonlySet<VisitAction>,
  standing: AssigneeStanding,
  zones?: RegionTimeZonePort,
): Promise<TechnicianAppointmentDto> {
  // FIX-TECH-020: the zone, after the transaction closed (review M3). The arrival length is not
  // stated here (review m1): no screen reads it from this read, and asking it would need a second
  // preview beside the allowance's
  const { request } = gathered.visit;
  const byRegion = await timeZonesByRegion(zones, [request.serviceRegionId]);
  const zone =
    request.serviceRegionId === null ? null : (byRegion.get(request.serviceRegionId) ?? null);
  const allowed = await visitAllowance(
    runtime,
    gathered.visit,
    { side: 'TECHNICIAN', isParty: true, permitted, standing },
    gathered.reschedule,
    isTimeZone(zone) ? zone : null,
  );
  return Object.freeze({
    ...toTechnicianAppointmentDto(gathered.visit.appointment, allowed),
    time_zone: zone,
  });
}

/**
 * `ListMyAppointments`: the caller's own appointments of live assignments, soonest first, in the
 * organizations the caller is authorised in (D-8), each with the server's CHEAP words: CANCEL and the
 * two progress marks. RESCHEDULE is never listed here (review M3): its answer needs the policy, the
 * pool and the calendar per row, so the technician's single read is its authority. Three statements
 * per page, whatever its length, and no outside read.
 */
export async function listMyAppointments(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  rows: TechnicianRows,
  /** FIX-FUL-008 GAP-1: the caller's rows in good standing, read before the transaction opened. */
  active: ReadonlySet<string>,
): Promise<readonly TechnicianAppointmentDto[]> {
  if (rows.size === 0) return Object.freeze([]);
  const list = await runtime.appointments.listAppointmentsForTechnician(
    tx,
    [...rows.keys()],
    LIST_LIMIT,
  );
  const assignments = await runtime.assignments.loadAssignments(tx, [
    ...new Set(list.map((a) => a.assignmentId)),
  ]);
  const requests = await runtime.requests.loadServiceRequests(tx, [
    ...new Set(list.map((a) => a.serviceRequestId)),
  ]);
  const views: TechnicianAppointmentDto[] = [];
  for (const appointment of list) {
    const assignment = assignments.get(appointment.assignmentId);
    const request = requests.get(appointment.serviceRequestId);
    if (assignment === undefined || request === undefined) continue;
    const allowed = await visitAllowance(
      runtime,
      { appointment, request, assignment },
      {
        side: 'TECHNICIAN',
        isParty: true,
        permitted: rows.get(assignment.technicianId) ?? NO_ACTIONS,
        standing: active.has(assignment.technicianId) ? 'ACTIVE' : 'NOT_ACTIVE',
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

/** True when the rule accepts; a stable refusal is `false`. */
function accepts(rule: () => unknown): boolean {
  try {
    rule();
    return true;
  } catch (error) {
    if (error instanceof AppError) return false;
    throw error;
  }
}

/**
 * `ListMyAssignments` (FIX-FUL-007 D-7; gap G-6): every LIVE assignment of the caller's technician rows
 * in the organizations the caller is authorised in, offer-born and staff-assigned alike, oldest first,
 * one keyset page bounded in SQL. Area level only (OD-W4-09): trade, ZIP, service region and the
 * homeowner's windows. Per item (review m3): `current_appointment_id`, the latest appointment OF THIS
 * ASSIGNMENT that is not in a terminal state (null when none), and `can_schedule`, true exactly when the
 * scheduling command's state rule (`openAppointment`: request ASSIGNED or SCHEDULED, assignment live,
 * no live appointment of the assignment) accepts; eligibility, freshness, policy and the window stay
 * the command's to judge. Five statements per page, whatever its length.
 */
/** One page of jobs as gathered in the read transaction, before the outside reads (FIX-TECH-020). */
export interface GatheredAssignments {
  readonly items: readonly Omit<
    TechnicianAssignmentListItemDto,
    keyof TechnicianScheduleFactsDto
  >[];
  readonly facts: readonly ScheduleFactsInput[];
  readonly next_after: string | null;
}

/**
 * `ListMyAssignments`, second half (FIX-TECH-020): the arrival length and the zone of every job, asked
 * AFTER the read transaction closed: one preview per distinct scope, one values read per version and
 * one zone read per page, whatever the page length.
 */
export async function listMyAssignments(
  runtime: FulfillmentRuntime,
  gathered: GatheredAssignments,
  zones?: RegionTimeZonePort,
): Promise<TechnicianAssignmentListDto> {
  const arrivals = await arrivalMinutesByRequest(runtime, gathered.facts);
  const byRegion = await timeZonesByRegion(
    zones,
    gathered.facts.map((f) => f.request.serviceRegionId),
  );
  const regionOf = new Map(gathered.facts.map((f) => [f.request.id, f.request.serviceRegionId]));
  return Object.freeze({
    assignments: Object.freeze(
      gathered.items.map((item) => {
        const region = regionOf.get(item.service_request_id) ?? null;
        return Object.freeze({
          ...item,
          arrival_window_minutes: arrivals.get(item.service_request_id) ?? null,
          time_zone: region === null ? null : (byRegion.get(region) ?? null),
        });
      }),
    ),
    next_after: gathered.next_after,
  });
}

export async function gatherMyAssignments(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  rows: TechnicianRows,
  page: AssignmentPage,
  /** FIX-FUL-008 GAP-1: the caller's rows in good standing, read before the transaction opened. */
  active: ReadonlySet<string>,
): Promise<GatheredAssignments> {
  if (!Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > LIST_LIMIT) {
    throw requestInvalid(['limit']);
  }
  const after = page.after === undefined ? undefined : readId(page.after, 'after');
  if (rows.size === 0) return Object.freeze({ items: [], facts: [], next_after: null });
  const list = await runtime.assignments.listLiveAssignmentsForTechnicians(
    tx,
    [...rows.keys()],
    page.limit,
    after,
  );
  const requestIds = [...new Set(list.map((a) => a.serviceRequestId))];
  const requests = await runtime.requests.loadServiceRequests(tx, requestIds);
  const windows = await runtime.availability.listWindowsForRequests(tx, requestIds);
  const appointments = await runtime.appointments.listAppointmentsForAssignments(
    tx,
    list.map((a) => a.id),
  );
  const items: GatheredAssignments['items'][number][] = [];
  const facts: ScheduleFactsInput[] = [];
  for (const assignment of list) {
    const request = requests.get(assignment.serviceRequestId);
    if (request === undefined) continue;
    facts.push({ request, windows: windows.get(request.id) ?? [] });
    const own = appointments.filter((a) => a.assignmentId === assignment.id);
    const current = own.filter(isLiveAppointment).at(-1);
    items.push(
      Object.freeze({
        ...toTechnicianAssignmentDto(assignment, request, windows.get(request.id) ?? []),
        current_appointment_id: current?.id ?? null,
        // GAP-1: the scheduling command refuses an assignee not in good standing (the same predicate)
        can_schedule:
          assigneeMayAct(active.has(assignment.technicianId) ? 'ACTIVE' : 'NOT_ACTIVE') &&
          accepts(() => openAppointment({ request, assignment, otherAppointments: own })),
      }),
    );
  }
  return Object.freeze({
    items: Object.freeze(items),
    facts: Object.freeze(facts),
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
