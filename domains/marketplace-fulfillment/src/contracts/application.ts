/**
 * @fixora/domain-marketplace-fulfillment/application - the composition-root entry (`./application`).
 *
 * FIX-FUL-002 Part A. The commands run in the caller's request transaction (FIX-API-003 D2), so they
 * cannot sit behind the cross-domain facade of `contracts/public.ts`: this entry is imported only by
 * the composition root and the routes of `apps/api` (`ARCH_ROUTE_SINGLE_APPLICATION`). It exports
 * the application bound to its ports, the policy definitions Trust & Risk is handed (ADR-0010
 * PE-17), the error catalogue and the permission declarations. No repository, row or SQL is exported.
 */
import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import type { SystemActorRegistry } from '@fixora/platform-events';
import { type Logger, type Telemetry, NOOP_TELEMETRY } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';
import { randomUUID } from 'node:crypto';

import type { CandidatePoolPort } from '../application/ports/candidate-pool.js';
import type { AreaTechniciansPort } from '../application/ports/area-technicians.js';
import type { JobPartiesPort } from '../application/ports/job-parties.js';
import type { RegionTimeZonePort } from '../application/ports/region-time-zone.js';
import type { ServiceAddressPort } from '../application/ports/service-address.js';
import {
  type CustomerDisclosureDto,
  type CustomerDisclosureInput,
  type CustomerDisclosureUnavailable,
  discloseCustomer,
} from '../application/queries/customer-disclosure.js';
import type { FulfillmentPolicyPort } from '../application/ports/policy.js';
import type { TechnicianIdentityPort } from '../application/ports/technician-identity.js';
import type { TransitionSink } from '../application/ports/transition-sink.js';
import { createOutboxTransitionSink } from '../application/commands/outbox-sink.js';
import type { EventConsumer } from '@fixora/platform-idempotency';
import type { ScheduledJob } from '@fixora/platform-scheduler';
import { createFulfillmentConsumers } from '../application/commands/consumers.js';
import { UNFULFILLED_AFTER } from '../application/commands/deferred.js';
import {
  type FulfillmentJobSettings,
  type MatchingMode,
  type RetrySettings,
  type UnfulfilledThreshold,
  createDispatchRetry,
  createExpireJobOffers,
  createMatchServiceRequest,
  createUnfulfilledRequestEscalation,
} from '../application/commands/jobs.js';
import type { FulfillmentJobRuntime } from '../application/commands/job-runtime.js';
import { jobRepository } from '../infrastructure/repositories/job-repository.js';
import {
  type AppointmentCommandInput,
  type CancelAppointmentInput,
  type RescheduleAppointmentInput,
  type ScheduleAppointmentInput,
  type UpdateOperationalLocationInput,
  cancelAppointment,
  confirmAppointment,
  markTechnicianArrived,
  markTechnicianEnRoute,
  rescheduleAppointment,
  scheduleAppointment,
  updateOperationalLocation,
} from '../application/commands/appointment-commands.js';
import {
  type AssignTechnicianInput,
  assignTechnician,
} from '../application/commands/dispatch-commands.js';
import {
  type CloseBeforeWorkInput,
  type RecordHomeownerContactInput,
  closeServiceRequestBeforeWork,
  recordHomeownerContact,
} from '../application/commands/close-before-work-commands.js';
import {
  type AnswerHomeownerQuestionInput,
  type AskHomeownerInput,
  answerHomeownerQuestion,
  askHomeowner,
  openQuestion,
} from '../application/commands/homeowner-question-commands.js';
import {
  type EndVisitUnderWayInput,
  endVisitUnderWay,
} from '../application/commands/end-visit-commands.js';
import {
  type TechniciansForRequestInput,
  listTechniciansForRequest,
} from '../application/queries/technicians-for-request.js';
import {
  type VisitsForStaffInput,
  listVisitsForStaff,
} from '../application/queries/visits-for-staff.js';
import {
  type MatchingInput,
  generateMatchCandidates,
  offerJob,
} from '../application/commands/matching-commands.js';
import {
  type OfferCommandInput,
  type WithdrawJobOfferInput,
  acceptJobOffer,
  declineJobOffer,
  expireJobOffer,
  withdrawJobOffer,
} from '../application/commands/offer-commands.js';
import {
  type WithdrawAdmissionInput,
  withdrawAdmission,
} from '../application/commands/withdraw-admission.js';
import {
  type TakeOverServiceRequestInput,
  takeOverServiceRequest,
} from '../application/commands/takeover-commands.js';
import {
  type CancelServiceRequestInput,
  type CreateServiceRequestInput,
  type EscalateManualDispatchInput,
  type StartMatchingInput,
  cancelServiceRequest,
  createServiceRequest,
  escalateManualDispatch,
  startMatching,
} from '../application/commands/request-commands.js';
import {
  FULFILLMENT_COMMANDS_COUNTER,
  type FulfillmentRuntime,
  activeTechnicianIdsOf,
  standingOf,
} from '../application/commands/runtime.js';
import {
  type AssignmentPage,
  type HomeownerAppointmentViewer,
  type TechnicianRowScope,
  appointmentAssignee,
  authorisedTechnicianRows,
  gatherHomeownerVisit,
  gatherTechnicianVisit,
  getAssignment,
  getDispatchRequest,
  getJobOffer,
  getMatchCandidates,
  getServiceRequest,
  type ServiceRequestViewer,
  offerNoCancelAfterStart,
  homeownerAppointmentView,
  technicianAppointmentView,
  getTechnicianEta,
  listMyAppointments,
  gatherMyAssignments,
  listMyAssignments,
  listMyJobOffers,
  listCaseServiceRequests,
  listMyServiceRequests,
  listOpenDispatchExceptions,
} from '../application/queries/queries.js';
import {
  type BookingOfferDto,
  type BookingOfferInput,
  bookingOffer,
} from '../application/queries/booking-offer.js';
import type { VisitAction } from '../domain/state-machines/visit-allowance.js';
import { isUuid } from '../domain/value-objects/checks.js';
import type { AssignmentEndReason } from '../domain/value-objects/vocabulary.js';
import type { AssignmentCounts } from '../domain/aggregates/model.js';
import { appointmentRepository } from '../infrastructure/repositories/appointment-repository.js';
import { assignmentRepository } from '../infrastructure/repositories/assignment-repository.js';
import { dispatchAttemptRepository } from '../infrastructure/repositories/dispatch-attempt-repository.js';
import { fulfillmentDecisionRepository } from '../infrastructure/repositories/fulfillment-decision-repository.js';
import { jobOfferRepository } from '../infrastructure/repositories/job-offer-repository.js';
import { matchCandidateRepository } from '../infrastructure/repositories/match-candidate-repository.js';
import { operationRepository } from '../infrastructure/repositories/operation-repository.js';
import { appointmentRescheduleRepository } from '../infrastructure/repositories/appointment-reschedule-repository.js';
import { requestAvailabilityRepository } from '../infrastructure/repositories/request-availability-repository.js';
import { serviceRequestRepository } from '../infrastructure/repositories/service-request-repository.js';

