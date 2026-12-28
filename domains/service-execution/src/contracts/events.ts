/**
 * @fixora/domain-service-execution - domain event contract (`contracts/events.ts`, the "./events" entry).
 *
 * The eighteen canonical events Service Execution publishes (FIX-SVC-004, plan sections 3 and 4;
 * `WORK_ORDER_CANCELLED` by G-COM-004-1 step 1): their identities, producer and aggregate types, and the TypeScript shapes of their registered payloads,
 * which live in `@fixora/event-types` and are re-exported here so both paths agree. The
 * machine-readable contracts are `contracts/events/service-execution/*.v1.schema.json`, registered in
 * `contracts/events/registry.json`; `@fixora/platform-events` validates a value against them, and
 * these types never make a value trustworthy by themselves. Types and constants only.
 *
 * Every event is appended by the outbox transition sink in the transaction of the state change that
 * names it, from the `TransitionRecord`s the commands hand over. Service Execution consumes
 * `TECHNICIAN_ASSIGNED` and `TECHNICIAN_ARRIVED` (Marketplace Fulfillment) and, since G-SVC-DEL-1,
 * `ACCOUNT_ERASURE_REQUESTED` (Customer & Identity) for the held report. `PAYMENT_AUTHORIZED` and
 * `CLAIM_OPENED` (specification section 10) have no producer and no registered payload before
 * Wave 6, so nothing consumes them yet (plan D-9: no consumer without a producer).
 */

export type {
  CompletionEvidenceAttachedPayloadV1,
  CustomerSignedOffPayloadV1,
  PartInstalledPayloadV1,
  PartInstalledPayloadV2,
  ScopeChangeApprovedPayloadV1,
  ScopeChangeApprovedPayloadV2,
  ScopeChangeRejectedPayloadV1,
  ScopeChangeRequestedPayloadV1,
  ScopeConfirmedPayloadV1,
  ScopeConfirmedPayloadV2,
  ServiceOutcomeRecordedPayloadV1,
  TechnicianFindingRecordedPayloadV1,
  WorkCompletedPayloadV1,
  WorkOrderAcceptedPayloadV1,
  WorkOrderCancelledPayloadV1,
  WorkCompletedInEndedVisitPayloadV1,
  WorkStoppedUnfinishedPayloadV1,
  WorkOrderClosedPayloadV1,
  WorkOrderCreatedPayloadV1,
  WorkStartedPayloadV1,
  WorkTaskCompletedPayloadV1,
} from '@fixora/event-types';

/** The identity of a registered event: its catalog constant, type and payload version. */
export interface ServiceEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: number;
}

