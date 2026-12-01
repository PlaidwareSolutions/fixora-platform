/**
 * The closed vocabularies of the `ecosystem` schema (FIX-ECO-001 decisions D-6, D-7, D-9 to D-11,
 * D-14). Each list is held equal to its named CHECK constraint of the `_ecosystem-foundation.sql` migration by the schema
 * suite. The integration and delivery states are those of Ecosystem specification section 5; the
 * moves between them are FIX-ECO-003's. A value no source defines is not here: adapter keys, sync
 * keys, external sources and reason codes stay opaque.
 */

export const INTEGRATION_STATES = Object.freeze([
  'DRAFT',
  'CONFIGURED',
  'TESTING',
  'ACTIVE',
  'FAILED',
  'DEGRADED',
  'DISABLED',
] as const);
export type IntegrationState = (typeof INTEGRATION_STATES)[number];

export const WEBHOOK_DELIVERY_STATES = Object.freeze([
  'PENDING',
  'SENT',
  'ACKNOWLEDGED',
  'RETRYING',
  'FAILED_FINAL',
] as const);
export type WebhookDeliveryState = (typeof WEBHOOK_DELIVERY_STATES)[number];

/** Decision D-7 (FIX-ECO-006: separate secrets each way). */
export const CREDENTIAL_PURPOSES = Object.freeze([
  'OUTBOUND_SIGNING',
  'INBOUND_VERIFICATION',
] as const);
export type CredentialPurpose = (typeof CREDENTIAL_PURPOSES)[number];

/**
 * Decision D-10 (OD-W10-12 A, OD-W10-04 A): the entitlement keys, which are also the only event
 * types a delivery may carry, are Ecosystem's own eight canonical events of specification section 9,
 * so no other domain's event can be entitled or delivered. The outer bound only: the health subset
 * and the test event are FIX-ECO-004's (G-ECO-001-2).
 */
export const ENTITLEMENT_KEYS = Object.freeze([
  'PARTNER_CREATED',
  'INTEGRATION_CONFIGURED',
  'INTEGRATION_ACTIVATED',
  'INTEGRATION_DEGRADED',
  'INTEGRATION_DISABLED',
  'EXTERNAL_IDENTIFIER_MAPPED',
  'WEBHOOK_DELIVERY_FAILED',
  'EXTERNAL_CATALOG_SYNCED',
] as const);
export type EntitlementKey = (typeof ENTITLEMENT_KEYS)[number];

/**
 * Decision D-11 (OD-W10-04 A; outline G-12): what an external identifier may map. Ecosystem's own
 * records only: no person, household, property, equipment or job.
 */
export const EXTERNAL_SUBJECT_TYPES = Object.freeze(['PARTNER', 'PARTNER_ORGANIZATION'] as const);
export type ExternalSubjectType = (typeof EXTERNAL_SUBJECT_TYPES)[number];

/**
 * FIX-ECO-002 D-5, D-6: the classified answer of a connection test, held equal to
 * `integrations_last_test_outcome_check`. `AMBIGUOUS` is never a pass (Constitution section 23).
 */
export const INTEGRATION_TEST_OUTCOMES = Object.freeze(['PASSED', 'REFUSED', 'AMBIGUOUS'] as const);
export type IntegrationTestOutcome = (typeof INTEGRATION_TEST_OUTCOMES)[number];

/** The aggregates an operation id is recorded against (decision D-14). */
export const OPERATION_AGGREGATES = Object.freeze([
  'Partner',
  'Integration',
  'WebhookDelivery',
  'PartnerEntitlement',
  'ExternalIdentifier',
  'ExternalCatalogReference',
  'SyncCheckpoint',
] as const);
export type OperationAggregate = (typeof OPERATION_AGGREGATES)[number];

const member =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

export const isIntegrationState = member(INTEGRATION_STATES);
export const isWebhookDeliveryState = member(WEBHOOK_DELIVERY_STATES);
export const isCredentialPurpose = member(CREDENTIAL_PURPOSES);
export const isEntitlementKey = member(ENTITLEMENT_KEYS);
export const isExternalSubjectType = member(EXTERNAL_SUBJECT_TYPES);
export const isOperationAggregate = member(OPERATION_AGGREGATES);
export const isIntegrationTestOutcome = member(INTEGRATION_TEST_OUTCOMES);