export {
  contextSchema as eligibilityFreshnessContextSchema,
  eligibilityFreshnessPolicy,
} from '../policies/eligibility-freshness.js';
export { contextSchema as matchingContextSchema, matchingPolicy } from '../policies/matching.js';
export {
  BOOKING_BLOCKS_POLICY_NAME,
  bookingBlocksPolicy,
  contextSchema as bookingBlocksContextSchema,
} from '../policies/booking-blocks.js';
export {
  contextSchema as schedulingContextSchema,
  schedulingPolicy,
} from '../policies/scheduling.js';
export { ELIGIBILITY_FRESHNESS_POLICY_NAME } from '../policies/eligibility-freshness.js';
export {
  UNREACHED_HOMEOWNER_POLICY_NAME,
  contextSchema as unreachedHomeownerContextSchema,
  unreachedHomeownerPolicy,
} from '../policies/unreached-homeowner.js';
export { MATCHING_POLICY_NAME } from '../policies/matching.js';
// founder round 34 item 4: the approved staff reason lists, for a composition that must check a
// reason before it reaches these commands (the Operations manual-action takeover)
export {
  STAFF_DISPATCH_ESCALATION_REASONS,
  STAFF_TAKEOVER_REASONS,
} from '../domain/value-objects/staff-reasons.js';
export { SCHEDULING_POLICY_NAME } from '../policies/scheduling.js';
export { FULFILLMENT_APPLICATION_ERRORS } from '../domain/errors/fulfillment-application-errors.js';
export * from '../domain/errors/fulfillment-application-errors.js';
export { FULFILLMENT_ERRORS } from '../domain/errors/fulfillment-errors.js';
export { FULFILLMENT_RULE_ERRORS } from '../domain/errors/fulfillment-rule-errors.js';
export * from '../application/commands/permissions.js';
export {
  BOOKABLE_CASE_STATUSES,
  MAX_KNOWN_REQUESTS,
  CANCEL_REASONS_PROVISIONAL,
} from '../application/commands/request-commands.js';
export type { CommandResult, UserActor } from '../application/commands/runtime.js';
export type {
  CandidateAssessment,
  CandidatePoolPort,
  PoolRequest,
} from '../application/ports/candidate-pool.js';
export { UNAVAILABLE_CANDIDATE_POOL } from '../application/ports/candidate-pool.js';
// FIX-FUL-009 D-1: the one assembly of cross-domain eligibility, composed by both deployables
export {
  type CandidatePoolOptions,
  ELIGIBILITY_REASON_BLOCKS,
  blockOfReason,
  createCandidatePool,
} from '../application/commands/candidate-assembly.js';
export type {
  BlockState,
  EligibilitySourcesPort,
  MatchingArea,
  OutsideEligibilityInputs,
  RequirementSet,
  TechnicianMatchingFacts,
  TradeCandidateList,
} from '../application/ports/eligibility-sources.js';
export type {
  FulfillmentPolicyPort,
  PolicyDecision,
  PolicyRequest,
  PolicyValues,
} from '../application/ports/policy.js';
export {
  type SinkActor,
  type TransitionSink,
  createPendingTransitionSink,
} from '../application/ports/transition-sink.js';
export { createOutboxTransitionSink } from '../application/commands/outbox-sink.js';
export {
  FULFILLMENT_AGGREGATE_OPERATION_CLASS_ID,
  FULFILLMENT_AGGREGATE_OPERATION_RETENTION,
  createFulfillmentAggregateOperationRetention,
} from '../application/commands/retention.js';
export { ETA_SOURCE, REMINDER_LEAD, UNFULFILLED_AFTER } from '../application/commands/deferred.js';
export {
  DIAGNOSTIC_RESULT_READY_CONSUMER,
  ELIGIBILITY_BLOCK_CREATED_CONSUMER,
  FULFILLMENT_CONSUMER_NAMES,
  TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER,
  TECHNICIAN_SUSPENDED_CONSUMER,
} from '../application/commands/consumers.js';
// G-FUL-DEL-1 (reporting half): the held report in the ADR-0017 account-deletion run
export {
  ACCOUNT_ERASURE_HELD_ACTION,
  ACCOUNT_ERASURE_HELD_REPORT,
  ERASURE_HELD_REPORT_CONSUMER,
  ERASURE_HELD_REPORT_INTENT_CLAIM,
  fulfillmentHeldTables,
} from '../application/commands/erasure-held-report.js';
export type { HeldReportTable } from '../application/commands/erasure-held-report.js';
export {
  DISPATCH_RETRY_JOB_NAME,
  MATCHING_SWITCHED_OFF,
  EXPIRE_JOB_OFFERS_JOB_NAME,
  JOB_FAILED_REASON,
  MATCH_SERVICE_REQUEST_JOB_NAME,
  UNFULFILLED_REQUEST_ESCALATION_JOB_NAME,
  UNFULFILLED_THRESHOLD_REASON,
} from '../application/commands/jobs.js';
export type {
  FulfillmentJobSettings,
  MatchingMode,
  RetrySettings,
  UnfulfilledThreshold,
} from '../application/commands/jobs.js';
export { MATCHING_JOB_KEY, OFFER_EXPIRY_JOB_KEY } from '../application/commands/runtime.js';
export type {
  AssignmentPage,
  DispatchExceptionDto,
  DispatchRequestDto,
  HomeownerAppointmentViewer,
  MatchCandidateDto,
  TechnicianAssignmentListDto,
  TechnicianEtaDto,
  TechnicianRowScope,
} from '../application/queries/queries.js';
export {
  SIDE_ACTIONS,
  VISIT_ACTIONS,
  type VisitAction,
  type VisitSide,
} from '../domain/state-machines/visit-allowance.js';
export type { AreaTechniciansPort } from '../application/ports/area-technicians.js';
export type { JobPartiesPort } from '../application/ports/job-parties.js';
export type {
  EndVisitNextStep,
  EndVisitUnderWayResult,
} from '../application/commands/end-visit-commands.js';
export type {
  HomeownerContactDto,
  HomeownerContactResult,
} from '../application/commands/close-before-work-commands.js';
export type { TechniciansForRequestDto } from '../application/queries/technicians-for-request.js';
export type { VisitsForStaffDto } from '../application/queries/visits-for-staff.js';
export type { AssignmentWork, VisitWork } from '../domain/value-objects/visit-work.js';
export type { TechnicianIdentityPort } from '../application/ports/technician-identity.js';
export type { ServiceAddressPort } from '../application/ports/service-address.js';
export type { RegionTimeZonePort } from '../application/ports/region-time-zone.js';
export { UNAVAILABLE_TECHNICIAN_IDENTITY } from '../application/ports/technician-identity.js';
export type {
  AppointmentDto,
  AssignmentDto,
  HomeownerAppointmentAllowanceDto,
  HomeownerAppointmentDto,
  HomeownerServiceRequestDto,
  TechnicianAppointmentDto,
  TechnicianAssignmentDto,
  TechnicianAssignmentListItemDto,
  TechnicianOfferDto,
} from '../domain/aggregates/dto.js';
export type { PolicyPreview, PolicyPreviewRequest } from '../application/ports/policy.js';
export type {
  BookingOfferDto,
  BookingOfferInput,
  OfferedWindowDto,
} from '../application/queries/booking-offer.js';
export type { AppointmentSide } from '../application/commands/appointment-commands.js';
export type { TakeOverServiceRequestResult } from '../application/commands/takeover-commands.js';
export {
  ASSIGNMENT_END_REASONS,
  type AssignmentEndReason,
} from '../domain/value-objects/vocabulary.js';

