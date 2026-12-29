import type { Transaction } from '@fixora/platform-database';

import type {
  AppointmentState,
  AssignmentEndReason,
  DispatchMode,
  EligibilityResult,
  JobOfferState,
  LocationRetentionClass,
  OperationAggregate,
  RecordableEndReason,
  ServiceRequestState,
} from '../value-objects/vocabulary.js';

/**
 * The aggregates and repository interfaces of Marketplace Fulfillment (FIX-FUL-001 decisions D-1,
 * D-15, D-16). Domain-private: `contracts/public.ts` exports identifiers and DTO types only. Every
 * repository method takes the caller's `Transaction` and opens none; a call outside one is a
 * `TypeError`. The repositories write no audit row and no event, and decide no state move: commands
 * do (FIX-FUL-002, FIX-FUL-003, FIX-FUL-004). A save is a compare-and-set on `version`.
 *
 * Ids of other domains (user, property, diagnostic case, service region, technician, override) are
 * opaque lower-case uuids: no repository reads another schema.
 */

// service request aggregate ---------------------------------------------------------------------

export interface ServiceRequest {
  readonly id: string;
  readonly state: ServiceRequestState;
  readonly stateChangedAt: Date;
  readonly requestedAt: Date;
  readonly requesterUserId: string;
  readonly propertyId: string;
  readonly diagnosticCaseId: string;
  readonly tradeCode: string;
  readonly serviceRegionId: string | null;
  readonly postalCode: string | null;
  /** The PE-3 policy subject path the booking was evaluated under; `null` fails closed (F1). */
  readonly geographyScope: Readonly<Record<string, unknown>> | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewServiceRequest {
  readonly id?: string;
  readonly requestedAt: Date;
  readonly requesterUserId: string;
  readonly propertyId: string;
  readonly diagnosticCaseId: string;
  readonly tradeCode: string;
  /** At least one of `serviceRegionId` and `postalCode` (area level only, OD-W4-09). */
  readonly serviceRegionId?: string | null;
  readonly postalCode?: string | null;
  /** The policy scope of the booking, fixed with the request and reused by every later evaluation. */
  readonly geographyScope?: Readonly<Record<string, unknown>> | null;
}

/** A save compares `version` and bumps it. Only the state moves; what the request is about is fixed. */
export interface ServiceRequestChange {
  readonly id: string;
  readonly state: ServiceRequestState;
  readonly version: number;
}

export interface ServiceRequestRepository {
  createServiceRequest(tx: Transaction, input: NewServiceRequest): Promise<ServiceRequest>;
  loadServiceRequest(tx: Transaction, id: string): Promise<ServiceRequest | undefined>;
  /** FIX-FUL-007 M3: several requests in one statement, by id (an unknown id is absent). */
  loadServiceRequests(
    tx: Transaction,
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, ServiceRequest>>;
  saveServiceRequest(tx: Transaction, next: ServiceRequestChange): Promise<ServiceRequest>;
  /** The requester's own requests, newest first (FIX-FUL-002 `ListMyServiceRequests`). */
  listServiceRequestsForRequester(
    tx: Transaction,
    requesterUserId: string,
    limit: number,
  ): Promise<readonly ServiceRequest[]>;
  /**
   * FIX-FUL-006 plan D-8: the requester's own requests booked from one diagnostic case, newest first
   * (D-9 of founder round 20: the homeowner sees the requests a result already has).
   */
  listServiceRequestsForCase(
    tx: Transaction,
    diagnosticCaseId: string,
    propertyId: string,
    requesterUserId: string,
    limit: number,
  ): Promise<readonly ServiceRequest[]>;
  /**
   * Takes the booking lock of one diagnostic case for the rest of the transaction: of two bookings
   * sent at once, the second sees the request the first one made.
   */
  lockCaseBookings(tx: Transaction, diagnosticCaseId: string): Promise<void>;
  /**
   * The ids of the requester's own requests of one case that are still open, newest first: neither
   * cancelled nor unfulfilled, and no assignment of theirs ended because the work was completed.
   */
  listOpenRequestIdsForCase(
    tx: Transaction,
    diagnosticCaseId: string,
    requesterUserId: string,
  ): Promise<readonly string[]>;
  /**
   * Requests that need a person, oldest state change first: every `MANUAL_DISPATCH` request, and every
   * `OFFERING` request with no live offer. A live offer is a `CREATED` one, or an `OFFERED` one whose
   * expiry is after `now` (an expired offer no longer blocks: the request needs attention). The filter
   * is in SQL, so rows of one kind can never crowd the other out of the page.
   */
  listServiceRequestsNeedingDispatch(
    tx: Transaction,
    now: Date,
    limit: number,
  ): Promise<readonly ServiceRequest[]>;
}

/** A window in which the homeowner is available for a request (OD-W4-04 A): written once. */
export interface AvailabilityWindowRecord {
  readonly id: string;
  readonly serviceRequestId: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export interface RequestAvailabilityRepository {
  /** Records the windows of a request, once, in the request's own transaction. */
  addWindows(
    tx: Transaction,
    serviceRequestId: string,
    windows: readonly { readonly startsAt: Date; readonly endsAt: Date }[],
  ): Promise<readonly AvailabilityWindowRecord[]>;
  listWindows(
    tx: Transaction,
    serviceRequestId: string,
  ): Promise<readonly AvailabilityWindowRecord[]>;
  /** FIX-FUL-007 M3: the windows of several requests in one statement, by request id. */
  listWindowsForRequests(
    tx: Transaction,
    serviceRequestIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly AvailabilityWindowRecord[]>>;
}

export interface MatchCandidate {
  readonly id: string;
  readonly serviceRequestId: string;
  readonly technicianId: string;
  readonly eligibilityResult: EligibilityResult;
  readonly eligibilityEvaluatedAt: Date;
  readonly overrideId: string | null;
  readonly rank: number | null;
  /** Null while the admission is current; written once (decision D-3). */
  readonly withdrawnAt: Date | null;
  readonly createdAt: Date;
}

export interface NewMatchCandidate {
  readonly technicianId: string;
  readonly eligibilityResult: EligibilityResult;
  readonly eligibilityEvaluatedAt: Date;
  /** Required for `OVERRIDDEN`, forbidden for `ELIGIBLE` (invariant 6). */
  readonly overrideId?: string | null;
  readonly rank?: number | null;
}

export interface MatchCandidateRepository {
  /**
   * Admits candidates to a request under the request version the caller read: the version is
   * compared and bumped (so two commands cannot silently both add), then the rows are inserted.
   * Candidates are append only. Returns the new request version.
   */
  addCandidates(
    tx: Transaction,
    serviceRequestId: string,
    expectedVersion: number,
    candidates: readonly NewMatchCandidate[],
  ): Promise<number>;
  /** Every admission of the request, withdrawn ones included, in rank then admission order. */
  listCandidates(tx: Transaction, serviceRequestId: string): Promise<readonly MatchCandidate[]>;
  loadCandidate(tx: Transaction, id: string): Promise<MatchCandidate | undefined>;
  /**
   * Withdraws an admission, once: the database refuses any later change to it. The technician can
   * then be admitted again as a new row. `FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND` for an unknown id.
   */
  withdrawCandidate(tx: Transaction, id: string, withdrawnAt: Date): Promise<MatchCandidate>;
}

export interface DispatchAttempt {
  readonly id: string;
  readonly serviceRequestId: string;
  readonly attemptNumber: number;
  readonly mode: DispatchMode;
  readonly outcomeCode: string;
  readonly actorUserId: string | null;
  readonly attemptedAt: Date;
  readonly createdAt: Date;
}

export interface NewDispatchAttempt {
  readonly serviceRequestId: string;
  readonly mode: DispatchMode;
  readonly outcomeCode: string;
  /** Required for `MANUAL`, forbidden for `AUTOMATED`. */
  readonly actorUserId?: string | null;
  readonly attemptedAt: Date;
}

export interface DispatchAttemptRepository {
  /** Appends the next numbered attempt; two concurrent appends cannot both take one number. */
  appendAttempt(tx: Transaction, input: NewDispatchAttempt): Promise<DispatchAttempt>;
  listAttempts(tx: Transaction, serviceRequestId: string): Promise<readonly DispatchAttempt[]>;
}

export interface FulfillmentDecision {
  readonly id: string;
  readonly serviceRequestId: string;
  readonly technicianId: string | null;
  readonly policyName: string | null;
  readonly policyVersion: number | null;
  readonly decisionCode: string;
  readonly reasonCodes: readonly string[];
  readonly evaluatedAt: Date;
  readonly createdAt: Date;
}

export interface NewFulfillmentDecision {
  readonly serviceRequestId: string;
  readonly technicianId?: string | null;
  /** Both or neither: a decision made with no active policy names none (OD-W4-02). */
  readonly policyName?: string | null;
  readonly policyVersion?: number | null;
  readonly decisionCode: string;
  readonly reasonCodes: readonly string[];
  readonly evaluatedAt: Date;
}

export interface FulfillmentDecisionRepository {
  appendDecision(tx: Transaction, input: NewFulfillmentDecision): Promise<FulfillmentDecision>;
  listDecisions(tx: Transaction, serviceRequestId: string): Promise<readonly FulfillmentDecision[]>;
}

// job offer aggregate ---------------------------------------------------------------------------

export interface JobOffer {
  readonly id: string;
  readonly matchCandidateId: string;
  readonly serviceRequestId: string;
  readonly technicianId: string;
  readonly state: JobOfferState;
  readonly stateChangedAt: Date;
  readonly offeredAt: Date | null;
  readonly expiresAt: Date | null;
  readonly respondedAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/**
 * An offer is made under an admission (invariant 1): request and technician are those of the
 * candidate, and the database holds them equal. Whether an offer may proceed against a withdrawn
 * admission is FIX-FUL-003's.
 */
export interface NewJobOffer {
  readonly id?: string;
  readonly matchCandidateId: string;
}

/** A save compares `version` and bumps it. The times are set once; the database fixes them after. */
export interface JobOfferChange {
  readonly id: string;
  readonly state: JobOfferState;
  readonly offeredAt?: Date | null;
  readonly expiresAt?: Date | null;
  readonly respondedAt?: Date | null;
  readonly version: number;
}

export interface JobOfferRepository {
  createJobOffer(tx: Transaction, input: NewJobOffer): Promise<JobOffer>;
  loadJobOffer(tx: Transaction, id: string): Promise<JobOffer | undefined>;
  saveJobOffer(tx: Transaction, next: JobOfferChange): Promise<JobOffer>;
  listOffersForRequest(tx: Transaction, serviceRequestId: string): Promise<readonly JobOffer[]>;
  /** The latest `offered_at` per technician, for the rotation tie-break; absent means never offered. */
  lastOfferedAt(
    tx: Transaction,
    technicianIds: readonly string[],
  ): Promise<ReadonlyMap<string, Date>>;
  /**
   * The offers of any of the technician rows in the given states, soonest expiry first. With `liveAt`,
   * an offer whose expiry is not after it is excluded IN SQL, before the limit, so expired but
   * unclosed offers never crowd live ones off the page.
   */
  listOffersForTechnician(
    tx: Transaction,
    technicianIds: readonly string[],
    states: readonly JobOfferState[],
    limit: number,
    liveAt?: Date,
  ): Promise<readonly JobOffer[]>;
}

// assignment aggregate --------------------------------------------------------------------------

export interface Assignment {
  readonly id: string;
  readonly matchCandidateId: string;
  readonly serviceRequestId: string;
  readonly technicianId: string;
  readonly jobOfferId: string | null;
  readonly assignedAt: Date;
  readonly endedAt: Date | null;
  /** Why it ended (FIX-FUL-008 D-9); `null` while live. */
  readonly endReason: AssignmentEndReason | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewAssignment {
  readonly id?: string;
  /** The admission the technician is assigned under; request and technician are its own. */
  readonly matchCandidateId: string;
  /** Null for a manual dispatch that made no offer (invariant 6). */
  readonly jobOfferId?: string | null;
  readonly assignedAt: Date;
}

/** FIX-CON-009: the assignment counts of a set of technician rows. */
export interface AssignmentCounts {
  readonly live: number;
  readonly ended: Readonly<Record<AssignmentEndReason, number>>;
}

export interface AssignmentRepository {
  /** A second active assignment for the request is `FULFILLMENT_WRITE_CONFLICT` (invariant 2). */
  createAssignment(tx: Transaction, input: NewAssignment): Promise<Assignment>;
  loadAssignment(tx: Transaction, id: string): Promise<Assignment | undefined>;
  loadActiveAssignment(tx: Transaction, serviceRequestId: string): Promise<Assignment | undefined>;
  /**
   * The technicians whose latest assignment to the request was ended by a staff takeover. One who was
   * assigned again since is not among them, under whichever admission.
   */
  listTechniciansTakenOff(tx: Transaction, serviceRequestId: string): Promise<ReadonlySet<string>>;
  /** FIX-FUL-007 M3: several assignments in one statement, by id. */
  loadAssignments(
    tx: Transaction,
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, Assignment>>;
  /**
   * The LIVE assignments of the given technician rows, oldest first by (`assigned_at`, `id`), one
   * keyset page (FIX-FUL-007 `ListMyAssignments`): offer-born and staff-assigned alike. `afterId` is
   * looked up among the same technician rows, so another technician's id yields an empty page.
   */
  listLiveAssignmentsForTechnicians(
    tx: Transaction,
    technicianIds: readonly string[],
    limit: number,
    afterId?: string,
  ): Promise<readonly Assignment[]>;
  /**
   * FIX-CON-009 (plan D-1): how many assignments of the given technician rows are live, and how many
   * ended by each reason (an ended row with no stored reason counts as `UNRECORDED`). Counts only.
   */
  countAssignmentsOfTechnicians(
    tx: Transaction,
    technicianIds: readonly string[],
  ): Promise<AssignmentCounts>;
  /** FIX-FUL-008: the request's most recently ended assignment, for the takeover's event. */
  loadLastEndedAssignment(
    tx: Transaction,
    serviceRequestId: string,
  ): Promise<Assignment | undefined>;
  /** Ends the assignment under the version the caller read, with its reason; an ended one stays ended. */
  endAssignment(
    tx: Transaction,
    next: {
      readonly id: string;
      readonly endedAt: Date;
      readonly version: number;
      readonly reason: RecordableEndReason;
    },
  ): Promise<Assignment>;
}

// appointment aggregate -------------------------------------------------------------------------

export interface Appointment {
  readonly id: string;
  readonly serviceRequestId: string;
  readonly assignmentId: string;
  /** The assignment's technician, fixed at insert and held equal to it by the database (0047). */
  readonly technicianId: string;
  readonly state: AppointmentState;
  readonly stateChangedAt: Date;
  readonly windowStartsAt: Date | null;
  readonly windowEndsAt: Date | null;
  readonly enRouteAt: Date | null;
  readonly arrivedAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewAppointment {
  readonly id?: string;
  readonly serviceRequestId: string;
  readonly assignmentId: string;
}

/** A save compares `version` and bumps it. */
export interface AppointmentChange {
  readonly id: string;
  readonly state: AppointmentState;
  readonly windowStartsAt?: Date | null;
  readonly windowEndsAt?: Date | null;
  readonly enRouteAt?: Date | null;
  readonly arrivedAt?: Date | null;
  readonly cancelledAt?: Date | null;
  readonly version: number;
}

export interface AppointmentRepository {
  createAppointment(tx: Transaction, input: NewAppointment): Promise<Appointment>;
  loadAppointment(tx: Transaction, id: string): Promise<Appointment | undefined>;
  saveAppointment(tx: Transaction, next: AppointmentChange): Promise<Appointment>;
  listAppointmentsForRequest(
    tx: Transaction,
    serviceRequestId: string,
  ): Promise<readonly Appointment[]>;
  /**
   * The windows of the technicians' live appointments (`SCHEDULED`, `CONFIRMED`, `EN_ROUTE`,
   * `ARRIVED`), across requests, for the ranking and the overlap check. A technician is the
   * technician of the appointment's assignment.
   */
  liveWindowsForTechnicians(
    tx: Transaction,
    technicianIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly { readonly startsAt: Date; readonly endsAt: Date }[]>>;
  /** The technician's live appointments across requests, in id order (the overlap pre-check). */
  listLiveAppointmentsForTechnician(
    tx: Transaction,
    technicianId: string,
  ): Promise<readonly Appointment[]>;
  /**
   * A technician's appointments, soonest window first, unscheduled last (FIX-FUL-002
   * `ListMyAppointments`); only those of a LIVE assignment (FIX-FUL-007 D-8).
   */
  listAppointmentsForTechnician(
    tx: Transaction,
    technicianIds: readonly string[],
    limit: number,
  ): Promise<readonly Appointment[]>;
  /**
   * The id of the request's current appointment (FIX-FUL-007 D-6): the latest row that was not
   * replaced by a reschedule, `null` when the request has none.
   */
  currentAppointmentIdOfRequest(tx: Transaction, serviceRequestId: string): Promise<string | null>;
  /** FIX-FUL-007 m3: every appointment of the given assignments, oldest first per assignment. */
  listAppointmentsForAssignments(
    tx: Transaction,
    assignmentIds: readonly string[],
  ): Promise<readonly Appointment[]>;
  /**
   * Takes the technician-calendar advisory lock for the rest of the transaction (plan section 5.2:
   * after the request row, before any offer, admission, assignment or appointment). Two commands that
   * book the same technician serialise on it; the exclusion constraint is the backstop.
   */
  lockTechnicianCalendar(tx: Transaction, technicianId: string): Promise<void>;
}

/** Which side of an appointment asked for a reschedule (0047): counted per request and side. */
export const RESCHEDULE_SIDES = Object.freeze(['HOMEOWNER', 'TECHNICIAN', 'OPERATIONS'] as const);
export type RescheduleSide = (typeof RESCHEDULE_SIDES)[number];

export interface NewReschedule {
  readonly serviceRequestId: string;
  readonly supersededAppointmentId: string;
  readonly replacementAppointmentId: string;
  readonly side: RescheduleSide;
  readonly actorUserId: string;
  readonly requestedAt: Date;
}

export interface AppointmentRescheduleRepository {
  /** Appends the record (append only); one per superseded appointment. */
  recordReschedule(tx: Transaction, input: NewReschedule): Promise<void>;
  /** The replacement a superseded appointment was retired for, with the side that asked, if any. */
  replacementOf(
    tx: Transaction,
    supersededAppointmentId: string,
  ): Promise<{ readonly appointmentId: string; readonly side: RescheduleSide } | undefined>;
  /** How many times this side has rescheduled this request. */
  countBySide(tx: Transaction, serviceRequestId: string, side: RescheduleSide): Promise<number>;
}

// ephemeral projections -------------------------------------------------------------------------

/** Ephemeral projection data, never identity truth (invariant 5). Nothing writes it until OD-W4-05. */
export interface TechnicianOperationalLocation {
  readonly id: string;
  readonly technicianId: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly observedAt: Date;
  readonly expiresAt: Date;
  readonly retentionClass: LocationRetentionClass;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewOperationalLocation {
  readonly technicianId: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly observedAt: Date;
  readonly expiresAt: Date;
}

export interface OperationalLocationRepository {
  /** Replaces the technician's one current position. */
  upsertLocation(
    tx: Transaction,
    input: NewOperationalLocation,
  ): Promise<TechnicianOperationalLocation>;
  loadLocation(
    tx: Transaction,
    technicianId: string,
  ): Promise<TechnicianOperationalLocation | undefined>;
  /** Deletes up to `limit` positions that expired at or before `asOf`; returns how many. */
  deleteExpiredLocations(tx: Transaction, asOf: Date, limit: number): Promise<number>;
}

export interface EtaRecord {
  readonly id: string;
  readonly serviceRequestId: string;
  readonly appointmentId: string;
  readonly expectedArrivalAt: Date;
  readonly sourceCode: string;
  readonly computedAt: Date;
  readonly createdAt: Date;
}

export interface NewEtaRecord {
  readonly serviceRequestId: string;
  readonly appointmentId: string;
  readonly expectedArrivalAt: Date;
  readonly sourceCode: string;
  readonly computedAt: Date;
}

export interface EtaRecordRepository {
  /** Appends a record; a recalculation adds a row and never edits one. */
  appendEta(tx: Transaction, input: NewEtaRecord): Promise<EtaRecord>;
  latestEta(tx: Transaction, appointmentId: string): Promise<EtaRecord | undefined>;
}

// idempotency key -------------------------------------------------------------------------------

export interface OperationRepository {
  /** Records an operation id against an aggregate; `recorded` is false when it already existed. */
  recordOperation(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
    command: string,
  ): Promise<{ readonly recorded: boolean }>;
  /** The command an earlier operation with this id ran, if any. */
  commandOf(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
  ): Promise<string | undefined>;
}
