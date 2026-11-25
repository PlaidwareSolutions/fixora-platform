/**
 * The closed vocabularies of the `fulfillment` schema (FIX-FUL-001 decisions D-4 to D-9). Each list
 * is held equal to its named CHECK constraint of migration `0041` by the schema suite. The values
 * are those of Marketplace Fulfillment specification section 5; the moves between them are
 * FIX-FUL-003's. A value no specification defines is not here: trade, outcome, decision, reason and
 * ETA source codes stay opaque (OD-W4-02, OD-W4-03, OD-W4-06, OD-W4-10, OD-W4-12).
 */

export const SERVICE_REQUEST_STATES = Object.freeze([
  'CREATED',
  'MATCHING',
  'OFFERING',
  'ASSIGNED',
  'SCHEDULED',
  'MANUAL_DISPATCH',
  'CANCELLED',
  'UNFULFILLED',
] as const);
export type ServiceRequestState = (typeof SERVICE_REQUEST_STATES)[number];

export const JOB_OFFER_STATES = Object.freeze([
  'CREATED',
  'OFFERED',
  'ACCEPTED',
  'DECLINED',
  'EXPIRED',
  'WITHDRAWN',
] as const);
export type JobOfferState = (typeof JOB_OFFER_STATES)[number];

export const APPOINTMENT_STATES = Object.freeze([
  'UNSCHEDULED',
  'SCHEDULED',
  'CONFIRMED',
  'EN_ROUTE',
  'ARRIVED',
  'RESCHEDULED',
  'CANCELLED',
  'NO_SHOW',
] as const);
export type AppointmentState = (typeof APPOINTMENT_STATES)[number];

/** Invariants 1, 4 and 6: the result a candidate was admitted under. An ineligible one is never stored. */
export const ELIGIBILITY_RESULTS = Object.freeze(['ELIGIBLE', 'OVERRIDDEN'] as const);
export type EligibilityResult = (typeof ELIGIBILITY_RESULTS)[number];

export const DISPATCH_MODES = Object.freeze(['AUTOMATED', 'MANUAL'] as const);
export type DispatchMode = (typeof DISPATCH_MODES)[number];

/** Decision D-9. One placeholder class with no duration: OD-W4-05 is open, so nothing is purged by it. */
export const LOCATION_RETENTION_CLASSES = Object.freeze([
  'FULFILLMENT_LOCATION_RETENTION_UNDECIDED',
] as const);
export type LocationRetentionClass = (typeof LOCATION_RETENTION_CLASSES)[number];

/**
 * FIX-FUL-008 D-9: why an assignment ended, held equal to `assignments_end_reason_check` of the
 * end-reason migration (widened by FIX-SVC-004's). `REQUEST_CANCELLED` (the homeowner cancelled the
 * request) and `STAFF_TAKEOVER` (GAP-2, founder round 17) are written by the two commands that end an
 * assignment; `WORK_COMPLETED` (FIX-SVC-004 D-10, OD-W5-11 option A) by the consumer of Service
 * Execution's `WORK_COMPLETED`; `UNRECORDED` marks the rows ended before the reason was stored and is
 * never written by a command.
 */
export const ASSIGNMENT_END_REASONS = Object.freeze([
  'REQUEST_CANCELLED',
  'STAFF_TAKEOVER',
  'WORK_COMPLETED',
  'UNRECORDED',
] as const);
export type AssignmentEndReason = (typeof ASSIGNMENT_END_REASONS)[number];
/** The reasons a command may record (never `UNRECORDED`). */
export const RECORDABLE_END_REASONS = Object.freeze([
  'REQUEST_CANCELLED',
  'STAFF_TAKEOVER',
  'WORK_COMPLETED',
] as const);
export type RecordableEndReason = (typeof RECORDABLE_END_REASONS)[number];

/** The aggregates an operation id is recorded against (decision D-17). */
export const OPERATION_AGGREGATES = Object.freeze([
  'ServiceRequest',
  'JobOffer',
  'Assignment',
  'Appointment',
] as const);
export type OperationAggregate = (typeof OPERATION_AGGREGATES)[number];

const member =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

export const isServiceRequestState = member(SERVICE_REQUEST_STATES);
export const isJobOfferState = member(JOB_OFFER_STATES);
export const isAppointmentState = member(APPOINTMENT_STATES);
export const isEligibilityResult = member(ELIGIBILITY_RESULTS);
export const isDispatchMode = member(DISPATCH_MODES);
export const isLocationRetentionClass = member(LOCATION_RETENTION_CLASSES);
export const isOperationAggregate = member(OPERATION_AGGREGATES);
export const isAssignmentEndReason = member(ASSIGNMENT_END_REASONS);