/**
 * What a route needs about a request BEFORE its transaction opens (ADR-0011 S5: the resource a
 * permission is checked against, and the geography scope S4 passes in). Never returned to a client.
 */
export interface HomeownerQuestionFacts {
  readonly waitsFor: { readonly requesterUserId: string; readonly propertyId: string } | null;
}

export interface RequestFacts {
  readonly id: string;
  readonly propertyId: string;
  /** The diagnostic case the request was booked from; read server-side only (FIX-TECH-006), never returned. */
  readonly diagnosticCaseId: string;
  readonly requesterUserId: string;
  readonly serviceRegionId: string | null;
  readonly postalCode: string | null;
  /** The trade the request was booked for: Supply's code (C-10). */
  readonly tradeCode: string;
  /** The policy scope stored at the booking (`{ geography }`); `null` when none was stored (G-SVC-006-1). */
  readonly geographyScope: Readonly<Record<string, unknown>> | null;
}

/**
 * What Service Execution reads about an assignment (FIX-SVC-002 plan D-12; specification section 11
 * of Service Execution: "Fulfillment for assignment/appointment context"), through the port it
 * declares and the composition root implements over this lookup. Ids, an instant and a state only.
 */
export type { AssignmentCounts } from '../domain/aggregates/model.js';
export interface AssignmentContextFacts {
  readonly assignmentId: string;
  readonly serviceRequestId: string;
  readonly technicianId: string;
  /** When the assignment was made: a reassignment is an assignment made after another ended. */
  readonly assignedAt: Date;
  /** When the assignment ended; `null` while live. */
  readonly endedAt: Date | null;
  /**
   * Why it ended (FIX-FUL-008 D-9), `null` while live: `REQUEST_CANCELLED`, `STAFF_TAKEOVER` (the
   * GAP-2 takeover, the only end Service Execution's rule N supersedes on) or `UNRECORDED` (ended
   * before the reason was stored).
   */
  readonly endReason: AssignmentEndReason | null;
  /** The state of the assignment's service request, as stored. */
  readonly serviceRequestState: string;
  /**
   * The assignment's live appointment: its newest appointment that a reschedule has not retired
   * (`RESCHEDULED`), with its state as stored; `null` when it has none.
   */
  readonly liveAppointment: { readonly appointmentId: string; readonly state: string } | null;
}

/** What a route needs about an appointment BEFORE its transaction opens; never returned to a client. */
export interface AppointmentFacts {
  readonly id: string;
  readonly serviceRequestId: string;
  readonly propertyId: string;
}

export interface FulfillmentApplicationDeps {
  /** The request pool, for the route-level lookups; each read runs in its own transaction. */
  readonly database?: Pick<Database, 'transaction'>;
  /**
   * Where a refused new visit tells dispatch staff why, in a transaction of its own while the refusing
   * request transaction is still open: the DECISION pool (ADR-0011 P1), never the request pool.
   * Absent: it is logged, not recorded.
   */
  readonly refusalDatabase?: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /** Absent: every policy-gated command fails closed (no policy, nothing offered). */
  readonly policy?: FulfillmentPolicyPort;
  /** Absent: matching fails closed into manual dispatch. */
  readonly pool?: CandidatePoolPort;
  /** Absent: every technician command fails closed (the retryable port error, ADR-0011 S6). */
  readonly technicians?: TechnicianIdentityPort;
  /**
   * FIX-TECH-020, FIX-FUL-006: the zone of a service region, displayed to technicians and read by the
   * booking rule. Absent: every zone is unknown (UTC shown; no booking is offered or accepted).
   */
  readonly regionTimeZones?: RegionTimeZonePort;
  /**
   * OD-W4-09 (recommendation A): the address of a job for its assigned technician. Supplied only where
   * the switch is on. Absent: no address is read and nothing of the customer is told.
   */
  readonly serviceAddresses?: ServiceAddressPort;
  /**
   * G-FUL-002-1: who has a tie to a job, for `EndVisitUnderWay` and `ListVisitsForStaff`. Absent:
   * nobody is shown to be independent and no technician's status is known.
   */
  readonly jobParties?: JobPartiesPort;
  /** Who works in the trade and area of a request, for `ListTechniciansForRequest`. Absent: the list is unavailable. */
  readonly areaTechnicians?: AreaTechniciansPort;
  /**
   * G-FUL-002-1, Q7a: `true` where a policy version marked as a placeholder may act (every environment
   * but Production). Absent: it never does.
   */
  readonly acceptPlaceholderValues?: boolean;
  /**
   * The transactional outbox the commands append their canonical events through
   * (`createOutbox({ contracts: loadEventContracts(...) })`). Required unless a test passes its own
   * `transitions` sink: an optional outbox would let a composition drop events silently (FIX-FUL-004
   * D-17; FIX-SUP-004 D-13).
   */
  readonly outbox?: Outbox;
  /** Test-only: a sink replacing the outbox writer (a recording sink, or the pending sink). */
  readonly transitions?: TransitionSink;
  readonly clock?: () => Date;
  readonly newId?: () => string;
  /** Test-only registry replacing the registered system actors. */
  readonly systemActors?: SystemActorRegistry;
}

