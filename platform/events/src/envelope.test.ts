/**
 * Envelope v1 (founder decision D3 / D-4, D-5) against the real
 * `contracts/events/envelope.v1.schema.json`, through a fixture event so only the envelope varies.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

import type { EventEnvelope } from '@fixora/event-types';

import { CONTRACTS_ROOT, UUID_A, fixtureEnvelope, fixtureEvents } from './test-support/fixtures.js';
import { createFixtureEventContracts } from './testing.js';
import { type EventValidator, createEventValidator } from './validate.js';

let validator: EventValidator;
beforeAll(async () => {
  validator = createEventValidator(
    await createFixtureEventContracts({ contractsRoot: CONTRACTS_ROOT, events: fixtureEvents() }),
  );
});

const issuesOf = (candidate: unknown): string[] => {
  const result = validator.validateEvent(candidate);
  return result.ok
    ? []
    : result.issues.map((issue) => `${issue.code} ${issue.path} ${issue.keyword}`);
};

const without = (key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fixtureEnvelope()).filter(([name]) => name !== key));

const FIELDS = [
  'event_id',
  'event_type',
  'event_version',
  'aggregate_type',
  'aggregate_id',
  'occurred_at',
  'recorded_at',
  'actor_type',
  'actor_id',
  'market_id',
  'correlation_id',
  'causation_id',
  'payload',
  'metadata',
];

describe('envelope v1 schema', () => {
  test('the fixture envelope is valid', () => {
    expect(issuesOf(fixtureEnvelope())).toEqual([]);
  });

  test('the schema and the EventEnvelope type have exactly the same fourteen keys', () => {
    const schema = JSON.parse(
      readFileSync(join(CONTRACTS_ROOT, 'envelope.v1.schema.json'), 'utf8'),
    ) as { required: string[]; properties: Record<string, unknown>; additionalProperties: unknown };
    const typeKeys: Record<keyof EventEnvelope, true> = {
      event_id: true,
      event_type: true,
      event_version: true,
      aggregate_type: true,
      aggregate_id: true,
      occurred_at: true,
      recorded_at: true,
      actor_type: true,
      actor_id: true,
      market_id: true,
      correlation_id: true,
      causation_id: true,
      payload: true,
      metadata: true,
    };
    expect([...schema.required].sort()).toEqual([...FIELDS].sort());
    expect(Object.keys(schema.properties).sort()).toEqual([...FIELDS].sort());
    expect(Object.keys(typeKeys).sort()).toEqual([...FIELDS].sort());
    expect(schema.additionalProperties).toBe(false);
  });

  test.each(FIELDS)('a missing %s is EVENT_ENVELOPE_INVALID at its pointer', (field) => {
    expect(issuesOf(without(field))).toEqual([`EVENT_ENVELOPE_INVALID /${field} required`]);
  });

  test.each([
    ['event_id', 'not-a-uuid', 'format'],
    ['event_id', 42, 'type'],
    ['event_type', 'fixora.Fixture.thing', 'pattern'],
    ['event_version', 0, 'minimum'],
    ['event_version', 1.5, 'type'],
    ['event_version', '1', 'type'],
    ['aggregate_type', '   ', 'pattern'],
    ['aggregate_id', 'x', 'format'],
    ['occurred_at', '2026-03-01T12:00:00', 'format'],
    ['recorded_at', 'yesterday', 'format'],
    ['actor_type', '', 'pattern'],
    ['actor_id', null, 'type'],
    ['actor_id', 'user-7', 'format'],
    ['payload', [], 'type'],
    ['payload', null, 'type'],
    ['metadata', 'fixture', 'type'],
  ])('%s = %j is EVENT_ENVELOPE_INVALID (%s)', (field, value, keyword) => {
    expect(issuesOf(fixtureEnvelope({ [field]: value }))).toEqual([
      `EVENT_ENVELOPE_INVALID /${field} ${keyword}`,
    ]);
  });

  test('the nested actor object is rejected: one wire format, flat actor fields only', () => {
    const nested = fixtureEnvelope({ actor: { type: 'homeowner', id: UUID_A } });
    delete nested.actor_type;
    delete nested.actor_id;
    expect(issuesOf(nested)).toEqual([
      'EVENT_ENVELOPE_INVALID /actor_type required',
      'EVENT_ENVELOPE_INVALID /actor_id required',
      'EVENT_ENVELOPE_INVALID  additionalProperties',
    ]);
    expect(issuesOf(fixtureEnvelope({ actor: { type: 'homeowner', id: UUID_A } }))).toEqual([
      'EVENT_ENVELOPE_INVALID  additionalProperties',
    ]);
  });

  test('an unknown top-level key is rejected', () => {
    expect(issuesOf(fixtureEnvelope({ tenant_id: UUID_A }))).toEqual([
      'EVENT_ENVELOPE_INVALID  additionalProperties',
    ]);
  });

  test('market_id: a UUID or null; never empty or another identifier', () => {
    expect(issuesOf(fixtureEnvelope({ market_id: UUID_A }))).toEqual([]);
    expect(issuesOf(fixtureEnvelope({ market_id: null }))).toEqual([]);
    expect(issuesOf(fixtureEnvelope({ market_id: '' }))).toEqual([
      'EVENT_ENVELOPE_INVALID /market_id format',
    ]);
    expect(issuesOf(fixtureEnvelope({ market_id: 'us-tx-austin' }))).toEqual([
      'EVENT_ENVELOPE_INVALID /market_id format',
    ]);
  });

  test('correlation_id: always a UUID, never null, empty or a wider identifier', () => {
    expect(issuesOf(fixtureEnvelope({ correlation_id: null }))).toEqual([
      'EVENT_ENVELOPE_INVALID /correlation_id type',
    ]);
    expect(issuesOf(fixtureEnvelope({ correlation_id: '' }))).toEqual([
      'EVENT_ENVELOPE_INVALID /correlation_id format',
    ]);
    // FIX-PLAT-002 accepts supplied identifiers up to 256 characters; the event contract does not.
    expect(issuesOf(fixtureEnvelope({ correlation_id: 'r'.repeat(256) }))).toEqual([
      'EVENT_ENVELOPE_INVALID /correlation_id format',
    ]);
  });

  test('causation_id: a UUID or null, present either way', () => {
    expect(issuesOf(fixtureEnvelope({ causation_id: UUID_A }))).toEqual([]);
    expect(issuesOf(fixtureEnvelope({ causation_id: null }))).toEqual([]);
    expect(issuesOf(fixtureEnvelope({ causation_id: 'req-123' }))).toEqual([
      'EVENT_ENVELOPE_INVALID /causation_id format',
    ]);
  });

  test('metadata is closed and requires producer and schema', () => {
    expect(
      issuesOf(
        fixtureEnvelope({
          metadata: { producer: 'fixture', schema: 'fixora.fixture.thing_happened.v1', trace: 'x' },
        }),
      ),
    ).toEqual(['EVENT_ENVELOPE_INVALID /metadata additionalProperties']);
    expect(issuesOf(fixtureEnvelope({ metadata: { producer: 'fixture' } }))).toEqual([
      'EVENT_ENVELOPE_INVALID /metadata/schema required',
    ]);
    expect(
      issuesOf(
        fixtureEnvelope({
          metadata: { producer: 'Fixture Domain', schema: 'fixora.fixture.thing_happened.v1' },
        }),
      ),
    ).toEqual(['EVENT_ENVELOPE_INVALID /metadata/producer pattern']);
  });

  test('timestamps keep their offsets; UTC is not mandated', () => {
    expect(issuesOf(fixtureEnvelope({ occurred_at: '2026-03-01T07:00:00-05:00' }))).toEqual([]);
  });
});
