import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  APPOINTMENT_CANCELLED,
  APPOINTMENT_RESCHEDULED,
  APPOINTMENT_SCHEDULED,
  FULFILLMENT_AGGREGATES,
  FULFILLMENT_PRODUCER,
  type FulfillmentEventIdentity,
  HOMEOWNER_QUESTION_ASKED,
  JOB_ACCEPTED,
  JOB_DECLINED,
  JOB_OFFERED,
  JOB_OFFER_EXPIRED,
  MANUAL_DISPATCH_REQUIRED,
  MATCHING_STARTED,
  MATCH_CANDIDATES_GENERATED,
  SERVICE_REQUESTED,
  REQUEST_CLOSED_BEFORE_WORK,
  TECHNICIAN_ARRIVED,
  TECHNICIAN_ASSIGNED,
  TECHNICIAN_EN_ROUTE,
} from '../../contracts/events.js';
import type {
  Appointment,
  Assignment,
  JobOffer,
  RescheduleSide,
  ServiceRequest,
} from '../../domain/aggregates/model.js';
import type { SinkActor } from '../ports/transition-sink.js';

/**
 * The outbox inputs of the sixteen Marketplace Fulfillment events (FIX-FUL-004 decisions D-1, D-2,
 * D-5), built from the aggregates as the repositories saved them, inside the transaction of the state
 * change. Pure: no clock, no I/O. The outbox mints `event_id` and `recorded_at`, takes the
 * correlation from the unit of work and validates the whole envelope against the registered schema
 * before any statement (FIX-EVT-002). Payloads carry identifiers, closed statuses, a count and
 * instants: never an address, a postal code, a name, coordinates, an availability window or free
 * text. A builder refuses a row that is not in the state its event announces (a `TypeError`, so the
 * command fails closed and rolls back).
 */

/** What every builder needs besides the saved rows. */
export interface EventContext {
  readonly actor: SinkActor;
}

function envelope(
  context: EventContext,
  identity: FulfillmentEventIdentity,
  aggregate: { readonly type: string; readonly id: string },
  occurredAt: Date,
  payload: Readonly<Record<string, unknown>>,
): OutboxEventInput {
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: FULFILLMENT_PRODUCER,
    aggregate_type: aggregate.type,
    aggregate_id: aggregate.id,
    occurred_at: occurredAt,
    actor_type: context.actor.type,
    actor_id: context.actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze(payload),
  });
}

const iso = (value: Date): string => value.toISOString();

function present<T>(
  value: T | null | undefined,
  identity: FulfillmentEventIdentity,
  what: string,
): T {
  if (value === null || value === undefined) {
    throw new TypeError(`${identity.constant}: the ${what} is not set on the saved row`);
  }
  return value;
}

function requireState(
  actual: string,
  identity: FulfillmentEventIdentity,
  allowed: readonly string[],
  what: string,
): void {
  if (!allowed.includes(actual)) {
    throw new TypeError(
      `${identity.constant}: the ${what} is ${actual}, not ${allowed.join(' or ')}`,
    );
  }
}

const REQUEST = FULFILLMENT_AGGREGATES.serviceRequest;
const OFFER = FULFILLMENT_AGGREGATES.jobOffer;
const APPOINTMENT = FULFILLMENT_AGGREGATES.appointment;
const ASSIGNMENT = FULFILLMENT_AGGREGATES.assignment;

export function serviceRequestedEvent(
  context: EventContext,
  saved: ServiceRequest,
): OutboxEventInput {
  requireState(saved.state, SERVICE_REQUESTED, ['CREATED'], 'request');
  return envelope(context, SERVICE_REQUESTED, { type: REQUEST, id: saved.id }, saved.requestedAt, {
    service_request_id: saved.id,
    requester_user_id: saved.requesterUserId,
    property_id: saved.propertyId,
    diagnostic_case_id: saved.diagnosticCaseId,
    trade_code: saved.tradeCode,
    service_region_id: saved.serviceRegionId,
    state: saved.state,
    requested_at: iso(saved.requestedAt),
  });
}

export function matchingStartedEvent(
  context: EventContext,
  saved: ServiceRequest,
): OutboxEventInput {
  requireState(saved.state, MATCHING_STARTED, ['MATCHING'], 'request');
  return envelope(
    context,
    MATCHING_STARTED,
    { type: REQUEST, id: saved.id },
    saved.stateChangedAt,
    {
      service_request_id: saved.id,
      state: saved.state,
    },
  );
}