export interface FulfillmentApplication {
  readonly commands: {
    readonly createServiceRequest: (
      tx: Transaction,
      input: CreateServiceRequestInput,
    ) => ReturnType<typeof createServiceRequest>;
    readonly startMatching: (
      tx: Transaction,
      input: StartMatchingInput,
    ) => ReturnType<typeof startMatching>;
    readonly generateMatchCandidates: (
      tx: Transaction,
      input: MatchingInput,
    ) => ReturnType<typeof generateMatchCandidates>;
    readonly offerJob: (tx: Transaction, input: MatchingInput) => ReturnType<typeof offerJob>;
    readonly escalateManualDispatch: (
      tx: Transaction,
      input: EscalateManualDispatchInput,
    ) => ReturnType<typeof escalateManualDispatch>;
    readonly cancelServiceRequest: (
      tx: Transaction,
      input: CancelServiceRequestInput,
    ) => ReturnType<typeof cancelServiceRequest>;
    /** FIX-FUL-008 (GAP-2): the staff takeover of an assigned or scheduled request. */
    readonly takeOverServiceRequest: (
      tx: Transaction,
      input: TakeOverServiceRequestInput,
    ) => ReturnType<typeof takeOverServiceRequest>;
    /** G-FUL-002-1 step 1: staff end a visit on the way or arrived that nobody else can end. */
    readonly endVisitUnderWay: (
      tx: Transaction,
      input: EndVisitUnderWayInput,
    ) => ReturnType<typeof endVisitUnderWay>;
    /** G-FUL-002-1, Q7a: staff keep a try to reach the homeowner, and close a job before its work. */
    readonly recordHomeownerContact: (
      tx: Transaction,
      input: RecordHomeownerContactInput,
    ) => ReturnType<typeof recordHomeownerContact>;
    readonly closeServiceRequestBeforeWork: (
      tx: Transaction,
      input: CloseBeforeWorkInput,
    ) => ReturnType<typeof closeServiceRequestBeforeWork>;
    /** G-ID-009-4: staff ask in the app if Fixora should go on looking; the requester says yes. */
    readonly askHomeowner: (
      tx: Transaction,
      input: AskHomeownerInput,
    ) => ReturnType<typeof askHomeowner>;
    readonly answerHomeownerQuestion: (
      tx: Transaction,
      input: AnswerHomeownerQuestionInput,
    ) => ReturnType<typeof answerHomeownerQuestion>;
    // Part B
    readonly acceptJobOffer: (
      tx: Transaction,
      input: OfferCommandInput,
    ) => ReturnType<typeof acceptJobOffer>;
    readonly declineJobOffer: (
      tx: Transaction,
      input: OfferCommandInput,
    ) => ReturnType<typeof declineJobOffer>;
    readonly expireJobOffer: (
      tx: Transaction,
      input: OfferCommandInput,
    ) => ReturnType<typeof expireJobOffer>;
    readonly withdrawJobOffer: (
      tx: Transaction,
      input: WithdrawJobOfferInput,
    ) => ReturnType<typeof withdrawJobOffer>;
    readonly assignTechnician: (
      tx: Transaction,
      input: AssignTechnicianInput,
    ) => ReturnType<typeof assignTechnician>;
    readonly withdrawAdmission: (
      tx: Transaction,
      input: WithdrawAdmissionInput,
    ) => ReturnType<typeof withdrawAdmission>;
    readonly scheduleAppointment: (
      tx: Transaction,
      input: ScheduleAppointmentInput,
    ) => ReturnType<typeof scheduleAppointment>;
    readonly rescheduleAppointment: (
      tx: Transaction,
      input: RescheduleAppointmentInput,
    ) => ReturnType<typeof rescheduleAppointment>;
    readonly cancelAppointment: (
      tx: Transaction,
      input: CancelAppointmentInput,
    ) => ReturnType<typeof cancelAppointment>;
    readonly confirmAppointment: (
      tx: Transaction,
      input: AppointmentCommandInput,
    ) => ReturnType<typeof confirmAppointment>;
    readonly markTechnicianEnRoute: (
      tx: Transaction,
      input: AppointmentCommandInput,
    ) => ReturnType<typeof markTechnicianEnRoute>;
    readonly markTechnicianArrived: (
      tx: Transaction,
      input: AppointmentCommandInput,
    ) => ReturnType<typeof markTechnicianArrived>;
    readonly updateOperationalLocation: (
      tx: Transaction,
      input: UpdateOperationalLocationInput,
    ) => ReturnType<typeof updateOperationalLocation>;
  };
  /** Each query runs in its own transaction on the request pool (a read route opens none). */
  readonly queries: {
    readonly getServiceRequest: (
      id: string,
      viewer?: ServiceRequestViewer,
    ) => ReturnType<typeof getServiceRequest>;
    readonly getMatchCandidates: (requestId: string) => ReturnType<typeof getMatchCandidates>;
    readonly listMyServiceRequests: (userId: string) => ReturnType<typeof listMyServiceRequests>;
    /** FIX-FUL-006 D-8: the caller's own requests booked from one case (founder round 20, D-9). */
    readonly listCaseServiceRequests: (
      diagnosticCaseId: string,
      propertyId: string,
      userId: string,
    ) => ReturnType<typeof listCaseServiceRequests>;
    /**
     * FIX-FUL-006 D-5, D-6: what may be booked from a published result now, or `null`. Previews only
     * (nothing recorded) and no Fulfillment row is read: no transaction is opened.
     */
    readonly getBookingOffer: (input: BookingOfferInput) => Promise<BookingOfferDto | null>;
    readonly listOpenDispatchExceptions: () => ReturnType<typeof listOpenDispatchExceptions>;
    /** FIX-OPSW-006: one request in any state, the fields of an exceptions entry (G-OPSW-006-2). */
    readonly getDispatchRequest: (requestId: string) => ReturnType<typeof getDispatchRequest>;
    /** The technicians staff can choose from for a request in `MANUAL_DISPATCH`; every page is audited. */
    readonly listTechniciansForRequest: (
      input: TechniciansForRequestInput,
    ) => ReturnType<typeof listTechniciansForRequest>;
    /** G-FUL-002-1 step 1: the live jobs only staff can move on, and the ended visits not checked. */
    readonly listVisitsForStaff: (
      input: VisitsForStaffInput,
    ) => ReturnType<typeof listVisitsForStaff>;
    // Part B: each takes the signed-in user, never a technician id from a body (guard G-10)
    readonly getJobOffer: (userId: string, offerId: string) => ReturnType<typeof getJobOffer>;
    /** FIX-FUL-007 review M1: `scope` names the organizations the caller is authorised in, per technician row. */
    readonly listMyJobOffers: (
      userId: string,
      scope: TechnicianRowScope,
    ) => ReturnType<typeof listMyJobOffers>;
    readonly getAssignment: (userId: string, requestId: string) => ReturnType<typeof getAssignment>;
    /** FIX-FUL-007: the household's read, with what this viewer may do now (the homeowner shape). */
    readonly getAppointment: (
      appointmentId: string,
      viewer: HomeownerAppointmentViewer,
    ) => ReturnType<typeof homeownerAppointmentView>;
    /**
     * FIX-FUL-007 D-5: proves the caller owns the technician row of the appointment's LIVE assignment
     * and returns it (the route's organization); every other case is the one refusal.
     */
    readonly appointmentAssignee: (
      userId: string,
      appointmentId: string,
    ) => ReturnType<typeof appointmentAssignee>;
    /** FIX-FUL-007 D-5: the assignee's read, with the server's words (`permitted`: asked by the route). */
    readonly getTechnicianAppointment: (
      userId: string,
      appointmentId: string,
      permitted: ReadonlySet<VisitAction>,
      /** The technician row the route already proved for this user (review M3: proved once). */
      proven?: string,
    ) => ReturnType<typeof technicianAppointmentView>;
    /**
     * OD-W4-09 (recommendation A): what the assigned technician is told of the customer, with its audit
     * row; `undefined` whenever nothing is given, whatever the cause.
     */
    readonly discloseCustomer: (
      input: CustomerDisclosureInput,
    ) => Promise<CustomerDisclosureDto | CustomerDisclosureUnavailable | undefined>;
    /** FIX-FUL-007 D-8: `scope` names the organizations the caller is authorised in, per technician row. */
    readonly listMyAppointments: (
      userId: string,
      scope: TechnicianRowScope,
    ) => ReturnType<typeof listMyAppointments>;
    /** FIX-FUL-007 D-7: every live job of the caller, offer-born and staff-assigned, one keyset page. */
    readonly listMyAssignments: (
      userId: string,
      scope: TechnicianRowScope,
      page: AssignmentPage,
    ) => ReturnType<typeof listMyAssignments>;
    readonly getTechnicianEta: (requestId: string) => ReturnType<typeof getTechnicianEta>;
  };
  readonly lookups: {
    /** `undefined` for an unknown id, a malformed id, or a composition with no database. */
    readonly requestFacts: (id: string) => Promise<RequestFacts | undefined>;
    /**
     * G-ID-009-4: whose answer the question of a request waits for, by the rule of the homeowner's own
     * page; `waitsFor` is `null` when no question is open. `undefined` for an unknown request. Whether
     * the person still has the home is Customer & Identity's fact: the caller asks there. A malformed id
     * and a composition with no database reject.
     */
    readonly homeownerQuestion: (id: string) => Promise<HomeownerQuestionFacts | undefined>;
    /** The request and property an appointment belongs to, for the homeowner routes' resource check. */
    readonly appointmentFacts: (id: string) => Promise<AppointmentFacts | undefined>;
    /**
     * The technician row a technician-route resource belongs to, for the organization the route is
     * authorised in (resolve-then-authorize, like the property-typed routes): the offer's, the
     * appointment's, or the active assignment's of a request. `undefined` when there is none.
     */
    readonly technicianOfOffer: (id: string) => Promise<string | undefined>;
    readonly technicianOfAppointment: (id: string) => Promise<string | undefined>;
    readonly technicianOfRequest: (requestId: string) => Promise<string | undefined>;
    /** FIX-SVC-002: an assignment, its end and its live appointment; `undefined` when unknown. */
    readonly assignmentContext: (
      assignmentId: string,
    ) => Promise<AssignmentContextFacts | undefined>;
    /**
     * FIX-COM-005 box 4: the visits of one assignment at which the technician arrived, oldest first, for
     * the staff member who proposes to charge a kept hold. No address and no person. In its own transaction;
     * a failed read, a malformed id and a composition with no database reject: never "no visit" (S6).
     */
    readonly arrivedVisitsOfAssignment: (
      assignmentId: string,
    ) => Promise<readonly { readonly appointmentId: string; readonly arrivedAt: Date }[]>;
    /**
     * FIX-CON-009 (plan D-1, D-2; OD-W5-15 A): how many assignments of the named technician rows are
     * live and how many ended by each reason, for the contractor job report. Which rows belong to a
     * company is Supply's answer, passed in by the composition. Counts only. Each call reads in its
     * own transaction; a failed read rejects and is never read as zero (ADR-0011 S6), and a
     * composition with no database rejects too.
     */
    readonly assignmentCountsOfTechnicians: (
      technicianIds: readonly string[],
    ) => Promise<AssignmentCounts>;
  };
  /** The transition sink in use, so a composition test can pin it (guard G-2). */
  readonly transitionSink: TransitionSink;
}