const identity = (constant: string, version = 1): ServiceEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.service_execution.${constant.toLowerCase()}`,
    version,
  });

export const WORK_ORDER_CREATED = identity('WORK_ORDER_CREATED');
export const WORK_ORDER_ACCEPTED = identity('WORK_ORDER_ACCEPTED');
export const TECHNICIAN_FINDING_RECORDED = identity('TECHNICIAN_FINDING_RECORDED');
/**
 * FIX-SVC-006 (founder round 18, correction W6-C4): `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED`
 * are published at version 2, which adds the approved price total (null for a version without a
 * price). Version 1 of both stays registered, so events already delivered still validate, and is no
 * longer published (`RETIRED_SERVICE_EVENTS`): nothing consumed it (Canonical Event Catalog section
 * 26: no dual publishing was planned).
 */
export const SCOPE_CONFIRMED = identity('SCOPE_CONFIRMED', 2);
export const SCOPE_CHANGE_REQUESTED = identity('SCOPE_CHANGE_REQUESTED');
export const SCOPE_CHANGE_APPROVED = identity('SCOPE_CHANGE_APPROVED', 2);
export const SCOPE_CHANGE_REJECTED = identity('SCOPE_CHANGE_REJECTED');
export const WORK_STARTED = identity('WORK_STARTED');
export const WORK_TASK_COMPLETED = identity('WORK_TASK_COMPLETED');
/**
 * FIX-SVC-008 (G-HOME-008-1 remedy (a), founder round 22): `PART_INSTALLED` is published at version
 * 2, which adds the work order's request, the equipment the part was fitted to and the part's make,
 * model and serial number (each nullable; `CONFIDENTIAL`). Version 1 stays registered and is no
 * longer published (`RETIRED_SERVICE_EVENTS`); Home Intelligence lists both (plan D-3, D-5).
 */
export const PART_INSTALLED = identity('PART_INSTALLED', 2);
export const COMPLETION_EVIDENCE_ATTACHED = identity('COMPLETION_EVIDENCE_ATTACHED');
export const WORK_COMPLETED = identity('WORK_COMPLETED');
export const CUSTOMER_SIGNED_OFF = identity('CUSTOMER_SIGNED_OFF');
export const SERVICE_OUTCOME_RECORDED = identity('SERVICE_OUTCOME_RECORDED');
export const WORK_ORDER_CLOSED = identity('WORK_ORDER_CLOSED');
/** G-COM-004-1 step 1 (owner decision 2026-12-24): published on every path into `CANCELLED`. */
export const WORK_ORDER_CANCELLED = identity('WORK_ORDER_CANCELLED');
/** G-FUL-002-1 step 3: published once for each work order whose started work stopped unfinished. */
export const WORK_STOPPED_UNFINISHED = identity('WORK_STOPPED_UNFINISHED');
/** G-FUL-002-1 step 3: published once for work that was completed in the instant its visit was ended. */
export const WORK_COMPLETED_IN_ENDED_VISIT = identity('WORK_COMPLETED_IN_ENDED_VISIT');

/** The events of specification section 9, in its order, at the version each is published. */
export const SERVICE_EVENTS: readonly ServiceEventIdentity[] = Object.freeze([
  WORK_ORDER_CREATED,
  WORK_ORDER_ACCEPTED,
  TECHNICIAN_FINDING_RECORDED,
  SCOPE_CONFIRMED,
  SCOPE_CHANGE_REQUESTED,
  SCOPE_CHANGE_APPROVED,
  SCOPE_CHANGE_REJECTED,
  WORK_STARTED,
  WORK_TASK_COMPLETED,
  PART_INSTALLED,
  COMPLETION_EVIDENCE_ATTACHED,
  WORK_COMPLETED,
  CUSTOMER_SIGNED_OFF,
  SERVICE_OUTCOME_RECORDED,
  WORK_ORDER_CLOSED,
  WORK_ORDER_CANCELLED,
  WORK_STOPPED_UNFINISHED,
  WORK_COMPLETED_IN_ENDED_VISIT,
]);

/**
 * The versions registered but no longer published (superseded by version 2): FIX-SVC-006's two
 * scope events and FIX-SVC-008's `PART_INSTALLED`.
 */
export const RETIRED_SERVICE_EVENTS: readonly ServiceEventIdentity[] = Object.freeze([
  identity('SCOPE_CONFIRMED', 1),
  identity('SCOPE_CHANGE_APPROVED', 1),
  identity('PART_INSTALLED', 1),
]);

/** The `producer` and registry owner of every Service Execution event. */
export const SERVICE_PRODUCER = 'service-execution';

/** The `aggregate_type` values of the Service Execution events. */
export const SERVICE_AGGREGATES = Object.freeze({
  workOrder: 'WorkOrder',
  technicianFinding: 'TechnicianFinding',
  scopeChange: 'ScopeChange',
  workTask: 'WorkTask',
  installedPart: 'InstalledPart',
  completionEvidence: 'CompletionEvidence',
  customerSignoff: 'CustomerSignoff',
  serviceOutcome: 'ServiceOutcome',
} as const);

/** The events Service Execution consumes, by machine type (Marketplace Fulfillment's, FIX-FUL-004). */
export const TECHNICIAN_ASSIGNED_EVENT_TYPE = 'fixora.marketplace_fulfillment.technician_assigned';
export const TECHNICIAN_ARRIVED_EVENT_TYPE = 'fixora.marketplace_fulfillment.technician_arrived';
/** G-FUL-002-1 step 3: a visit was cancelled, so its assignment may have ended. */
export const APPOINTMENT_CANCELLED_EVENT_TYPE =
  'fixora.marketplace_fulfillment.appointment_cancelled';
/** Customer & Identity's account erasure intent (G-SVC-DEL-1: the held report; ADR-0017). */
export const ACCOUNT_ERASURE_REQUESTED_EVENT_TYPE =
  'fixora.customer_identity.account_erasure_requested';
