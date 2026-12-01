import type {
  ExposableEventKeyV1,
  ExternalCatalogSyncedPayloadV1,
  ExternalIdentifierMappedPayloadV1,
  IntegrationActivatedPayloadV1,
  IntegrationConfiguredPayloadV1,
  IntegrationDegradedPayloadV1,
  IntegrationDisabledPayloadV1,
  PartnerCreatedPayloadV1,
  WebhookDeliveryFailedPayloadV1,
} from '@fixora/event-types';
import type { OutboxEventInput } from '@fixora/platform-outbox';

import {
  ECOSYSTEM_EVENT_AGGREGATES,
  ECOSYSTEM_PRODUCER,
  type EcosystemEventIdentity,
  EXTERNAL_CATALOG_SYNCED,
  EXTERNAL_IDENTIFIER_MAPPED,
  INTEGRATION_ACTIVATED,
  INTEGRATION_CONFIGURED,
  INTEGRATION_DEGRADED,
  INTEGRATION_DISABLED,
  PARTNER_CREATED,
  WEBHOOK_DELIVERY_FAILED,
} from '../../contracts/events.js';
import type {
  ExternalCatalogReference,
  ExternalIdentifier,
  Integration,
  Partner,
  WebhookDelivery,
} from '../../domain/aggregates/model.js';
import { DELIVERY_FINAL_REASONS, type TransitionRecord } from '../../domain/state-machines/common.js';
import { isExposableEventKey } from '../../domain/value-objects/vocabulary.js';
import type { TransitionContext } from '../ports/transition-sink.js';

/**
 * The outbox inputs of the eight Ecosystem events (FIX-ECO-004 plan section 3, D-1), built from the
 * rows as the repositories saved them, inside the transaction of the state change. Pure: no clock,
 * no I/O. The outbox mints `event_id` and `recorded_at`, takes the correlation (and, inside a
 * consumer or job, the causation) from the unit of work and validates the envelope against the
 * registered schema before any statement. Payloads hold ids, closed codes and instants only. A
 * builder refuses a row or record that does not show the fact its event announces (a `TypeError`,
 * so the command fails closed and rolls back).
 */

export interface EventContext {
  readonly actor: TransitionContext['actor'];
}

function envelope(
  context: EventContext,
  identity: EcosystemEventIdentity,
  aggregate: { readonly type: string; readonly id: string },
  occurredAt: Date,
  payload: object,
): OutboxEventInput {
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: ECOSYSTEM_PRODUCER,
    aggregate_type: aggregate.type,
    aggregate_id: aggregate.id,
    occurred_at: occurredAt,
    actor_type: context.actor.type,
    actor_id: context.actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze({ ...payload }),
  });
}

const iso = (value: Date): string => value.toISOString();

function refuse(identity: EcosystemEventIdentity, what: string): never {
  throw new TypeError(`${identity.constant}: ${what}`);
}

/** The integration record must show the move its event announces, on the saved row. */
function assertMove(
  identity: EcosystemEventIdentity,
  record: TransitionRecord,
  integration: Integration,
  to: Integration['state'],
): void {
  if (record.aggregateId !== integration.id) refuse(identity, 'the record names another integration');
  if (record.to !== to || integration.state !== to) refuse(identity, `the integration is not ${to}`);
}

const integrationAggregate = (i: Integration) => ({
  type: ECOSYSTEM_EVENT_AGGREGATES.integration,
  id: i.id,
});

export function partnerCreatedEvent(context: EventContext, partner: Partner): OutboxEventInput {
  const payload: PartnerCreatedPayloadV1 = {
    partner_id: partner.id,
    created_at: iso(partner.createdAt),
  };
  return envelope(
    context,
    PARTNER_CREATED,
    { type: ECOSYSTEM_EVENT_AGGREGATES.partner, id: partner.id },
    partner.createdAt,
    payload,
  );
}

export function integrationConfiguredEvent(
  context: EventContext,
  record: TransitionRecord,
  integration: Integration,
): OutboxEventInput {
  assertMove(INTEGRATION_CONFIGURED, record, integration, 'CONFIGURED');
  const from = record.from;
  if (from !== 'DRAFT' && from !== 'FAILED' && from !== 'DISABLED') {
    refuse(INTEGRATION_CONFIGURED, 'the move did not start from DRAFT, FAILED or DISABLED');
  }
  const payload: IntegrationConfiguredPayloadV1 = {
    integration_id: integration.id,
    partner_id: integration.partnerId,
    previous_state: from,
    configured_at: iso(integration.stateChangedAt),
  };
  return envelope(
    context,
    INTEGRATION_CONFIGURED,
    integrationAggregate(integration),
    integration.stateChangedAt,
    payload,
  );
}