function failMissingOutbox(): never {
  throw new TypeError(
    'composeFulfillmentApplication: outbox is required (FIX-FUL-004 D-17): events are written in the transaction of their state change',
  );
}

type RuntimeDeps = Pick<
  FulfillmentApplicationDeps,
  | 'logger'
  | 'telemetry'
  | 'technicians'
  | 'policy'
  | 'pool'
  | 'refusalDatabase'
  | 'clock'
  | 'newId'
  | 'systemActors'
  | 'regionTimeZones'
  | 'jobParties'
  | 'areaTechnicians'
  | 'acceptPlaceholderValues'
>;

/** The command runtime over the domain's own repositories and the ports the composition supplies. */
function createRuntime(deps: RuntimeDeps, sink: TransitionSink): FulfillmentRuntime {
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  return Object.freeze({
    requests: serviceRequestRepository,
    candidates: matchCandidateRepository,
    offers: jobOfferRepository,
    assignments: assignmentRepository,
    appointments: appointmentRepository,
    attempts: dispatchAttemptRepository,
    decisions: fulfillmentDecisionRepository,
    operations: operationRepository,
    availability: requestAvailabilityRepository,
    reschedules: appointmentRescheduleRepository,
    jobs: jobRepository,
    technicians: deps.technicians,
    policy: deps.policy,
    pool: deps.pool,
    // FIX-FUL-006: the booking offer and the create command read the region's zone through it
    regionTimeZones: deps.regionTimeZones,
    jobParties: deps.jobParties,
    areaTechnicians: deps.areaTechnicians,
    acceptPlaceholderValues: deps.acceptPlaceholderValues === true,
    transitions: sink,
    refusals: deps.refusalDatabase,
    systemActors: deps.systemActors,
    logger: deps.logger.child({ domain: 'marketplace-fulfillment' }),
    counter: telemetry.counter(FULFILLMENT_COMMANDS_COUNTER),
    // G-FUL-DEL-1 review: the injected registry reaches the audit writer too, as it reaches the
    // consumer's actor lookup (the Operations and Supply workers do the same)
    audit: (tx: Transaction, input: AuditEventInput) =>
      recordAuditEvent(
        tx,
        input,
        deps.systemActors === undefined ? {} : { registry: deps.systemActors },
      ),
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? randomUUID,
  });
}

