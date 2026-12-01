import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';
import { isRecord } from '@fixora/shared-types';

import {
  INTEGRATION_ACTIVATED,
  INTEGRATION_DEGRADED,
  INTEGRATION_DISABLED,
} from '../../contracts/events.js';
import type {
  EntitlementRepository,
  Integration,
  IntegrationRepository,
  WebhookDeliveryRepository,
} from '../../domain/aggregates/model.js';
import { assertDeliveryCreatable } from '../../domain/state-machines/invariant-rules.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import {
  type ExposableEventKey,
  isExposableEventKey,
} from '../../domain/value-objects/vocabulary.js';

/**
 * The delivery consumers (FIX-ECO-004 plan section 5, D-2, D-3, D-8; OD-W10-04 A, OD-W10-12 A). One
 * consumer per exposed health event, each run by the worker router under `consumeOnce`, so a
 * redelivered or republished envelope writes nothing a second time; inside its own transaction it:
 *
 * 1. reads the partner's CURRENT entitlement for the event's key `FOR SHARE` (a concurrent
 *    revocation waits for this transaction, and a revocation that committed first is seen), and
 *    writes nothing without one: an unentitled event is never delivered;
 * 2. refuses a key outside `EXPOSABLE_EVENT_KEYS` even if an entitlement for it exists;
 * 3. creates one `PENDING` delivery per unretired endpoint of every operating integration of that
 *    same partner (never another partner), each under `assertDeliveryCreatable` with the entitlement
 *    read in this transaction; `webhook_deliveries_event_key` makes a second create for the same
 *    event and endpoint write nothing.
 *
 * It never calls a partner: the attempt is `DeliverWebhook`'s, on the integration lane (D-13), so a
 * partner that is down cannot hold up this or any other consumer. Nothing is stored of the event but
 * its id, its instant and the integration it is about (D-7).
 */

export interface DeliveryConsumerRuntime {
  readonly entitlements: Pick<EntitlementRepository, 'findCurrentEntitlement'>;
  readonly integrations: Pick<
    IntegrationRepository,
    'loadIntegration' | 'listOperatingIntegrations' | 'listWebhookEndpoints'
  >;
  readonly deliveries: Pick<WebhookDeliveryRepository, 'createDeliveryForEvent'>;
  readonly logger: Logger;
  readonly counter: Counter;
}

export const ECOSYSTEM_DELIVERIES_COUNTER = defineCounter({
  name: 'ecosystem.deliveries.created',
  unit: '1',
  description:
    'Ecosystem webhook deliveries created by the delivery consumers, by consumer and effect.',
  labels: ['consumer', 'effect'],
});

/** The consumer names; each is also the registered system actor key (registry version 38, placeholder). */
export const DELIVERY_CONSUMERS = Object.freeze({
  INTEGRATION_ACTIVATED: 'ecosystem.deliver-integration-activated',
  INTEGRATION_DEGRADED: 'ecosystem.deliver-integration-degraded',
  INTEGRATION_DISABLED: 'ecosystem.deliver-integration-disabled',
} as const);

/** The page size of the read of one partner's operating integrations; every page is read. */
export const PARTNER_INTEGRATIONS_LIMIT = 100;

interface HealthFact {
  readonly integrationId: string;
  readonly partnerId: string;
  readonly occurredAt: Date;
}

function healthFactOf(event: EventEnvelope): HealthFact {
  const payload: unknown = event.payload;
  if (!isRecord(payload) || !isUuid(payload.integration_id) || !isUuid(payload.partner_id)) {
    throw new TypeError(`${event.event_type}: the payload names no integration and partner`);
  }
  const occurredAt = new Date(event.occurred_at);
  if (Number.isNaN(occurredAt.getTime())) {
    throw new TypeError(`${event.event_type}: occurred_at is not an instant`);
  }
  if (!isUuid(event.event_id)) throw new TypeError(`${event.event_type}: event_id is not a uuid`);
  return { integrationId: payload.integration_id, partnerId: payload.partner_id, occurredAt };
}