export function integrationActivatedEvent(
  context: EventContext,
  record: TransitionRecord,
  integration: Integration,
): OutboxEventInput {
  assertMove(INTEGRATION_ACTIVATED, record, integration, 'ACTIVE');
  const payload: IntegrationActivatedPayloadV1 = {
    integration_id: integration.id,
    partner_id: integration.partnerId,
    activated_at: iso(integration.stateChangedAt),
  };
  return envelope(
    context,
    INTEGRATION_ACTIVATED,
    integrationAggregate(integration),
    integration.stateChangedAt,
    payload,
  );
}

export function integrationDegradedEvent(
  context: EventContext,
  record: TransitionRecord,
  integration: Integration,
): OutboxEventInput {
  assertMove(INTEGRATION_DEGRADED, record, integration, 'DEGRADED');
  if (record.actor === undefined) refuse(INTEGRATION_DEGRADED, 'the record names no actor kind');
  const payload: IntegrationDegradedPayloadV1 = {
    integration_id: integration.id,
    partner_id: integration.partnerId,
    actor_kind: record.actor,
    degraded_at: iso(integration.stateChangedAt),
  };
  return envelope(
    context,
    INTEGRATION_DEGRADED,
    integrationAggregate(integration),
    integration.stateChangedAt,
    payload,
  );
}

export function integrationDisabledEvent(
  context: EventContext,
  record: TransitionRecord,
  integration: Integration,
): OutboxEventInput {
  assertMove(INTEGRATION_DISABLED, record, integration, 'DISABLED');
  const from = record.from;
  if (from !== 'ACTIVE' && from !== 'DEGRADED') {
    refuse(INTEGRATION_DISABLED, 'the move did not start from ACTIVE or DEGRADED');
  }
  const payload: IntegrationDisabledPayloadV1 = {
    integration_id: integration.id,
    partner_id: integration.partnerId,
    previous_state: from,
    disabled_at: iso(integration.stateChangedAt),
  };
  return envelope(
    context,
    INTEGRATION_DISABLED,
    integrationAggregate(integration),
    integration.stateChangedAt,
    payload,
  );
}

export function externalIdentifierMappedEvent(
  context: EventContext,
  identifier: ExternalIdentifier,
): OutboxEventInput {
  const payload: ExternalIdentifierMappedPayloadV1 = {
    external_identifier_id: identifier.id,
    partner_id: identifier.partnerId,
    subject_type: identifier.subjectType,
    partner_organization_id: identifier.partnerOrganizationId,
    mapped_at: iso(identifier.createdAt),
  };
  return envelope(
    context,
    EXTERNAL_IDENTIFIER_MAPPED,
    { type: ECOSYSTEM_EVENT_AGGREGATES.externalIdentifier, id: identifier.id },
    identifier.createdAt,
    payload,
  );
}

export function externalCatalogSyncedEvent(
  context: EventContext,
  reference: ExternalCatalogReference,
): OutboxEventInput {
  const payload: ExternalCatalogSyncedPayloadV1 = {
    catalog_reference_id: reference.id,
    partner_id: reference.partnerId,
    last_synced_at: iso(reference.lastSyncedAt),
  };
  return envelope(
    context,
    EXTERNAL_CATALOG_SYNCED,
    { type: ECOSYSTEM_EVENT_AGGREGATES.catalogReference, id: reference.id },
    reference.lastSyncedAt,
    payload,
  );
}

/** Every move into `FAILED_FINAL`: escalated for a person (OD-W10-14 A). */
export function webhookDeliveryFailedEvent(
  context: EventContext,
  record: TransitionRecord,
  delivery: WebhookDelivery,
): OutboxEventInput {
  if (record.aggregateId !== delivery.id) {
    refuse(WEBHOOK_DELIVERY_FAILED, 'the record names another delivery');
  }
  if (delivery.state !== 'FAILED_FINAL' || record.to !== 'FAILED_FINAL') {
    refuse(WEBHOOK_DELIVERY_FAILED, 'the delivery is not FAILED_FINAL');
  }
  const reason = record.finalReason;
  if (reason === undefined || !DELIVERY_FINAL_REASONS.includes(reason) || record.escalate !== true) {
    refuse(WEBHOOK_DELIVERY_FAILED, 'the record carries no final reason or no escalation');
  }
  if (!isExposableEventKey(delivery.eventType)) {
    refuse(WEBHOOK_DELIVERY_FAILED, 'the delivery carries an event that is never exposed');
  }
  const payload: WebhookDeliveryFailedPayloadV1 = {
    webhook_delivery_id: delivery.id,
    partner_id: delivery.partnerId,
    integration_id: delivery.integrationId,
    event_type: delivery.eventType as ExposableEventKeyV1,
    final_reason: reason,
    attempts_made: delivery.attemptsMade,
    escalate: true,
    failed_at: iso(delivery.stateChangedAt),
  };
  return envelope(
    context,
    WEBHOOK_DELIVERY_FAILED,
    { type: ECOSYSTEM_EVENT_AGGREGATES.delivery, id: delivery.id },
    delivery.stateChangedAt,
    payload,
  );
}
