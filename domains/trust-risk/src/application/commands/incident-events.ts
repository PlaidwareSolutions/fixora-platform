import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  INCIDENT_AGGREGATE,
  INCIDENT_OPENED,
  type IncidentOpenedPayloadV1,
  TRUST_RISK_PRODUCER,
} from '../../contracts/events.js';
import type { IncidentAggregate } from '../../domain/aggregates/incident.js';

/**
 * The outbox input of `INCIDENT_OPENED` (FIX-RISK-007 decision D-11), built from the incident as the
 * repository stored it. Pure: no clock, no I/O. The outbox mints `event_id` and `recorded_at`, takes
 * the correlation from the unit of work and validates the whole envelope against the registered
 * schema before any statement. The payload carries identifiers, the governed reason code and an
 * instant only (classification `CONFIDENTIAL`): never free text, a severity, a party id, an operation
 * id or evidence.
 */
export function incidentOpenedEvent(incident: IncidentAggregate): OutboxEventInput {
  const payload: IncidentOpenedPayloadV1 = {
    incident_id: incident.id,
    work_order_id: incident.workOrderId,
    service_request_id: incident.serviceRequestId,
    reason_code: incident.reasonCode,
    policy_version_id: incident.reasonPolicyVersionId,
    status: 'OPEN',
    incident_occurred_at: incident.occurredAt.toISOString(),
  };
  return {
    event_type: INCIDENT_OPENED.eventType,
    event_version: INCIDENT_OPENED.version,
    producer: TRUST_RISK_PRODUCER,
    aggregate_type: INCIDENT_AGGREGATE,
    aggregate_id: incident.id,
    occurred_at: incident.createdAt,
    actor_type: incident.openedBy.type,
    actor_id: incident.openedBy.id,
    market_id: null,
    causation_id: null,
    // a copy as a plain object: the outbox takes a JSON record, not the named payload interface
    payload: { ...payload },
  };
}
