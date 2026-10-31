/**
 * Test fixtures for @fixora/platform-events. Every identifier is a conspicuous fixture value; no
 * fixture is personal data or a credential. The envelope builder returns a fresh object per call.
 */
import type { EventEnvelope } from '@fixora/event-types';

export const FIXTURE_UUIDS = Object.freeze({
  event: '0f6a9a3e-6c2b-4f0e-9b1a-00000000f001',
  aggregate: '4d2c1b1a-0c9e-4a7f-8e2b-00000000f010',
  actor: '4d2c1b1a-0c9e-4a7f-8e2b-00000000f020',
  market: '9b8a7c6d-5e4f-4a3b-8c2d-00000000f200',
  correlation: '7c1d3e5f-2a4b-4c6d-8e0f-00000000f100',
  causation: '7c1d3e5f-2a4b-4c6d-8e0f-00000000f102',
});

export const CONSENT_PAYLOAD_SCHEMA: object = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:fixora:events:fixture:consent_granted:v1',
  type: 'object',
  additionalProperties: false,
  required: ['user_id', 'consent_type', 'effective_at'],
  properties: {
    user_id: { type: 'string', format: 'uuid' },
    consent_type: { type: 'string', pattern: '^[a-z][a-z0-9_]*$' },
    effective_at: { type: 'string', format: 'date-time' },
  },
};

export type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** A valid fixture envelope for `fixora.customer_identity.consent_granted` v1 under the fixture payload schema. */
export function consentGrantedEnvelope(
  overrides: Partial<Mutable<EventEnvelope>> = {},
): Mutable<EventEnvelope> {
  return {
    event_id: FIXTURE_UUIDS.event,
    event_type: 'fixora.customer_identity.consent_granted',
    event_version: 1,
    aggregate_type: 'User',
    aggregate_id: FIXTURE_UUIDS.aggregate,
    occurred_at: '2026-10-31T09:15:00Z',
    recorded_at: '2026-10-31T09:15:00.250Z',
    actor_type: 'homeowner',
    actor_id: FIXTURE_UUIDS.actor,
    market_id: null,
    correlation_id: FIXTURE_UUIDS.correlation,
    causation_id: null,
    payload: {
      user_id: FIXTURE_UUIDS.aggregate,
      consent_type: 'marketing_email',
      effective_at: '2026-10-31T09:15:00Z',
    },
    metadata: {
      producer: 'customer-identity',
      schema: 'fixora.customer_identity.consent_granted.v1',
    },
    ...overrides,
  };
}