export function matchCandidatesGeneratedEvent(
  context: EventContext,
  saved: ServiceRequest,
  candidateCount: number,
): OutboxEventInput {
  requireState(saved.state, MATCH_CANDIDATES_GENERATED, ['OFFERING'], 'request');
  if (!Number.isSafeInteger(candidateCount) || candidateCount < 1) {
    throw new TypeError('MATCH_CANDIDATES_GENERATED: no candidate was admitted');
  }
  return envelope(
    context,
    MATCH_CANDIDATES_GENERATED,
    { type: REQUEST, id: saved.id },
    saved.stateChangedAt,
    { service_request_id: saved.id, state: saved.state, candidate_count: candidateCount },
  );
}

/**
 * `MANUAL_DISPATCH_REQUIRED` v1. `ended`: the assignment the move ended, given only by the staff
 * takeover (FIX-FUL-008 D-10); the two optional fields then name it and its reason, which must be
 * `STAFF_TAKEOVER`, an end of this request.
 */
export function manualDispatchRequiredEvent(
  context: EventContext,
  saved: ServiceRequest,
  reasonCode: string,
  ended?: Assignment,
): OutboxEventInput {
  requireState(saved.state, MANUAL_DISPATCH_REQUIRED, ['MANUAL_DISPATCH'], 'request');
  if (
    ended !== undefined &&
    (ended.serviceRequestId !== saved.id ||
      ended.endedAt === null ||
      ended.endReason !== 'STAFF_TAKEOVER')
  ) {
    throw new TypeError('MANUAL_DISPATCH_REQUIRED: the ended assignment is not this takeover');
  }
  return envelope(
    context,
    MANUAL_DISPATCH_REQUIRED,
    { type: REQUEST, id: saved.id },
    saved.stateChangedAt,
    {
      service_request_id: saved.id,
      state: saved.state,
      reason_code: reasonCode,
      escalated_at: iso(saved.stateChangedAt),
      ...(ended === undefined
        ? {}
        : { ended_assignment_id: ended.id, assignment_end_reason: ended.endReason }),
    },
  );
}

/** `REQUEST_CLOSED_BEFORE_WORK` v1 (G-FUL-002-1, Q7a): staff closed the job; the homeowner is told. */
export function serviceRequestClosedBeforeWorkEvent(
  context: EventContext,
  saved: ServiceRequest,
  reasonCode: string,
): OutboxEventInput {
  requireState(saved.state, REQUEST_CLOSED_BEFORE_WORK, ['CANCELLED'], 'request');
  return envelope(
    context,
    REQUEST_CLOSED_BEFORE_WORK,
    { type: REQUEST, id: saved.id },
    saved.stateChangedAt,
    {
      service_request_id: saved.id,
      state: saved.state,
      reason_code: reasonCode,
      closed_at: iso(saved.stateChangedAt),
    },
  );
}

/** `HOMEOWNER_QUESTION_ASKED` v1 (G-ID-009-4, part 2): a question waits on the homeowner's page. */
export function homeownerQuestionAskedEvent(
  context: EventContext,
  saved: ServiceRequest,
  askedAt: Date,
): OutboxEventInput {
  requireState(saved.state, HOMEOWNER_QUESTION_ASKED, ['MANUAL_DISPATCH'], 'request');
  return envelope(context, HOMEOWNER_QUESTION_ASKED, { type: REQUEST, id: saved.id }, askedAt, {
    service_request_id: saved.id,
    asked_at: iso(askedAt),
  });
}

function offerEvent(
  context: EventContext,
  identity: FulfillmentEventIdentity,
  saved: JobOffer,
  state: JobOffer['state'],
  occurredAt: Date,
  extra: Readonly<Record<string, unknown>>,
): OutboxEventInput {
  requireState(saved.state, identity, [state], 'offer');
  return envelope(context, identity, { type: OFFER, id: saved.id }, occurredAt, {
    job_offer_id: saved.id,
    service_request_id: saved.serviceRequestId,
    technician_id: saved.technicianId,
    ...extra,
  });
}

export function jobOfferedEvent(context: EventContext, saved: JobOffer): OutboxEventInput {
  const offeredAt = present(saved.offeredAt, JOB_OFFERED, 'offered_at');
  const expiresAt = present(saved.expiresAt, JOB_OFFERED, 'expires_at');
  return offerEvent(context, JOB_OFFERED, saved, 'OFFERED', offeredAt, {
    offered_at: iso(offeredAt),
    expires_at: iso(expiresAt),
  });
}

export function jobAcceptedEvent(context: EventContext, saved: JobOffer): OutboxEventInput {
  const respondedAt = present(saved.respondedAt, JOB_ACCEPTED, 'responded_at');
  return offerEvent(context, JOB_ACCEPTED, saved, 'ACCEPTED', respondedAt, {
    responded_at: iso(respondedAt),
  });
}