export async function createDeliveriesForEvent(
  runtime: DeliveryConsumerRuntime,
  tx: Transaction,
  key: ExposableEventKey,
  event: EventEnvelope,
): Promise<{ readonly effect: ConsumerEffect; readonly created: number }> {
  if (!isExposableEventKey(key)) throw new TypeError(`${String(key)} is never exposed`);
  const fact = healthFactOf(event);
  const subject = await runtime.integrations.loadIntegration(tx, fact.integrationId);
  if (subject?.partnerId !== fact.partnerId) {
    throw new TypeError(`${event.event_type}: the integration is not the partner's`);
  }
  // 1. the current entitlement, read FOR SHARE in this transaction (OD-W10-12 A)
  const entitlement = await runtime.entitlements.findCurrentEntitlement(tx, fact.partnerId, key, {
    lock: 'share',
  });
  if (entitlement === undefined) return { effect: 'skipped', created: 0 };
  // 3. every unretired endpoint of every operating integration of the same partner, every page
  const integrations: Integration[] = [];
  for (;;) {
    const last = integrations.at(-1);
    const page = await runtime.integrations.listOperatingIntegrations(tx, {
      partnerId: fact.partnerId,
      limit: PARTNER_INTEGRATIONS_LIMIT,
      ...(last === undefined ? {} : { after: { createdAt: last.createdAt, id: last.id } }),
    });
    integrations.push(...page);
    if (page.length < PARTNER_INTEGRATIONS_LIMIT) break;
  }
  let created = 0;
  for (const integration of integrations) {
    if (integration.partnerId !== fact.partnerId) {
      throw new TypeError('listOperatingIntegrations returned another partner');
    }
    const endpoints = await runtime.integrations.listWebhookEndpoints(tx, integration.id);
    for (const endpoint of endpoints) {
      if (endpoint.retiredAt !== null) continue;
      const candidate = {
        partnerId: fact.partnerId,
        eventType: key,
        partnerEntitlementId: entitlement.id,
      };
      assertDeliveryCreatable(candidate, entitlement);
      const result = await runtime.deliveries.createDeliveryForEvent(tx, {
        ...candidate,
        integrationId: integration.id,
        webhookEndpointId: endpoint.id,
        sourceEventId: event.event_id,
        subjectIntegrationId: fact.integrationId,
        sourceOccurredAt: fact.occurredAt,
      });
      if (result.created) created += 1;
    }
  }
  return { effect: created > 0 ? 'applied' : 'skipped', created };
}

function consumerOf(
  runtime: DeliveryConsumerRuntime,
  key: 'INTEGRATION_ACTIVATED' | 'INTEGRATION_DEGRADED' | 'INTEGRATION_DISABLED',
  eventType: string,
): EventConsumer {
  const name = DELIVERY_CONSUMERS[key];
  return defineEventConsumer({
    name,
    eventType,
    versions: [1],
    async handle(tx, event) {
      const { effect, created } = await createDeliveriesForEvent(runtime, tx, key, event);
      try {
        runtime.counter.add(created, { consumer: name, effect });
        runtime.logger.info('ecosystem deliveries created', {
          consumer: name,
          effect,
          created,
          event_id: event.event_id,
        });
      } catch {
        // telemetry never fails the work
      }
      return effect;
    },
  });
}

export function createDeliveryConsumers(
  runtime: DeliveryConsumerRuntime,
): readonly EventConsumer[] {
  return Object.freeze([
    consumerOf(runtime, 'INTEGRATION_ACTIVATED', INTEGRATION_ACTIVATED.eventType),
    consumerOf(runtime, 'INTEGRATION_DEGRADED', INTEGRATION_DEGRADED.eventType),
    consumerOf(runtime, 'INTEGRATION_DISABLED', INTEGRATION_DISABLED.eventType),
  ]);
}
