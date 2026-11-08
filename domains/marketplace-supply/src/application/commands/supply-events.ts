import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  CONTRACTOR_CREATED,
  CREDENTIAL_EXPIRED,
  CREDENTIAL_EXPIRING,
  CREDENTIAL_REJECTED,
  CREDENTIAL_SUBMITTED,
  CREDENTIAL_VERIFIED,
  INSURANCE_RECORDED,
  SERVICE_ZONE_CHANGED,
  SUPPLY_AGGREGATES,
  SUPPLY_PRODUCER,
  type SupplyEventIdentity,
  TECHNICIAN_ACTIVATED,
  TECHNICIAN_APPROVED,
  TECHNICIAN_AVAILABILITY_CHANGED,
  TECHNICIAN_CREATED,
  TECHNICIAN_INVITED,
  TECHNICIAN_SUSPENDED,
} from '../../contracts/events.js';
import type {
  Contractor,
  Credential,
  InsuranceDetail,
  Technician,
} from '../../domain/aggregates/model.js';
import type { TechnicianTransitionRecord } from '../../domain/state-machines/technician-operations.js';

/**
 * The outbox inputs of the fourteen Marketplace Supply events (FIX-SUP-004 decisions D-1 to D-5),
 * built from the aggregates as the repositories saved them. Pure: no clock, no I/O. The outbox mints
 * `event_id` and `recorded_at`, takes the correlation from the unit of work and validates the whole
 * envelope against the registered schema before any statement (FIX-EVT-002). Payloads carry
 * identifiers, closed statuses, versions, counts, caller-supplied pattern-checked codes and instants: never a licence number,
 * a policy number, a carrier or legal name, an object key, a link or free text. A builder refuses a
 * record that is not in the state its event announces (a `TypeError`, so the command fails closed).
 */

/** Who acted (ADR-0012 R2 to R5): a user by internal id, or a registered scan actor. */
export interface EventActor {
  readonly type: 'user' | 'system';
  readonly id: string;
}

/** What every builder needs besides the saved record. */
export interface EventContext {
  readonly actor: EventActor;
  /** The server instant of the state change (D-4): the saved row's own timestamp, or the clock. */
  readonly occurredAt: Date;
}

function envelope(
  context: EventContext,
  identity: SupplyEventIdentity,
  aggregate: { readonly type: string; readonly id: string },
  payload: Readonly<Record<string, unknown>>,
): OutboxEventInput {
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: SUPPLY_PRODUCER,
    aggregate_type: aggregate.type,
    aggregate_id: aggregate.id,
    occurred_at: context.occurredAt,
    actor_type: context.actor.type,
    actor_id: context.actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze(payload),
  });
}

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

function requireStatus(
  actual: string,
  identity: SupplyEventIdentity,
  expected: string,
  what: string,
): void {
  if (actual !== expected) {
    throw new TypeError(`${identity.constant}: the ${what} is ${actual}, not ${expected}`);
  }
}

export function contractorCreatedEvent(
  context: EventContext,
  saved: Pick<Contractor, 'id' | 'version'>,
): OutboxEventInput {
  return envelope(
    context,
    CONTRACTOR_CREATED,
    { type: SUPPLY_AGGREGATES.contractor, id: saved.id },
    {
      contractor_id: saved.id,
      contractor_version: saved.version,
    },
  );
}

export function technicianInvitedEvent(context: EventContext, saved: Technician): OutboxEventInput {
  requireStatus(saved.status, TECHNICIAN_INVITED, 'INVITED', 'technician');
  return envelope(
    context,
    TECHNICIAN_INVITED,
    { type: SUPPLY_AGGREGATES.technician, id: saved.id },
    {
      technician_id: saved.id,
      contractor_id: saved.contractorId,
      status: 'INVITED',
      technician_version: saved.version,
    },
  );
}

export function technicianCreatedEvent(context: EventContext, saved: Technician): OutboxEventInput {
  requireStatus(saved.status, TECHNICIAN_CREATED, 'PROFILE_STARTED', 'technician');
  if (saved.userId === null) throw new TypeError('TECHNICIAN_CREATED: the technician has no user');
  return envelope(
    context,
    TECHNICIAN_CREATED,
    { type: SUPPLY_AGGREGATES.technician, id: saved.id },
    {
      technician_id: saved.id,
      contractor_id: saved.contractorId,
      user_id: saved.userId,
      status: 'PROFILE_STARTED',
      technician_version: saved.version,
    },
  );
}

function credentialEvent(
  context: EventContext,
  identity: SupplyEventIdentity,
  saved: Credential,
  status: Credential['status'],
  extra: Readonly<Record<string, unknown>> = {},
): OutboxEventInput {
  requireStatus(saved.status, identity, status, 'credential');
  return envelope(
    context,
    identity,
    { type: SUPPLY_AGGREGATES.credential, id: saved.id },
    {
      credential_id: saved.id,
      contractor_id: saved.contractorId,
      technician_id: saved.technicianId,
      kind: saved.kind,
      credential_code: saved.credentialCode,
      status,
      credential_version: saved.version,
      expires_at: iso(saved.expiresAt),
      ...extra,
    },
  );
}

