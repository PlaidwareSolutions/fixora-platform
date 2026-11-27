import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { assertValidEvent, findRepositoryRoot, validateEvent } from '@fixora/platform-events';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import { INCIDENT_OPENED } from '../../contracts/events.js';
import type { IncidentAggregate } from '../../domain/aggregates/incident.js';
import { incidentOpenedEvent } from './incident-events.js';
import { repositoryEventContracts } from './operations.test-support.js';

/*
 * FIX-RISK-007 (decision D-11): the registered contract of `INCIDENT_OPENED` v1. The example
 * validates, a payload missing a required field or carrying an extra one does not, a value outside
 * the token grammar or a closed set does not, and the producer builds the payload from a stored
 * incident whose whole envelope validates against the loaded contracts. The payload holds
 * identifiers, the governed reason code and an instant: never an operation id or free text. It is
 * CONFIDENTIAL because the reason code is a governed list's member, not a schema enumeration, and it
 * ties a safety or loss event to a work order. Runs under `pnpm test:contract` and `pnpm test`.
 */

const contracts = repositoryEventContracts();
const root = findRepositoryRoot(process.cwd()) ?? '';
const USER_ID = '4d2c1b1a-0c9e-4a7f-8e2b-000000070022';

function examples(): Record<string, unknown>[] {
  return JSON.parse(
    readFileSync(
      join(root, 'contracts/events/trust-risk/incident_opened.v1.examples.json'),
      'utf8',
    ),
  ) as Record<string, unknown>[];
}

function schema() {
  return JSON.parse(
    readFileSync(join(root, 'contracts/events/trust-risk/incident_opened.v1.schema.json'), 'utf8'),
  ) as {
    required: string[];
    properties: Record<string, { format?: string; enum?: string[]; pattern?: string }>;
  };
}

function envelopeOf(input: OutboxEventInput): Record<string, unknown> {
  return {
    event_id: randomUUID(),
    event_type: input.event_type,
    event_version: input.event_version,
    aggregate_type: input.aggregate_type,
    aggregate_id: input.aggregate_id,
    occurred_at: input.occurred_at.toISOString(),
    recorded_at: new Date().toISOString(),
    actor_type: input.actor_type,
    actor_id: input.actor_id,
    market_id: input.market_id,
    correlation_id: randomUUID(),
    causation_id: input.causation_id,
    payload: input.payload,
    metadata: {
      producer: input.producer,
      schema: `${input.event_type}.v${String(input.event_version)}`,
    },
  };
}

function incident(change: Partial<IncidentAggregate> = {}): IncidentAggregate {
  const at = new Date('2026-11-27T15:00:01.000Z');
  return Object.freeze({
    id: randomUUID(),
    workOrderId: randomUUID(),
    serviceRequestId: randomUUID(),
    reasonCode: 'TEST_REASON_A',
    reasonPolicyVersionId: randomUUID(),
    occurredAt: new Date('2026-11-27T14:30:00.000Z'),
    status: 'OPEN' as const,
    openedBy: { type: 'user' as const, id: USER_ID },
    operationId: randomUUID(),
    version: 1,
    createdAt: at,
    updatedAt: at,
    ...change,
  });
}

describe('FIX-RISK-007 the registered incident_opened contract', () => {
  test('is registered at version 1 as CONFIDENTIAL with the delivered-outbox-event retention class', () => {
    const registry = JSON.parse(
      readFileSync(join(root, 'contracts/events/registry.json'), 'utf8'),
    ) as { events: Record<string, unknown>[] };
    const entry = registry.events.find((e) => e.constant === INCIDENT_OPENED.constant);
    expect(entry).toMatchObject({
      event_type: 'fixora.trust_risk.incident_opened',
      owner: 'trust-risk',
      version: 1,
      status: 'registered',
      pii_classification: 'CONFIDENTIAL',
      retention_class: 'delivered-outbox-event',
    });
  });

  test('every example validates and is opened by a person', () => {
    const list = examples();
    expect(list.length).toBeGreaterThanOrEqual(1);
    for (const example of list) {
      expect(assertValidEvent(contracts, example).event_type).toBe(INCIDENT_OPENED.eventType);
      expect(example.actor_type).toBe('user');
    }
  });

  test('every required field is required and no field is added (the schema is strict)', () => {
    const { required, properties } = schema();
    expect(required.sort()).toEqual(Object.keys(properties).sort());
    const [example] = examples();
    if (example === undefined) throw new Error('no example');
    for (const field of required) {
      const payload = { ...(example.payload as Record<string, unknown>) };
      Reflect.deleteProperty(payload, field);
      expect(validateEvent(contracts, { ...example, payload }).ok, field).toBe(false);
    }
    for (const extra of [
      { description: 'a person slipped on the stairs' },
      { severity: 'HIGH' },
      { technician_id: randomUUID() },
    ]) {
      const payload = { ...(example.payload as Record<string, unknown>), ...extra };
      expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
    }
  });

  test.each([
    ['free text as a reason code', { reason_code: 'water on the floor' }],
    ['a lower-case reason code', { reason_code: 'water_damage' }],
    ['an over-long reason code', { reason_code: 'A'.repeat(65) }],
    ['a non-uuid incident id', { incident_id: 'incident-1' }],
    ['a non-uuid work order id', { work_order_id: 'wo-1' }],
    ['a status outside the closed set', { status: 'CLOSED' }],
    ['an occurrence that is not an instant', { incident_occurred_at: 'yesterday' }],
  ])('%s fails validation', (_label, change) => {
    const [example] = examples();
    if (example === undefined) throw new Error('no example');
    const payload = { ...(example.payload as Record<string, unknown>), ...change };
    expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
  });

  test('every string property is an id, an instant, a closed set or the token grammar (no free text)', () => {
    for (const [property, definition] of Object.entries(schema().properties)) {
      const bounded =
        definition.format === 'uuid' ||
        definition.format === 'date-time' ||
        definition.enum !== undefined ||
        definition.pattern === '^[A-Z][A-Z0-9_]{0,63}$';
      expect(bounded, property).toBe(true);
    }
  });
});

describe('FIX-RISK-007 the producer', () => {
  test('an opened incident builds a valid INCIDENT_OPENED, occurring when it was opened', () => {
    const opened = incident();
    const stored = assertValidEvent(contracts, envelopeOf(incidentOpenedEvent(opened)));
    expect(stored).toMatchObject({
      aggregate_type: 'Incident',
      aggregate_id: opened.id,
      actor_type: 'user',
      actor_id: USER_ID,
      market_id: null,
      occurred_at: '2026-11-27T15:00:01.000Z',
    });
    expect(stored.payload).toEqual({
      incident_id: opened.id,
      work_order_id: opened.workOrderId,
      service_request_id: opened.serviceRequestId,
      reason_code: 'TEST_REASON_A',
      policy_version_id: opened.reasonPolicyVersionId,
      status: 'OPEN',
      incident_occurred_at: '2026-11-27T14:30:00.000Z',
    });
  });

  test('the payload holds no operation id and no opener (redaction)', () => {
    const opened = incident();
    const text = JSON.stringify(incidentOpenedEvent(opened).payload);
    expect(text).not.toContain(opened.operationId);
    expect(text).not.toContain(USER_ID);
  });
});
