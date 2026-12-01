import type { WebhookDelivery } from '../../domain/aggregates/model.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import {
  type ExposableEventKey,
  isExposableEventKey,
} from '../../domain/value-objects/vocabulary.js';

/**
 * The partner webhook contract, version 1 (FIX-ECO-004 plan section 4, D-6, D-7;
 * `contracts/partner-webhooks/partner-webhook.v1.schema.json`). The signed body is rebuilt on every
 * attempt from the delivery's own typed columns, so nothing of a body is stored and nothing in it can
 * be personal text (G-ECO-DEL-1): uuids, one exposable key and one instant, in a fixed key order, so
 * every attempt of a delivery signs the same bytes. Its version is the partner contract's own,
 * independent of the internal envelope and payload versions.
 */

export const PARTNER_CONTRACT = 'fixora.partner-webhook';
export const PARTNER_CONTRACT_VERSION = 1;

export interface PartnerWebhookBodyV1 {
  readonly contract: typeof PARTNER_CONTRACT;
  readonly contract_version: typeof PARTNER_CONTRACT_VERSION;
  readonly delivery_id: string;
  readonly event_id: string;
  readonly event_type: ExposableEventKey;
  readonly occurred_at: string;
  readonly data: { readonly partner_id: string; readonly integration_id: string };
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const BODY_KEYS = [
  'contract',
  'contract_version',
  'delivery_id',
  'event_id',
  'event_type',
  'occurred_at',
  'data',
] as const;

function refuse(what: string): never {
  throw new TypeError(`partner webhook body: ${what}`);
}

/**
 * Refuses any body that is not exactly the version 1 shape: every string is a uuid, the exposable
 * key, the contract name or an instant. A test breaks it by hand (plan section 11).
 */
export function assertPartnerBody(body: unknown): asserts body is PartnerWebhookBodyV1 {
  if (typeof body !== 'object' || body === null) refuse('not an object');
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== BODY_KEYS.length || BODY_KEYS.some((key, i) => keys[i] !== key)) {
    refuse('the keys are not the contract keys in their order');
  }
  if (record.contract !== PARTNER_CONTRACT) refuse('contract');
  if (record.contract_version !== PARTNER_CONTRACT_VERSION) refuse('contract_version');
  if (!isUuid(record.delivery_id)) refuse('delivery_id');
  if (!isUuid(record.event_id)) refuse('event_id');
  if (!isExposableEventKey(record.event_type)) refuse('event_type');
  if (typeof record.occurred_at !== 'string' || !INSTANT.test(record.occurred_at)) {
    refuse('occurred_at');
  }
  const data = record.data;
  if (typeof data !== 'object' || data === null) refuse('data');
  const fields = Object.keys(data);
  if (fields.length !== 2 || fields[0] !== 'partner_id' || fields[1] !== 'integration_id') {
    refuse('data keys');
  }
  const values = data as Record<string, unknown>;
  if (!isUuid(values.partner_id) || !isUuid(values.integration_id)) refuse('data ids');
}

/** The body of one delivery; a delivery without its subject columns has no body. */
export function partnerWebhookBody(delivery: WebhookDelivery): PartnerWebhookBodyV1 {
  if (delivery.subjectIntegrationId === null || delivery.sourceOccurredAt === null) {
    refuse('the delivery records no subject');
  }
  const body = {
    contract: PARTNER_CONTRACT,
    contract_version: PARTNER_CONTRACT_VERSION,
    delivery_id: delivery.id,
    event_id: delivery.sourceEventId,
    event_type: delivery.eventType,
    occurred_at: delivery.sourceOccurredAt.toISOString(),
    data: { partner_id: delivery.partnerId, integration_id: delivery.subjectIntegrationId },
  };
  assertPartnerBody(body);
  return Object.freeze(body);
}

/** The bytes signed and sent: the same on every attempt of a delivery. */
export function partnerWebhookBytes(delivery: WebhookDelivery): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(partnerWebhookBody(delivery)));
}
