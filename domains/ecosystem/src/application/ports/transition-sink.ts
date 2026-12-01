import type { Transaction } from '@fixora/platform-database';

import type { TransitionRecord } from '../../domain/state-machines/common.js';

/**
 * Where an Ecosystem command hands its transition records, inside its own transaction (FIX-ECO-002
 * plan D-12; the FIX-ENG-002 D-14 seam). Since FIX-ECO-004 (plan D-1) the composition uses the
 * outbox writer (`createOutboxTransitionSink`), so each event is written in the transaction of its
 * state change. A sink that throws rolls the command back.
 */
export interface TransitionContext {
  readonly operation: string;
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
}

export interface TransitionSink {
  /** `OUTBOX` since FIX-ECO-004; a test pins the kind the composition uses. */
  readonly kind: 'PENDING' | 'OUTBOX';
  record(
    tx: Transaction,
    records: readonly TransitionRecord[],
    context: TransitionContext,
  ): Promise<void>;
}

/**
 * Writes nothing and opens nothing: the FIX-ECO-002 window. Since FIX-ECO-004 no composition uses
 * it; a domain unit suite that asserts no event may still pass it explicitly.
 */
export const PENDING_TRANSITION_SINK: TransitionSink = Object.freeze({
  kind: 'PENDING' as const,
  record: () => Promise.resolve(),
});

/**
 * The event each record announces (specification section 9), for FIX-ECO-004's writer. `NO_EVENT`:
 * section 9 names none for the move, and none is invented. A record the map does not hold is the
 * writer's `TypeError`, so a new operation cannot ship without deciding its event.
 */
export const NO_EVENT = 'NO_EVENT';

export const EVENT_OF_RECORD: Readonly<Record<string, string>> = Object.freeze({
  'Partner:createPartner': 'PARTNER_CREATED',
  'Integration:createIntegration': NO_EVENT,
  'Integration:configureIntegration': 'INTEGRATION_CONFIGURED',
  'Integration:startIntegrationTest': NO_EVENT,
  'Integration:failIntegrationTest': NO_EVENT,
  'Integration:activateIntegration': 'INTEGRATION_ACTIVATED',
  'Integration:degradeIntegration': 'INTEGRATION_DEGRADED',
  // section 9 names no recovery event
  'Integration:recoverIntegration': NO_EVENT,
  'Integration:disableIntegration': 'INTEGRATION_DISABLED',
  'ExternalIdentifier:mapExternalIdentifier': 'EXTERNAL_IDENTIFIER_MAPPED',
  'ExternalCatalogReference:syncExternalCatalog': 'EXTERNAL_CATALOG_SYNCED',
  // the partner ingress writes the same per-reference fact (FIX-ECO-004 plan D-1)
  'ExternalCatalogReference:recordInboundWebhook': 'EXTERNAL_CATALOG_SYNCED',
  // FIX-ECO-004 (plan D-1): the delivery moves; section 9 names an event only for FAILED_FINAL
  'WebhookDelivery:dispatchDelivery': NO_EVENT,
  'WebhookDelivery:resendDelivery': NO_EVENT,
  'WebhookDelivery:acknowledgeDelivery': NO_EVENT,
  'WebhookDelivery:scheduleDeliveryRetry': NO_EVENT,
  'WebhookDelivery:failDelivery': 'WEBHOOK_DELIVERY_FAILED',
  'WebhookDelivery:refuseDeliveryBeforeSend': 'WEBHOOK_DELIVERY_FAILED',
  'WebhookDelivery:abandonDelivery': 'WEBHOOK_DELIVERY_FAILED',
});