export function composeFulfillmentApplication(
  deps: FulfillmentApplicationDeps,
): FulfillmentApplication {
  const sink: TransitionSink =
    deps.transitions ??
    (deps.outbox === undefined
      ? failMissingOutbox()
      : createOutboxTransitionSink({
          outbox: deps.outbox,
          readers: {
            requests: serviceRequestRepository,
            candidates: matchCandidateRepository,
            offers: jobOfferRepository,
            assignments: assignmentRepository,
            appointments: appointmentRepository,
            attempts: dispatchAttemptRepository,
            decisions: fulfillmentDecisionRepository,
            reschedules: appointmentRescheduleRepository,
          },
        }));
  const runtime = createRuntime(deps, sink);
  const commands: FulfillmentApplication['commands'] = Object.freeze({
    createServiceRequest: (tx, input) => createServiceRequest(runtime, tx, input),
    startMatching: (tx, input) => startMatching(runtime, tx, input),
    generateMatchCandidates: (tx, input) => generateMatchCandidates(runtime, tx, input),
    offerJob: (tx, input) => offerJob(runtime, tx, input),
    escalateManualDispatch: (tx, input) => escalateManualDispatch(runtime, tx, input),
    cancelServiceRequest: (tx, input) => cancelServiceRequest(runtime, tx, input),
    takeOverServiceRequest: (tx, input) => takeOverServiceRequest(runtime, tx, input),
    endVisitUnderWay: (tx, input) => endVisitUnderWay(runtime, tx, input),
    recordHomeownerContact: (tx, input) => recordHomeownerContact(runtime, tx, input),
    closeServiceRequestBeforeWork: (tx, input) => closeServiceRequestBeforeWork(runtime, tx, input),
    askHomeowner: (tx, input) => askHomeowner(runtime, tx, input),
    answerHomeownerQuestion: (tx, input) => answerHomeownerQuestion(runtime, tx, input),
    acceptJobOffer: (tx, input) => acceptJobOffer(runtime, tx, input),
    declineJobOffer: (tx, input) => declineJobOffer(runtime, tx, input),
    expireJobOffer: (tx, input) => expireJobOffer(runtime, tx, input),
    withdrawJobOffer: (tx, input) => withdrawJobOffer(runtime, tx, input),
    assignTechnician: (tx, input) => assignTechnician(runtime, tx, input),
    withdrawAdmission: (tx, input) => withdrawAdmission(runtime, tx, input),
    scheduleAppointment: (tx, input) => scheduleAppointment(runtime, tx, input),
    rescheduleAppointment: (tx, input) => rescheduleAppointment(runtime, tx, input),
    cancelAppointment: (tx, input) => cancelAppointment(runtime, tx, input),
    confirmAppointment: (tx, input) => confirmAppointment(runtime, tx, input),
    markTechnicianEnRoute: (tx, input) => markTechnicianEnRoute(runtime, tx, input),
    markTechnicianArrived: (tx, input) => markTechnicianArrived(runtime, tx, input),
    updateOperationalLocation: (tx, input) => updateOperationalLocation(runtime, tx, input),
  });
  const read = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    if (deps.database === undefined) {
      return Promise.reject(new Error('a Fulfillment query needs the composition database'));
    }
    return deps.database.transaction(work);
  };
  const queries: FulfillmentApplication['queries'] = Object.freeze({
    getServiceRequest: async (id, viewer) => {
      const found = await read((tx) => getServiceRequest(runtime, tx, id, viewer));
      return viewer === undefined ? found : offerNoCancelAfterStart(runtime, found, viewer);
    },
    getMatchCandidates: (requestId) => read((tx) => getMatchCandidates(runtime, tx, requestId)),
    listMyServiceRequests: (userId) => read((tx) => listMyServiceRequests(runtime, tx, userId)),
    listCaseServiceRequests: (diagnosticCaseId, propertyId, userId) =>
      read((tx) => listCaseServiceRequests(runtime, tx, diagnosticCaseId, propertyId, userId)),
    getBookingOffer: (input) => bookingOffer(runtime, input),
    listOpenDispatchExceptions: () => read((tx) => listOpenDispatchExceptions(runtime, tx)),
    getDispatchRequest: (requestId) => read((tx) => getDispatchRequest(runtime, tx, requestId)),
    listTechniciansForRequest: (input) => listTechniciansForRequest(runtime, read, input),
    listVisitsForStaff: (input) => listVisitsForStaff(runtime, read, input),
    getJobOffer: (userId, offerId) => read((tx) => getJobOffer(runtime, tx, userId, offerId)),
    listMyJobOffers: async (userId, scope) => {
      const rows = await authorisedTechnicianRows(runtime, userId, scope);
      return read((tx) => listMyJobOffers(runtime, tx, rows));
    },
    getAssignment: (userId, requestId) =>
      read((tx) => getAssignment(runtime, tx, userId, requestId)),
    // facts in Fulfillment's read transaction; the allowance after it closed (review M3)
    getAppointment: async (appointmentId, viewer) =>
      homeownerAppointmentView(
        runtime,
        await read((tx) => gatherHomeownerVisit(runtime, tx, appointmentId)),
        viewer,
      ),
    appointmentAssignee: (userId, appointmentId) =>
      read((tx) => appointmentAssignee(runtime, tx, userId, appointmentId)),
    // FIX-FUL-008 GAP-1: the assignee's standing is read after the transaction closed (D-14)
    getTechnicianAppointment: async (userId, appointmentId, permitted, proven) => {
      const gathered = await read((tx) =>
        gatherTechnicianVisit(runtime, tx, userId, appointmentId, proven),
      );
      return technicianAppointmentView(
        runtime,
        gathered,
        permitted,
        await standingOf(runtime, userId, gathered.visit.assignment.technicianId),
        // FIX-TECH-020: the zone, read after the transaction closed
        deps.regionTimeZones,
      );
    },
    discloseCustomer: (input) => discloseCustomer(runtime, read, deps.serviceAddresses, input),
    // the organizations, and (FIX-FUL-008 GAP-1) the caller's standing, are read BEFORE the read
    // transaction opens: no authorizer or Supply call while a Fulfillment connection is held
    listMyAppointments: async (userId, scope) => {
      const rows = await authorisedTechnicianRows(runtime, userId, scope);
      if (rows.size === 0) return Object.freeze([]);
      const active = await activeTechnicianIdsOf(runtime, userId);
      return read((tx) => listMyAppointments(runtime, tx, rows, active));
    },
    listMyAssignments: async (userId, scope, page) => {
      const rows = await authorisedTechnicianRows(runtime, userId, scope);
      const active =
        rows.size === 0 ? new Set<string>() : await activeTechnicianIdsOf(runtime, userId);
      // FIX-TECH-020: the arrival length and the zone after the read transaction closed
      const gathered = await read((tx) => gatherMyAssignments(runtime, tx, rows, page, active));
      return listMyAssignments(runtime, gathered, deps.regionTimeZones);
    },
    getTechnicianEta: (requestId) => read((tx) => getTechnicianEta(runtime, tx, requestId)),
  });
  const lookups: FulfillmentApplication['lookups'] = Object.freeze({
    assignmentCountsOfTechnicians: async (technicianIds: readonly string[]) => {
      const database = deps.database;
      if (database === undefined) {
        throw new TypeError('assignmentCountsOfTechnicians: the composition has no database');
      }
      return database.transaction((tx) =>
        runtime.assignments.countAssignmentsOfTechnicians(tx, technicianIds),
      );
    },
    technicianOfOffer: async (id: string) => {
      if (deps.database === undefined || !isUuid(id)) return undefined;
      return deps.database.transaction(
        async (tx) => (await runtime.offers.loadJobOffer(tx, id))?.technicianId,
      );
    },
    technicianOfAppointment: async (id: string) => {
      if (deps.database === undefined || !isUuid(id)) return undefined;
      return deps.database.transaction(
        async (tx) => (await runtime.appointments.loadAppointment(tx, id))?.technicianId,
      );
    },
    technicianOfRequest: async (requestId: string) => {
      if (deps.database === undefined || !isUuid(requestId)) return undefined;
      return deps.database.transaction(
        async (tx) => (await runtime.assignments.loadActiveAssignment(tx, requestId))?.technicianId,
      );
    },
    assignmentContext: async (assignmentId: string) => {
      if (deps.database === undefined || !isUuid(assignmentId)) return undefined;
      return deps.database.transaction(async (tx) => {
        const assignment = await runtime.assignments.loadAssignment(tx, assignmentId);
        if (assignment === undefined) return undefined;
        const request = await runtime.requests.loadServiceRequest(tx, assignment.serviceRequestId);
        if (request === undefined) return undefined;
        const appointments = await runtime.appointments.listAppointmentsForRequest(
          tx,
          assignment.serviceRequestId,
        );
        const live = appointments
          .filter((a) => a.assignmentId === assignment.id && a.state !== 'RESCHEDULED')
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .at(-1);
        return Object.freeze({
          assignmentId: assignment.id,
          serviceRequestId: assignment.serviceRequestId,
          technicianId: assignment.technicianId,
          assignedAt: assignment.assignedAt,
          endedAt: assignment.endedAt,
          endReason: assignment.endReason,
          serviceRequestState: request.state,
          liveAppointment:
            live === undefined
              ? null
              : Object.freeze({ appointmentId: live.id, state: live.state }),
        });
      });
    },
    arrivedVisitsOfAssignment: async (assignmentId: string) => {
      if (deps.database === undefined) {
        throw new TypeError('arrivedVisitsOfAssignment: no database is composed');
      }
      if (!isUuid(assignmentId)) {
        throw new TypeError('arrivedVisitsOfAssignment: assignmentId must be a lowercase uuid');
      }
      return deps.database.transaction(async (tx) => {
        const assignment = await runtime.assignments.loadAssignment(tx, assignmentId);
        if (assignment === undefined) return Object.freeze([]);
        const appointments = await runtime.appointments.listAppointmentsForRequest(
          tx,
          assignment.serviceRequestId,
        );
        return Object.freeze(
          appointments
            .filter((a) => a.assignmentId === assignment.id)
            .flatMap((a) =>
              a.arrivedAt === null
                ? []
                : [Object.freeze({ appointmentId: a.id, arrivedAt: a.arrivedAt })],
            )
            .sort((a, b) => a.arrivedAt.getTime() - b.arrivedAt.getTime()),
        );
      });
    },
    requestFacts: async (id: string) => {
      if (deps.database === undefined || !isUuid(id)) return undefined;
      return deps.database.transaction(async (tx) => {
        const found = await runtime.requests.loadServiceRequest(tx, id);
        return found === undefined
          ? undefined
          : Object.freeze({
              id: found.id,
              propertyId: found.propertyId,
              diagnosticCaseId: found.diagnosticCaseId,
              requesterUserId: found.requesterUserId,
              serviceRegionId: found.serviceRegionId,
              postalCode: found.postalCode,
              tradeCode: found.tradeCode,
              geographyScope: found.geographyScope,
            });
      });
    },
    homeownerQuestion: async (id: string) => {
      if (deps.database === undefined) throw new TypeError('homeownerQuestion: no database');
      if (!isUuid(id)) throw new TypeError('homeownerQuestion: id must be a uuid');
      return deps.database.transaction(async (tx) => {
        const found = await runtime.requests.loadServiceRequest(tx, id);
        if (found === undefined) return undefined;
        const waits = (await openQuestion(runtime, tx, found)) !== undefined;
        return Object.freeze({
          waitsFor: waits
            ? { requesterUserId: found.requesterUserId, propertyId: found.propertyId }
            : null,
        });
      });
    },
    appointmentFacts: async (id: string) => {
      if (deps.database === undefined || !isUuid(id)) return undefined;
      return deps.database.transaction(async (tx) => {
        const appointment = await runtime.appointments.loadAppointment(tx, id);
        if (appointment === undefined) return undefined;
        const request = await runtime.requests.loadServiceRequest(tx, appointment.serviceRequestId);
        return request === undefined
          ? undefined
          : Object.freeze({
              id: appointment.id,
              serviceRequestId: appointment.serviceRequestId,
              propertyId: request.propertyId,
            });
      });
    },
  });
  return Object.freeze({ commands, queries, lookups, transitionSink: sink });
}