export function jobDeclinedEvent(context: EventContext, saved: JobOffer): OutboxEventInput {
  const respondedAt = present(saved.respondedAt, JOB_DECLINED, 'responded_at');
  return offerEvent(context, JOB_DECLINED, saved, 'DECLINED', respondedAt, {
    responded_at: iso(respondedAt),
  });
}

export function jobOfferExpiredEvent(context: EventContext, saved: JobOffer): OutboxEventInput {
  const expiresAt = present(saved.expiresAt, JOB_OFFER_EXPIRED, 'expires_at');
  return offerEvent(context, JOB_OFFER_EXPIRED, saved, 'EXPIRED', saved.stateChangedAt, {
    expires_at: iso(expiresAt),
  });
}

export function technicianAssignedEvent(
  context: EventContext,
  saved: Assignment,
): OutboxEventInput {
  if (saved.endedAt !== null) {
    throw new TypeError('TECHNICIAN_ASSIGNED: the assignment is already ended');
  }
  return envelope(
    context,
    TECHNICIAN_ASSIGNED,
    { type: ASSIGNMENT, id: saved.id },
    saved.assignedAt,
    {
      assignment_id: saved.id,
      service_request_id: saved.serviceRequestId,
      technician_id: saved.technicianId,
      job_offer_id: saved.jobOfferId,
      assignment_source: saved.jobOfferId === null ? 'MANUAL_DISPATCH' : 'OFFER_ACCEPTED',
      assigned_at: iso(saved.assignedAt),
    },
  );
}

function appointmentEvent(
  context: EventContext,
  identity: FulfillmentEventIdentity,
  saved: Appointment,
  states: readonly Appointment['state'][],
  occurredAt: Date,
  extra: Readonly<Record<string, unknown>>,
): OutboxEventInput {
  requireState(saved.state, identity, states, 'appointment');
  return envelope(context, identity, { type: APPOINTMENT, id: saved.id }, occurredAt, {
    appointment_id: saved.id,
    service_request_id: saved.serviceRequestId,
    technician_id: saved.technicianId,
    ...extra,
  });
}

export function appointmentScheduledEvent(
  context: EventContext,
  saved: Appointment,
): OutboxEventInput {
  const starts = present(saved.windowStartsAt, APPOINTMENT_SCHEDULED, 'window start');
  const ends = present(saved.windowEndsAt, APPOINTMENT_SCHEDULED, 'window end');
  // the same transaction may already have confirmed it (a technician's own schedule is the confirming act)
  return appointmentEvent(
    context,
    APPOINTMENT_SCHEDULED,
    saved,
    ['SCHEDULED', 'CONFIRMED'],
    saved.stateChangedAt,
    {
      assignment_id: saved.assignmentId,
      window_starts_at: iso(starts),
      window_ends_at: iso(ends),
    },
  );
}

export function appointmentRescheduledEvent(
  context: EventContext,
  saved: Appointment,
  replacement: { readonly appointmentId: string; readonly side: RescheduleSide },
): OutboxEventInput {
  return appointmentEvent(
    context,
    APPOINTMENT_RESCHEDULED,
    saved,
    ['RESCHEDULED'],
    saved.stateChangedAt,
    {
      replacement_appointment_id: replacement.appointmentId,
      side: replacement.side,
      rescheduled_at: iso(saved.stateChangedAt),
    },
  );
}

export function appointmentCancelledEvent(
  context: EventContext,
  saved: Appointment,
): OutboxEventInput {
  const cancelledAt = present(saved.cancelledAt, APPOINTMENT_CANCELLED, 'cancelled_at');
  return appointmentEvent(context, APPOINTMENT_CANCELLED, saved, ['CANCELLED'], cancelledAt, {
    cancelled_at: iso(cancelledAt),
  });
}

export function technicianEnRouteEvent(
  context: EventContext,
  saved: Appointment,
): OutboxEventInput {
  const at = present(saved.enRouteAt, TECHNICIAN_EN_ROUTE, 'en_route_at');
  return appointmentEvent(context, TECHNICIAN_EN_ROUTE, saved, ['EN_ROUTE'], at, {
    en_route_at: iso(at),
  });
}

export function technicianArrivedEvent(
  context: EventContext,
  saved: Appointment,
): OutboxEventInput {
  const at = present(saved.arrivedAt, TECHNICIAN_ARRIVED, 'arrived_at');
  return appointmentEvent(context, TECHNICIAN_ARRIVED, saved, ['ARRIVED'], at, {
    arrived_at: iso(at),
  });
}
