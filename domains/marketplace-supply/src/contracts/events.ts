/**
 * @fixora/domain-marketplace-supply - domain event contract (`contracts/events.ts`, the "./events" entry).
 *
 * The fourteen canonical events Marketplace Supply publishes (FIX-SUP-004, decisions D-1 to D-5):
 * their identities, producer and aggregate types, and the TypeScript shapes of their registered
 * payloads, which live in `@fixora/event-types` and are re-exported here so both paths agree. The
 * machine-readable contracts are `contracts/events/marketplace-supply/*.v1.schema.json`, registered
 * in `contracts/events/registry.json`; `@fixora/platform-events` validates a value against them,
 * and these types never make a value trustworthy by themselves. Types and constants only.
 *
 * Twelve are appended by the commands of FIX-SUP-002 in the transaction of their state change;
 * `CREDENTIAL_EXPIRING` and `CREDENTIAL_EXPIRED` by the expiration scans (decision D-7). Supply
 * consumes `POLICY_VERSION_ACTIVATED`, `ELIGIBILITY_BLOCK_CREATED` and `ELIGIBILITY_BLOCK_CLEARED`
 * (decision D-8); `CLAIM_OPENED` is consumed from FIX-RISK-009 on and records nothing (W6-C6);
 * `ACCOUNT_ERASURE_REQUESTED` since G-SUP-DEL-1, for the held report of the account-deletion run.
 */

export type {
  ContractorCreatedPayloadV1,
  CredentialExpiredPayloadV1,
  CredentialExpiringPayloadV1,
  CredentialRejectedPayloadV1,
  CredentialSubmittedPayloadV1,
  CredentialVerifiedPayloadV1,
  InsuranceRecordedPayloadV1,
  ServiceZoneChangedPayloadV1,
  SupplyCredentialKindV1,
  TechnicianActivatedPayloadV1,
  TechnicianApprovedPayloadV1,
  TechnicianAvailabilityChangedPayloadV1,
  TechnicianCreatedPayloadV1,
  TechnicianInvitedPayloadV1,
  TechnicianSuspendedPayloadV1,
} from '@fixora/event-types';

/** The identity of a registered event: its catalog constant, type and payload version. */
export interface SupplyEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: number;
}

const identity = (constant: string): SupplyEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.marketplace_supply.${constant.toLowerCase()}`,
    version: 1,
  });

export const CONTRACTOR_CREATED = identity('CONTRACTOR_CREATED');
export const TECHNICIAN_INVITED = identity('TECHNICIAN_INVITED');
export const TECHNICIAN_CREATED = identity('TECHNICIAN_CREATED');
export const CREDENTIAL_SUBMITTED = identity('CREDENTIAL_SUBMITTED');
export const CREDENTIAL_VERIFIED = identity('CREDENTIAL_VERIFIED');
export const CREDENTIAL_REJECTED = identity('CREDENTIAL_REJECTED');
export const CREDENTIAL_EXPIRING = identity('CREDENTIAL_EXPIRING');
export const CREDENTIAL_EXPIRED = identity('CREDENTIAL_EXPIRED');
export const INSURANCE_RECORDED = identity('INSURANCE_RECORDED');
export const TECHNICIAN_APPROVED = identity('TECHNICIAN_APPROVED');
export const TECHNICIAN_ACTIVATED = identity('TECHNICIAN_ACTIVATED');
export const TECHNICIAN_SUSPENDED = identity('TECHNICIAN_SUSPENDED');
export const TECHNICIAN_AVAILABILITY_CHANGED = identity('TECHNICIAN_AVAILABILITY_CHANGED');
export const SERVICE_ZONE_CHANGED = identity('SERVICE_ZONE_CHANGED');

/** The events of specification section 9, in its order. */
export const SUPPLY_EVENTS: readonly SupplyEventIdentity[] = Object.freeze([
  CONTRACTOR_CREATED,
  TECHNICIAN_INVITED,
  TECHNICIAN_CREATED,
  CREDENTIAL_SUBMITTED,
  CREDENTIAL_VERIFIED,
  CREDENTIAL_REJECTED,
  CREDENTIAL_EXPIRING,
  CREDENTIAL_EXPIRED,
  INSURANCE_RECORDED,
  TECHNICIAN_APPROVED,
  TECHNICIAN_ACTIVATED,
  TECHNICIAN_SUSPENDED,
  TECHNICIAN_AVAILABILITY_CHANGED,
  SERVICE_ZONE_CHANGED,
]);

/** The `producer` and registry owner of every Supply event. */
export const SUPPLY_PRODUCER = 'marketplace-supply';

/** The `aggregate_type` values of the Supply events (the aggregate roots of `operation-aggregates`). */
export const SUPPLY_AGGREGATES = Object.freeze({
  contractor: 'Contractor',
  technician: 'Technician',
  credential: 'Credential',
} as const);

/**
 * The events Supply consumes, by machine type. `CLAIM_OPENED` is consumed from FIX-RISK-009 on
 * (W6-C6, decision D-13) and records nothing.
 */
export const POLICY_VERSION_ACTIVATED_EVENT_TYPE = 'fixora.trust_risk.policy_version_activated';
export const ELIGIBILITY_BLOCK_CREATED_EVENT_TYPE = 'fixora.trust_risk.eligibility_block_created';
export const ELIGIBILITY_BLOCK_CLEARED_EVENT_TYPE = 'fixora.trust_risk.eligibility_block_cleared';
export const CLAIM_OPENED_EVENT_TYPE = 'fixora.trust_risk.claim_opened';
/**
 * Consumed since G-SUP-DEL-1 (reporting half): the account's erasure intent, on which the held
 * report of the ADR-0017 account-deletion run writes one audit row and nothing else.
 */
export const ACCOUNT_ERASURE_REQUESTED_EVENT_TYPE =
  'fixora.customer_identity.account_erasure_requested';
