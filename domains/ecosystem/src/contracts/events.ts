/**
 * @fixora/domain-ecosystem - domain event contract (`contracts/events.ts`).
 *
 * The "./events" entry point of the exports map. Since FIX-ECO-004 (plan section 3) the domain
 * publishes the eight registered events of specification section 9, version 1, written through the
 * transactional outbox in the transaction of their state change; their payloads are typed in
 * `@fixora/event-types` (`ecosystem.ts`) and their contracts are
 * `contracts/events/ecosystem/*.v1.schema.json`.
 *
 * Consumed: since G-ECO-DEL-1 (reporting half) `ACCOUNT_ERASURE_REQUESTED` (the held report); since
 * FIX-ECO-004 (plan section 5; OD-W10-04 A) Ecosystem's own integration-health events, delivered to
 * entitled partners.
 */

export interface EcosystemEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: 1;
}

const identity = (constant: string): EcosystemEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.ecosystem.${constant.toLowerCase()}`,
    version: 1 as const,
  });

export const ECOSYSTEM_PRODUCER = 'ecosystem';

export const PARTNER_CREATED = identity('PARTNER_CREATED');
export const INTEGRATION_CONFIGURED = identity('INTEGRATION_CONFIGURED');
export const INTEGRATION_ACTIVATED = identity('INTEGRATION_ACTIVATED');
export const INTEGRATION_DEGRADED = identity('INTEGRATION_DEGRADED');
export const INTEGRATION_DISABLED = identity('INTEGRATION_DISABLED');
export const EXTERNAL_IDENTIFIER_MAPPED = identity('EXTERNAL_IDENTIFIER_MAPPED');
export const WEBHOOK_DELIVERY_FAILED = identity('WEBHOOK_DELIVERY_FAILED');
export const EXTERNAL_CATALOG_SYNCED = identity('EXTERNAL_CATALOG_SYNCED');

/** The eight registered events, in the specification's order. */
export const ECOSYSTEM_EVENTS: readonly EcosystemEventIdentity[] = Object.freeze([
  PARTNER_CREATED,
  INTEGRATION_CONFIGURED,
  INTEGRATION_ACTIVATED,
  INTEGRATION_DEGRADED,
  INTEGRATION_DISABLED,
  EXTERNAL_IDENTIFIER_MAPPED,
  WEBHOOK_DELIVERY_FAILED,
  EXTERNAL_CATALOG_SYNCED,
]);

/** The aggregate types the events name. */
export const ECOSYSTEM_EVENT_AGGREGATES = Object.freeze({
  partner: 'Partner',
  integration: 'Integration',
  externalIdentifier: 'ExternalIdentifier',
  catalogReference: 'ExternalCatalogReference',
  delivery: 'WebhookDelivery',
} as const);

export const CONSUMED_EVENT_TYPES = Object.freeze({
  ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
  // FIX-ECO-004 (plan section 5): the integration-health subset, delivered to entitled partners
  INTEGRATION_ACTIVATED: INTEGRATION_ACTIVATED.eventType,
  INTEGRATION_DEGRADED: INTEGRATION_DEGRADED.eventType,
  INTEGRATION_DISABLED: INTEGRATION_DISABLED.eventType,
} as const);
