import { randomUUID } from 'node:crypto';

import type {
  CredentialReference,
  Integration,
  PartnerEntitlement,
  WebhookDelivery,
} from '../aggregates/model.js';
import type { IntegrationState, WebhookDeliveryState } from '../value-objects/vocabulary.js';
import type { DeliveryFacts } from './invariant-rules.js';

/** Loaded-aggregate stand-ins for the pure rules (test-only). */

export const at = new Date('2026-12-01T12:00:00.000Z');

const PARTNER = randomUUID();
const INTEGRATION = randomUUID();

export function integration(state: IntegrationState, version = 3): Integration {
  return Object.freeze({
    id: INTEGRATION,
    partnerId: PARTNER,
    adapterKey: 'scripted-partner',
    state,
    stateChangedAt: at,
    version,
    lastTestOutcome: null,
    lastTestedAt: null,
    createdAt: at,
    updatedAt: at,
  });
}

export function entitlement(overrides: Partial<PartnerEntitlement> = {}): PartnerEntitlement {
  return Object.freeze({
    id: ENTITLEMENT,
    partnerId: PARTNER,
    entitlementKey: 'INTEGRATION_DEGRADED',
    grantedByUserId: randomUUID(),
    grantReasonCode: 'SCRIPTED_TEST',
    grantedAt: at,
    revokedByUserId: null,
    revokeReasonCode: null,
    revokedAt: null,
    version: 1,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  });
}

const ENTITLEMENT = randomUUID();

export function revokedEntitlement(): PartnerEntitlement {
  return entitlement({
    revokedByUserId: randomUUID(),
    revokeReasonCode: 'PARTNER_OFFBOARDED',
    revokedAt: at,
    version: 2,
  });
}

export function delivery(state: WebhookDeliveryState, version = 2): WebhookDelivery {
  return Object.freeze({
    id: DELIVERY,
    partnerId: PARTNER,
    integrationId: INTEGRATION,
    webhookEndpointId: ENDPOINT,
    partnerEntitlementId: ENTITLEMENT,
    eventType: 'INTEGRATION_DEGRADED',
    sourceEventId: SOURCE_EVENT,
    state,
    stateChangedAt: at,
    version,
    attemptsMade: state === 'PENDING' ? 0 : 1,
    lastAttemptedAt: state === 'PENDING' ? null : at,
    nextAttemptAt: state === 'RETRYING' ? at : null,
    subjectIntegrationId: INTEGRATION,
    sourceOccurredAt: at,
    createdAt: at,
    updatedAt: at,
  });
}

const DELIVERY = randomUUID();
const ENDPOINT = randomUUID();
const SOURCE_EVENT = randomUUID();

/** Facts under which a delivery may be attempted: its integration operates, its entitlement is current. */
export function deliverableFacts(state: IntegrationState = 'ACTIVE'): DeliveryFacts {
  return Object.freeze({
    integration: Object.freeze({ id: INTEGRATION, state }),
    entitlement: entitlement(),
  });
}

export const STAFF = Object.freeze({ kind: 'STAFF' as const });
export const AUTOMATION = Object.freeze({ kind: 'AUTOMATION' as const });

export const PASSED_TEST = Object.freeze({ healthy: true });
export const FAILED_TEST = Object.freeze({ healthy: false });

/** FIX-ECO-006 D-8 outcome shapes. */
export const ANSWERS = Object.freeze({
  acknowledged: Object.freeze({ kind: 'ACKNOWLEDGED', status: 204 }),
  timeout: Object.freeze({ kind: 'AMBIGUOUS', reason: 'TIMEOUT' }),
  lostAnswer: Object.freeze({ kind: 'AMBIGUOUS', reason: 'LOST_ANSWER' }),
  invalidAnswer: Object.freeze({ kind: 'AMBIGUOUS', reason: 'INVALID_ANSWER' }),
  notDelivered: Object.freeze({ kind: 'NOT_DELIVERED', reason: 'RETRYABLE_STATUS', status: 503 }),
  rejected: Object.freeze({ kind: 'REJECTED', reason: 'STATUS', status: 410 }),
});

export const RETRY = Object.freeze({ maxAttempts: 3 });

export function credentialReference(): CredentialReference {
  return Object.freeze({
    id: randomUUID(),
    integrationId: INTEGRATION,
    purpose: 'OUTBOUND_SIGNING',
    webhookEndpointId: ENDPOINT,
    variableName: 'INTEGRATION_SECRET_NEEDLE_7F3A',
    registeredAt: at,
    retiredAt: null,
    createdAt: at,
  });
}