export interface FulfillmentWorkerOptions {
  /** The worker's pool: each unit of work opens its own transaction on it. */
  readonly database: Pick<Database, 'transaction'>;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /** Required, as for the application: the events of the commands a job runs go through it. */
  readonly outbox: Outbox;
  /** Absent: the policy-gated commands fail closed (the matching jobs are `deferred` while not `wired`). */
  readonly policy?: FulfillmentPolicyPort;
  readonly pool?: CandidatePoolPort;
  readonly technicians?: TechnicianIdentityPort;
  /**
   * Whether the worker runs automatic matching (FIX-FUL-004 D-11; FIX-FUL-009 D-2). `fixora-worker`
   * passes its per-environment switch (`FULFILLMENT_MATCHING_ENABLED`) with the real ports of the one
   * assembly; not `wired`, the matching jobs log `deferred` with `deferredReason` and move nothing.
   */
  readonly matching: MatchingMode;
  readonly jobs: FulfillmentJobSettings;
  readonly retry: RetrySettings;
  /** Defaults to the placeholder `UNFULFILLED_AFTER`; a test passes a fixture threshold. */
  readonly unfulfilled?: UnfulfilledThreshold;
  readonly clock?: () => Date;
  readonly systemActors?: SystemActorRegistry;
}

export interface FulfillmentWorker {
  readonly consumers: readonly EventConsumer[];
  readonly expireJobOffers: ScheduledJob;
  readonly matchServiceRequest: ScheduledJob;
  readonly dispatchRetry: ScheduledJob;
  readonly unfulfilledRequestEscalation: ScheduledJob;
}