export const credentialSubmittedEvent = (context: EventContext, saved: Credential) =>
  credentialEvent(context, CREDENTIAL_SUBMITTED, saved, 'SUBMITTED');

export const credentialVerifiedEvent = (context: EventContext, saved: Credential) =>
  credentialEvent(context, CREDENTIAL_VERIFIED, saved, 'VERIFIED');

export function credentialRejectedEvent(
  context: EventContext,
  saved: Credential,
): OutboxEventInput {
  if (saved.decisionReasonCode === null) {
    throw new TypeError('CREDENTIAL_REJECTED: the credential has no reason code');
  }
  return credentialEvent(context, CREDENTIAL_REJECTED, saved, 'REJECTED', {
    reason_code: saved.decisionReasonCode,
  });
}

export const credentialExpiringEvent = (context: EventContext, saved: Credential) =>
  credentialEvent(context, CREDENTIAL_EXPIRING, saved, 'EXPIRING');

export const credentialExpiredEvent = (context: EventContext, saved: Credential) =>
  credentialEvent(context, CREDENTIAL_EXPIRED, saved, 'EXPIRED');

/** Insurance is held by a contractor only; the carrier and the policy number never leave Supply. */
export function insuranceRecordedEvent(
  context: EventContext,
  saved: Credential,
  detail: Pick<InsuranceDetail, 'effectiveAt'>,
): OutboxEventInput {
  requireStatus(saved.status, INSURANCE_RECORDED, 'SUBMITTED', 'credential');
  if (saved.kind !== 'INSURANCE' || saved.technicianId !== null) {
    throw new TypeError('INSURANCE_RECORDED: an insurance credential is held by a contractor');
  }
  return envelope(
    context,
    INSURANCE_RECORDED,
    { type: SUPPLY_AGGREGATES.credential, id: saved.id },
    {
      credential_id: saved.id,
      contractor_id: saved.contractorId,
      credential_code: saved.credentialCode,
      status: 'SUBMITTED',
      credential_version: saved.version,
      effective_at: detail.effectiveAt.toISOString(),
      expires_at: iso(saved.expiresAt),
    },
  );
}

function technicianDecision(
  context: EventContext,
  identity: SupplyEventIdentity,
  saved: Technician,
  status: Technician['status'],
  transition: TechnicianTransitionRecord,
): OutboxEventInput {
  requireStatus(saved.status, identity, status, 'technician');
  return envelope(
    context,
    identity,
    { type: SUPPLY_AGGREGATES.technician, id: saved.id },
    {
      technician_id: saved.id,
      contractor_id: saved.contractorId,
      status,
      technician_version: saved.version,
      policy_name: transition.policyName,
      policy_version: transition.policyVersion,
    },
  );
}

export const technicianApprovedEvent = (
  context: EventContext,
  saved: Technician,
  transition: TechnicianTransitionRecord,
) => technicianDecision(context, TECHNICIAN_APPROVED, saved, 'APPROVED', transition);

export const technicianActivatedEvent = (
  context: EventContext,
  saved: Technician,
  transition: TechnicianTransitionRecord,
) => technicianDecision(context, TECHNICIAN_ACTIVATED, saved, 'ACTIVE', transition);

export function technicianSuspendedEvent(
  context: EventContext,
  saved: Technician,
  transition: TechnicianTransitionRecord,
): OutboxEventInput {
  requireStatus(saved.status, TECHNICIAN_SUSPENDED, 'SUSPENDED', 'technician');
  if (transition.reasonCode === null) {
    throw new TypeError('TECHNICIAN_SUSPENDED: the suspension has no reason code');
  }
  return envelope(
    context,
    TECHNICIAN_SUSPENDED,
    { type: SUPPLY_AGGREGATES.technician, id: saved.id },
    {
      technician_id: saved.id,
      contractor_id: saved.contractorId,
      previous_status: transition.from,
      status: 'SUSPENDED',
      reason_code: transition.reasonCode,
      technician_version: saved.version,
    },
  );
}

/** Supply intent only (invariant 5): the number of windows, never an assignment or the windows. */
export function technicianAvailabilityChangedEvent(
  context: EventContext,
  technician: Pick<Technician, 'id' | 'contractorId'>,
  change: { readonly windowCount: number; readonly technicianVersion: number },
): OutboxEventInput {
  return envelope(
    context,
    TECHNICIAN_AVAILABILITY_CHANGED,
    { type: SUPPLY_AGGREGATES.technician, id: technician.id },
    {
      technician_id: technician.id,
      contractor_id: technician.contractorId,
      window_count: change.windowCount,
      technician_version: change.technicianVersion,
    },
  );
}

export function serviceZoneChangedEvent(
  context: EventContext,
  change: {
    readonly contractorId: string;
    readonly technicianId: string | null;
    readonly zoneCount: number;
    readonly contractorVersion: number;
  },
): OutboxEventInput {
  return envelope(
    context,
    SERVICE_ZONE_CHANGED,
    { type: SUPPLY_AGGREGATES.contractor, id: change.contractorId },
    {
      contractor_id: change.contractorId,
      technician_id: change.technicianId,
      zone_count: change.zoneCount,
      contractor_version: change.contractorVersion,
    },
  );
}
