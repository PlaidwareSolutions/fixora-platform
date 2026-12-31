/**
 * @fixora/domain-marketplace-fulfillment - domain event contract (`contracts/events.ts`, the "./events" entry).
 *
 * The canonical events Marketplace Fulfillment publishes (fourteen by FIX-FUL-004, decisions D-1 to D-6,
 * `REQUEST_CLOSED_BEFORE_WORK` by G-FUL-002-1, Q7a, and `HOMEOWNER_QUESTION_ASKED` by G-ID-009-4):
 * their identities, producer and aggregate types, and the TypeScript shapes of their registered
 * payloads, which live in `@fixora/event-types` and are re-exported here so both paths agree. The
 * machine-readable contracts are `contracts/events/marketplace-fulfillment/*.v1.schema.json`,
 * registered in `contracts/events/registry.json`; `@fixora/platform-events` validates a value against
 * them, and these types never make a value trustworthy by themselves. Types and constants only.
 *
 * Every event is appended by the outbox transition sink in the transaction of the state change that
 * names it, from the `TransitionRecord`s the commands hand over. Fulfillment consumes
 * `DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_AVAILABILITY_CHANGED`, `TECHNICIAN_SUSPENDED` and
 * `ELIGIBILITY_BLOCK_CREATED`. `SERVICE_REQUEST_CANCELLED` is neither published nor consumed (A-1,
 * ruling of the FIX-FUL-004 review: exactly fourteen events, no consumer without a producer);
 * `ELIGIBILITY_BLOCK_CLEARED` is deliberately not consumed (D-4). Since FIX-SVC-004 (D-10) it also
 * consumes Service Execution's `WORK_COMPLETED`, which ends the work order's assignment, and since
 * G-FUL-DEL-1 Customer & Identity's `ACCOUNT_ERASURE_REQUESTED`, for the held report only.
 */

export type {
  AppointmentCancelledPayloadV1,
  AppointmentRescheduledPayloadV1,
  AppointmentScheduledPayloadV1,
  HomeownerQuestionAskedPayloadV1,
  JobAcceptedPayloadV1,
  JobDeclinedPayloadV1,
  JobOfferExpiredPayloadV1,
  JobOfferedPayloadV1,
  ManualDispatchRequiredPayloadV1,
  MatchCandidatesGeneratedPayloadV1,
  MatchingStartedPayloadV1,
  ServiceRequestClosedBeforeWorkPayloadV1,
  ServiceRequestedPayloadV1,
  TechnicianArrivedPayloadV1,
  TechnicianAssignedPayloadV1,
  TechnicianEnRoutePayloadV1,
} from '@fixora/event-types';

/** The identity of a registered event: its catalog constant, type and payload version. */
export interface FulfillmentEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: number;
}

const identity = (constant: string): FulfillmentEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.marketplace_fulfillment.${constant.toLowerCase()}`,
    version: 1,
  });

export const SERVICE_REQUESTED = identity('SERVICE_REQUESTED');
export const MATCHING_STARTED = identity('MATCHING_STARTED');
export const MATCH_CANDIDATES_GENERATED = identity('MATCH_CANDIDATES_GENERATED');
export const JOB_OFFERED = identity('JOB_OFFERED');
export const JOB_ACCEPTED = identity('JOB_ACCEPTED');
export const JOB_DECLINED = identity('JOB_DECLINED');
export const JOB_OFFER_EXPIRED = identity('JOB_OFFER_EXPIRED');
export const TECHNICIAN_ASSIGNED = identity('TECHNICIAN_ASSIGNED');
export const APPOINTMENT_SCHEDULED = identity('APPOINTMENT_SCHEDULED');
export const APPOINTMENT_RESCHEDULED = identity('APPOINTMENT_RESCHEDULED');
export const APPOINTMENT_CANCELLED = identity('APPOINTMENT_CANCELLED');
export const TECHNICIAN_EN_ROUTE = identity('TECHNICIAN_EN_ROUTE');
export const TECHNICIAN_ARRIVED = identity('TECHNICIAN_ARRIVED');
export const MANUAL_DISPATCH_REQUIRED = identity('MANUAL_DISPATCH_REQUIRED');
export const REQUEST_CLOSED_BEFORE_WORK = identity('REQUEST_CLOSED_BEFORE_WORK');
export const HOMEOWNER_QUESTION_ASKED = identity('HOMEOWNER_QUESTION_ASKED');

/** The events of specification section 9, in its order. */
export const FULFILLMENT_EVENTS: readonly FulfillmentEventIdentity[] = Object.freeze([
  SERVICE_REQUESTED,
  MATCHING_STARTED,
  MATCH_CANDIDATES_GENERATED,
  JOB_OFFERED,
  JOB_ACCEPTED,
  JOB_DECLINED,
  JOB_OFFER_EXPIRED,
  TECHNICIAN_ASSIGNED,
  APPOINTMENT_SCHEDULED,
  APPOINTMENT_RESCHEDULED,
  APPOINTMENT_CANCELLED,
  TECHNICIAN_EN_ROUTE,
  TECHNICIAN_ARRIVED,
  MANUAL_DISPATCH_REQUIRED,
  REQUEST_CLOSED_BEFORE_WORK,
  HOMEOWNER_QUESTION_ASKED,
]);

/** The `producer` and registry owner of every Fulfillment event. */
export const FULFILLMENT_PRODUCER = 'marketplace-fulfillment';

/** The `aggregate_type` values of the Fulfillment events. */
export const FULFILLMENT_AGGREGATES = Object.freeze({
  serviceRequest: 'ServiceRequest',
  jobOffer: 'JobOffer',
  appointment: 'Appointment',
  assignment: 'Assignment',
} as const);

/** The events Fulfillment consumes, by machine type. */
export const DIAGNOSTIC_RESULT_READY_EVENT_TYPE = 'fixora.diagnosis_ai.diagnostic_result_ready';
export const TECHNICIAN_AVAILABILITY_CHANGED_EVENT_TYPE =
  'fixora.marketplace_supply.technician_availability_changed';
export const TECHNICIAN_SUSPENDED_EVENT_TYPE = 'fixora.marketplace_supply.technician_suspended';
export const ELIGIBILITY_BLOCK_CREATED_EVENT_TYPE = 'fixora.trust_risk.eligibility_block_created';
/** FIX-SVC-004 D-10 (OD-W5-11 option A): the completion that ends the work order's assignment. */
export const WORK_COMPLETED_EVENT_TYPE = 'fixora.service_execution.work_completed';
/** Customer & Identity's account erasure intent (G-FUL-DEL-1: the held report; ADR-0017). */
export const ACCOUNT_ERASURE_REQUESTED_EVENT_TYPE =
  'fixora.customer_identity.account_erasure_requested';
