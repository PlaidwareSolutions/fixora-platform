import type { OutboxEventInput } from '@fixora/platform-outbox';

import type { PolicyVersionAggregate } from '../../domain/aggregates/policy-version.js';
import type { TransitionRecord } from '../../domain/state-machines/policy-version-transitions.js';
import {
  POLICY_VERSION_ACTIVATED,
  POLICY_VERSION_AGGREGATE,
  POLICY_VERSION_RETIRED,
  type PolicyVersionActivatedPayloadV1,
  type PolicyVersionRetiredBy,
  type PolicyVersionRetiredPayloadV1,
  type PolicyVersionScopePayload,
  TRUST_RISK_PRODUCER,
} from '../../contracts/events.js';

/**
 * The outbox inputs of the two Trust & Risk events (FIX-RISK-004, decisions D1 to D3), built from
 * the version as the lifecycle wrote it and its `TransitionRecord`. Pure: no clock, no I/O. The
 * outbox mints `event_id` and `recorded_at`, takes the correlation from the unit of work, replaces a
 * `null` causation with the unit of work's, and validates the whole envelope against the
 * registered schema before any statement (FIX-EVT-002). The payload carries identifiers, the
 * scope, the window and how the version was retired: never a parameter value, a reason text, a
 * context or personal data (Canonical Event Catalog sections 10 and 19).
 */

/** The two retirement paths of the payload's closed set (D1). */
const RETIRED_BY: readonly string[] = ['command', 'effective_window_closed'];

function scopePayload(version: PolicyVersionAggregate): PolicyVersionScopePayload {
  const { geography, trade } = version.scope;
  return {
    country: geography.country ?? null,
    state: geography.state ?? null,
    market: geography.market ?? null,
    service_region: geography.serviceRegion ?? null,
    ...(trade === undefined ? {} : { trade }),
  };
}

/** The window of a version that has been `ACTIVE`: its start is set; anything else is a bug. */
function windowOf(version: PolicyVersionAggregate): {
  readonly effective_from: string;
  readonly effective_to: string | null;
} {
  if (version.effectiveFrom === null) {
    throw new TypeError('a policy version event needs a version with an effective_from');
  }
  return {
    effective_from: version.effectiveFrom.toISOString(),
    effective_to: version.effectiveTo === null ? null : version.effectiveTo.toISOString(),
  };
}

/** The envelope fields both events share (D2). */
function envelope(
  version: PolicyVersionAggregate,
  record: TransitionRecord,
): Omit<OutboxEventInput, 'event_type' | 'event_version' | 'payload'> {
  if (record.versionId !== version.id) {
    throw new TypeError('a policy version event needs the record of the same version');
  }
  return {
    producer: TRUST_RISK_PRODUCER,
    aggregate_type: POLICY_VERSION_AGGREGATE,
    aggregate_id: version.id,
    occurred_at: record.at,
    actor_type: record.actor.type,
    actor_id: record.actor.id,
    market_id: version.scope.geography.market ?? null,
    causation_id: null,
  };
}

/** `POLICY_VERSION_ACTIVATED` v1 for the version an `activate` transition left `ACTIVE`. */
export function policyVersionActivatedEvent(
  version: PolicyVersionAggregate,
  record: TransitionRecord,
): OutboxEventInput {
  if (record.operation !== 'activate' || version.state !== 'ACTIVE') {
    throw new TypeError('POLICY_VERSION_ACTIVATED needs an activate transition to ACTIVE');
  }
  const closed = record.closedPredecessor;
  const payload: PolicyVersionActivatedPayloadV1 = {
    policy_version_id: version.id,
    policy_name: version.policyName,
    policy_version: version.label,
    scope: scopePayload(version),
    ...windowOf(version),
    closed_predecessor:
      closed === undefined
        ? null
        : {
            policy_version_id: closed.versionId,
            policy_version: closed.policyVersion,
            effective_to: closed.effectiveTo.toISOString(),
          },
  };
  return {
    event_type: POLICY_VERSION_ACTIVATED.eventType,
    event_version: POLICY_VERSION_ACTIVATED.version,
    ...envelope(version, record),
    // a copy as a plain object: the outbox takes a JSON record, not the named payload interface
    payload: { ...payload },
  };
}

/**
 * `POLICY_VERSION_RETIRED` v1 for the version a `retire` transition took from `ACTIVE` to
 * `RETIRED`. An abandonment (never `ACTIVE`) has no event (D3) and is refused here.
 */
export function policyVersionRetiredEvent(
  version: PolicyVersionAggregate,
  record: TransitionRecord,
  retiredBy: PolicyVersionRetiredBy,
): OutboxEventInput {
  if (record.operation !== 'retire' || record.before !== 'ACTIVE' || version.state !== 'RETIRED') {
    throw new TypeError('POLICY_VERSION_RETIRED needs a retire transition from ACTIVE');
  }
  if (!RETIRED_BY.includes(retiredBy)) {
    throw new TypeError('retiredBy must be command or effective_window_closed');
  }
  const payload: PolicyVersionRetiredPayloadV1 = {
    policy_version_id: version.id,
    policy_name: version.policyName,
    policy_version: version.label,
    scope: scopePayload(version),
    ...windowOf(version),
    retired_by: retiredBy,
  };
  return {
    event_type: POLICY_VERSION_RETIRED.eventType,
    event_version: POLICY_VERSION_RETIRED.version,
    ...envelope(version, record),
    // a copy as a plain object: the outbox takes a JSON record, not the named payload interface
    payload: { ...payload },
  };
}
