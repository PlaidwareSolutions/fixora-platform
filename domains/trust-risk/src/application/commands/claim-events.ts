import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  CLAIM_AGGREGATE,
  CLAIM_CLOSED,
  CLAIM_DECIDED,
  CLAIM_OPENED,
  type ClaimClosedPayloadV2,
  type ClaimDecidedPayloadV1,
  type ClaimOpenedPayloadV1,
  TRUST_RISK_PRODUCER,
} from '../../contracts/events.js';
import type { ClaimAggregate, ClaimOutcome, ClaimPerson } from '../../domain/aggregates/claim.js';

/**
 * The outbox inputs of `CLAIM_OPENED`, `CLAIM_DECIDED` and `CLAIM_CLOSED` (FIX-RISK-009 decision
 * D-8; `CLAIM_CLOSED` at version 2 since the withdrawal), built from the claim as the repository stored it. Pure: no clock, no I/O. The outbox mints
 * `event_id` and `recorded_at`, takes the correlation from the unit of work and validates the whole
 * envelope against the registered schema before any statement. The payloads carry identifiers, a
 * status and, once decided, the governed outcome code (classification `CONFIDENTIAL`): never free
 * text, a category, an amount, a party id, an operation id or evidence.
 */

function envelope(
  identity: { readonly eventType: string; readonly version: number },
  claim: ClaimAggregate,
  actor: ClaimPerson,
  at: Date,
  payload: Record<string, unknown>,
): OutboxEventInput {
  return {
    event_type: identity.eventType,
    event_version: identity.version,
    producer: TRUST_RISK_PRODUCER,
    aggregate_type: CLAIM_AGGREGATE,
    aggregate_id: claim.id,
    occurred_at: at,
    actor_type: actor.type,
    actor_id: actor.id,
    market_id: null,
    causation_id: null,
    // a copy as a plain object: the outbox takes a JSON record, not the named payload interface
    payload: { ...payload },
  };
}

function decided(claim: ClaimAggregate): ClaimOutcome {
  if (claim.outcome === null) throw new Error('a claim event after the decision needs its outcome');
  return claim.outcome;
}

/** `CLAIM_OPENED`: at the stored opening instant, by the opener. */
export function claimOpenedEvent(claim: ClaimAggregate): OutboxEventInput {
  const payload: ClaimOpenedPayloadV1 = {
    claim_id: claim.id,
    work_order_id: claim.workOrderId,
    service_request_id: claim.serviceRequestId,
    incident_id: claim.incidentId,
    status: 'OPEN',
  };
  return envelope(CLAIM_OPENED, claim, claim.openedBy, claim.createdAt, { ...payload });
}

/** `CLAIM_DECIDED`: at the stored instant of the step to `DECISION`, by the decider. */
export function claimDecidedEvent(
  claim: ClaimAggregate,
  actor: ClaimPerson,
  at: Date,
): OutboxEventInput {
  const outcome = decided(claim);
  const payload: ClaimDecidedPayloadV1 = {
    claim_id: claim.id,
    work_order_id: claim.workOrderId,
    service_request_id: claim.serviceRequestId,
    outcome_code: outcome.code,
    policy_version_id: outcome.policyVersionId,
    status: 'DECISION',
  };
  return envelope(CLAIM_DECIDED, claim, actor, at, { ...payload });
}

/**
 * `CLAIM_CLOSED` version 2, `DECIDED`: at the stored instant of the step `REMEDIATION -> CLOSED`, by
 * the person who closed it; both codes repeat the decision.
 */
export function claimClosedEvent(
  claim: ClaimAggregate,
  actor: ClaimPerson,
  at: Date,
): OutboxEventInput {
  const outcome = decided(claim);
  const payload: ClaimClosedPayloadV2 = {
    claim_id: claim.id,
    work_order_id: claim.workOrderId,
    service_request_id: claim.serviceRequestId,
    outcome_code: outcome.code,
    policy_version_id: outcome.policyVersionId,
    closed_reason: 'DECIDED',
    status: 'CLOSED',
  };
  return envelope(CLAIM_CLOSED, claim, actor, at, { ...payload });
}

/**
 * `CLAIM_CLOSED` version 2, `WITHDRAWN_IN_ERROR` (founder round 25, OD-RISK-009-04; round 31,
 * OD-RISK-009-05 option A): at the stored instant of the withdrawal step, by the person who withdrew
 * the claim; no outcome code and no list version. A claim with an outcome was decided and cannot be
 * withdrawn, so one here is a programming error, never an event.
 */
export function claimWithdrawnEvent(
  claim: ClaimAggregate,
  actor: ClaimPerson,
  at: Date,
): OutboxEventInput {
  if (claim.outcome !== null || claim.status !== 'CLOSED') {
    throw new Error('a withdrawal event needs a CLOSED claim without an outcome');
  }
  const payload: ClaimClosedPayloadV2 = {
    claim_id: claim.id,
    work_order_id: claim.workOrderId,
    service_request_id: claim.serviceRequestId,
    outcome_code: null,
    policy_version_id: null,
    closed_reason: 'WITHDRAWN_IN_ERROR',
    status: 'CLOSED',
  };
  return envelope(CLAIM_CLOSED, claim, actor, at, { ...payload });
}
