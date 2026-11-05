import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  RISK_FINDING_AGGREGATE,
  RISK_FINDING_CREATED,
  type RiskFindingCreatedPayloadV1,
  TRUST_RISK_PRODUCER,
} from '../../contracts/events.js';
import type { RiskFindingAggregate } from '../../domain/aggregates/risk-finding.js';

/**
 * The outbox input of `RISK_FINDING_CREATED` (FIX-RISK-006 decision D-6), built from the finding as
 * the repository stored it. Pure: no clock, no I/O. The outbox mints `event_id` and `recorded_at`,
 * takes the correlation and the causation from the unit of work (a consumer's causation is the
 * event it is applying) and validates the whole envelope against the registered schema before any
 * statement. The payload carries identifiers and closed values only: never a reason, an answer, a
 * transcript, a media reference or the source event's payload.
 */
export function riskFindingCreatedEvent(finding: RiskFindingAggregate): OutboxEventInput {
  const payload: RiskFindingCreatedPayloadV1 = {
    risk_finding_id: finding.id,
    subject_type: finding.subject.type,
    subject_id: finding.subject.id,
    kind: finding.kind,
    severity: finding.severity,
    status: finding.status,
    policy_version_id: finding.policyVersionId,
    source_event_id: finding.sourceEvent?.id ?? null,
  };
  return {
    event_type: RISK_FINDING_CREATED.eventType,
    event_version: RISK_FINDING_CREATED.version,
    producer: TRUST_RISK_PRODUCER,
    aggregate_type: RISK_FINDING_AGGREGATE,
    aggregate_id: finding.id,
    occurred_at: finding.createdAt,
    actor_type: finding.createdBy.type,
    actor_id: finding.createdBy.id,
    market_id: null,
    causation_id: null,
    // a copy as a plain object: the outbox takes a JSON record, not the named payload interface
    payload: { ...payload },
  };
}
