import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  COMPLAINT_AGGREGATE,
  COMPLAINT_OPENED,
  COMPLAINT_RESOLVED,
  type ComplaintOpenedPayloadV1,
  type ComplaintResolvedPayloadV1,
  TRUST_RISK_PRODUCER,
} from '../../contracts/events.js';
import type { ComplaintAggregate, ComplaintTransition } from '../../domain/aggregates/complaint.js';

/**
 * The outbox inputs of `COMPLAINT_OPENED` and `COMPLAINT_RESOLVED` (FIX-RISK-008 decision D-14),
 * built from the complaint as the repository stored it. Pure: no clock, no I/O. The outbox mints
 * `event_id` and `recorded_at`, takes the correlation from the unit of work and validates the whole
 * envelope against the registered schema before any statement. The payload carries identifiers, a
 * closed subject kind and the governed category code only (classification `CONFIDENTIAL`): never
 * free text, a severity, a party id, an operation id or evidence.
 */

function base(complaint: ComplaintAggregate) {
  return {
    complaint_id: complaint.id,
    work_order_id: complaint.workOrderId,
    service_request_id: complaint.serviceRequestId,
    subject_kind: complaint.subjectKind,
    category_code: complaint.categoryCode,
    policy_version_id: complaint.categoryPolicyVersionId,
  };
}

export function complaintOpenedEvent(complaint: ComplaintAggregate): OutboxEventInput {
  const payload: ComplaintOpenedPayloadV1 = { ...base(complaint), status: 'OPEN' };
  return {
    event_type: COMPLAINT_OPENED.eventType,
    event_version: COMPLAINT_OPENED.version,
    producer: TRUST_RISK_PRODUCER,
    aggregate_type: COMPLAINT_AGGREGATE,
    aggregate_id: complaint.id,
    occurred_at: complaint.createdAt,
    actor_type: complaint.openedBy.type,
    actor_id: complaint.openedBy.id,
    market_id: null,
    causation_id: null,
    // a copy as a plain object: the outbox takes a JSON record, not the named payload interface
    payload: { ...payload },
  };
}

/** `COMPLAINT_RESOLVED`, from the complaint after the step and the step's row (actor and instant). */
export function complaintResolvedEvent(
  complaint: ComplaintAggregate,
  transition: ComplaintTransition,
): OutboxEventInput {
  if (complaint.status !== 'RESOLVED' || transition.toStatus !== 'RESOLVED') {
    throw new TypeError('complaintResolvedEvent: the complaint must have just been resolved');
  }
  const payload: ComplaintResolvedPayloadV1 = { ...base(complaint), status: 'RESOLVED' };
  return {
    event_type: COMPLAINT_RESOLVED.eventType,
    event_version: COMPLAINT_RESOLVED.version,
    producer: TRUST_RISK_PRODUCER,
    aggregate_type: COMPLAINT_AGGREGATE,
    aggregate_id: complaint.id,
    occurred_at: transition.createdAt,
    actor_type: transition.actor.type,
    actor_id: transition.actor.id,
    market_id: null,
    causation_id: null,
    payload: { ...payload },
  };
}