/**
 * The worker side of Fulfillment (FIX-FUL-004): the five consumers (and the G-FUL-DEL-1 held report)
 * and the four time-driven jobs, over the same command runtime as the application, with the outbox
 * sink so every event a command appends is in its own transaction.
 */
export function createFulfillmentWorker(options: FulfillmentWorkerOptions): FulfillmentWorker {
  const owner = 'createFulfillmentWorker';
  if (!isRecord(options) || !isRecord(options.database)) {
    throw new TypeError(`${owner}: database must be a Database`);
  }
  if (!isRecord(options.outbox) || typeof options.outbox.append !== 'function') {
    throw new TypeError(`${owner}: outbox must provide append`);
  }
  const sink = createOutboxTransitionSink({
    outbox: options.outbox,
    readers: {
      requests: serviceRequestRepository,
      candidates: matchCandidateRepository,
      offers: jobOfferRepository,
      assignments: assignmentRepository,
      appointments: appointmentRepository,
      attempts: dispatchAttemptRepository,
      decisions: fulfillmentDecisionRepository,
      reschedules: appointmentRescheduleRepository,
    },
  });
  const runtime = createRuntime(options, sink);
  const deps: FulfillmentJobRuntime = Object.freeze({
    runtime,
    jobs: jobRepository,
    database: options.database,
  });
  return Object.freeze({
    consumers: createFulfillmentConsumers(deps),
    expireJobOffers: createExpireJobOffers({ deps, settings: options.jobs, retry: options.retry }),
    matchServiceRequest: createMatchServiceRequest({
      deps,
      settings: options.jobs,
      retry: options.retry,
      mode: options.matching,
    }),
    dispatchRetry: createDispatchRetry({
      deps,
      settings: options.jobs,
      retry: options.retry,
      mode: options.matching,
    }),
    unfulfilledRequestEscalation: createUnfulfilledRequestEscalation({
      deps,
      settings: options.jobs,
      retry: options.retry,
      threshold: options.unfulfilled ?? UNFULFILLED_AFTER,
    }),
  });
}

// FIX-PROD-005 plan section 17: this domain's section of a person's copy of their data
export {
  PRIVACY_EXPORT_CONSUMER,
  PRIVACY_EXPORT_SECTION_FILE,
  type PrivacyExportSectionDeps,
  createPrivacyExportConsumer,
  openOwnRequestIds,
} from '../application/commands/privacy-export-section.js';
