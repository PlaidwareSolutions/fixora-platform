import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  SYSTEM_ACTORS,
  assertValidEvent,
  findRepositoryRoot,
  validateEvent,
} from '@fixora/platform-events';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import { ELIGIBILITY_BLOCK_CLEARED, ELIGIBILITY_BLOCK_CREATED } from '../../contracts/events.js';
import type { EligibilityBlockAggregate } from '../../domain/aggregates/eligibility-block.js';
import {
  eligibilityBlockClearedEvent,
  eligibilityBlockCreatedEvent,
} from './eligibility-block-events.js';
import { repositoryEventContracts } from './operations.test-support.js';

/*
 * FIX-RISK-010 (decisions D-7 and D-12): the registered contracts of `ELIGIBILITY_BLOCK_CREATED` and
 * `ELIGIBILITY_BLOCK_CLEARED` v1. The examples validate, an example missing a required field or
 * carrying an extra one does not, a value outside a closed set does not, and the producers build the
 * payloads from a stored block whose whole envelope validates against the loaded contracts (the
 * outbox validates the same way before any statement). The payloads hold identifiers, instants and
 * closed values: a sentinel in every other place a block could carry text never reaches them, and
 * the classification is INTERNAL because no property is caller-typed. Runs under
 * `pnpm test:contract` and `pnpm test`.
 */

const contracts = repositoryEventContracts();
const root = findRepositoryRoot(process.cwd()) ?? '';
const CONSUMER_ID =
  SYSTEM_ACTORS.entries.find((e) => e.key === 'trust-risk.credential-expired')?.actor_id ?? '';
const USER_ID = '4d2c1b1a-0c9e-4a7f-8e2b-000000010022';

type Name = 'eligibility_block_created' | 'eligibility_block_cleared';

function examples(name: Name): Record<string, unknown>[] {
  return JSON.parse(
    readFileSync(join(root, `contracts/events/trust-risk/${name}.v1.examples.json`), 'utf8'),
  ) as Record<string, unknown>[];
}

function schema(name: Name) {
  return JSON.parse(
    readFileSync(join(root, `contracts/events/trust-risk/${name}.v1.schema.json`), 'utf8'),
  ) as {
    required: string[];
    properties: Record<
      string,
      { format?: string; enum?: string[]; pattern?: string; maxLength?: number }
    >;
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

function block(change: Partial<EligibilityBlockAggregate> = {}): EligibilityBlockAggregate {
  const at = new Date('2026-11-08T15:00:01.000Z');
  return Object.freeze({
    id: randomUUID(),
    subject: { type: 'technician' as const, id: randomUUID() },
    reasonCode: 'CREDENTIAL_EXPIRED' as const,
    sourceEvent: { id: randomUUID(), type: 'fixora.marketplace_supply.credential_expired' },
    causeId: randomUUID(),
    operationId: randomUUID(),
    status: 'ACTIVE' as const,
    createdBy: { type: 'system' as const, id: CONSUMER_ID },
    clear: null,
    version: 1,
    createdAt: at,
    updatedAt: at,
    ...change,
  });
}

function cleared(change: Partial<EligibilityBlockAggregate> = {}): EligibilityBlockAggregate {
  const at = new Date('2026-11-09T09:30:00.000Z');
  return block({
    status: 'CLEARED',
    version: 2,
    clear: {
      reasonCode: 'CREDENTIAL_RENEWED',
      operationId: randomUUID(),
      by: { type: 'user', id: USER_ID },
      at,
    },
    ...change,
  });
}

const EVENTS = [
  ['eligibility_block_created', ELIGIBILITY_BLOCK_CREATED],
  ['eligibility_block_cleared', ELIGIBILITY_BLOCK_CLEARED],
] as const;

describe.each(EVENTS)('FIX-RISK-010 the registered %s contract', (name, identity) => {
  test('is registered at version 1 as INTERNAL with the delivered-outbox-event retention class', () => {
    const registry = JSON.parse(
      readFileSync(join(root, 'contracts/events/registry.json'), 'utf8'),
    ) as { events: Record<string, unknown>[] };
    const entry = registry.events.find((e) => e.constant === identity.constant);
    expect(entry).toMatchObject({
      event_type: `fixora.trust_risk.${name}`,
      owner: 'trust-risk',
      version: 1,
      status: 'registered',
      pii_classification: 'INTERNAL',
      retention_class: 'delivered-outbox-event',
    });
  });

  test('every example validates and a person and a consumer both appear', () => {
    const list = examples(name);
    expect(list.length).toBeGreaterThanOrEqual(2);
    for (const example of list) {
      expect(assertValidEvent(contracts, example).event_type).toBe(identity.eventType);
    }
    expect(list.some((e) => e.actor_type === 'user')).toBe(true);
  });

  test('every required field is required and no field is added (the schema is strict)', () => {
    const { required, properties } = schema(name);
    expect(required.sort()).toEqual(Object.keys(properties).sort());
    const [example] = examples(name);
    if (example === undefined) throw new Error('no example');
    for (const field of required) {
      const payload = { ...(example.payload as Record<string, unknown>) };
      Reflect.deleteProperty(payload, field);
      expect(validateEvent(contracts, { ...example, payload }).ok, field).toBe(false);
    }
    const extra = {
      ...(example.payload as Record<string, unknown>),
      credential_code: 'STATE_PLUMBING_LICENSE',
    };
    expect(validateEvent(contracts, { ...example, payload: extra }).ok).toBe(false);
  });

  test.each([
    ['a reason code outside the closed set', { reason_code: 'CREDENTIAL_REVOKED' }],
    ['free text as a reason code', { reason_code: 'licence lapsed' }],
    ['a subject type outside the closed set', { subject_type: 'household' }],
    ['a non-uuid block id', { eligibility_block_id: 'block-1' }],
    ['a non-uuid subject id', { subject_id: 'technician-1' }],
    ['a status outside the closed set', { status: 'EXPIRED' }],
  ])('%s fails validation', (_label, change) => {
    const [example] = examples(name);
    if (example === undefined) throw new Error('no example');
    const payload = { ...(example.payload as Record<string, unknown>), ...change };
    expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
  });

  test('every string property of the schema is an id, an instant or a closed set (INTERNAL honesty)', () => {
    for (const [property, definition] of Object.entries(schema(name).properties)) {
      const bounded =
        definition.format === 'uuid' ||
        definition.format === 'date-time' ||
        definition.enum !== undefined;
      expect(bounded, property).toBe(true);
    }
  });
});

describe('FIX-RISK-010 the producers', () => {
  test('a consumer block builds a valid ELIGIBILITY_BLOCK_CREATED and a manual one too', () => {
    const consumer = block();
    const stored = assertValidEvent(
      repositoryEventContracts(),
      envelopeOf(eligibilityBlockCreatedEvent(consumer)),
    );
    expect(stored).toMatchObject({
      aggregate_type: 'EligibilityBlock',
      aggregate_id: consumer.id,
      actor_type: 'system',
      actor_id: CONSUMER_ID,
      market_id: null,
    });
    expect(stored.payload).toEqual({
      eligibility_block_id: consumer.id,
      subject_type: 'technician',
      subject_id: consumer.subject.id,
      reason_code: 'CREDENTIAL_EXPIRED',
      status: 'ACTIVE',
      cause_id: consumer.causeId,
      source_event_id: consumer.sourceEvent?.id,
    });
    const manual = block({
      reasonCode: 'MANUAL_STAFF_BLOCK',
      sourceEvent: null,
      causeId: null,
      createdBy: { type: 'user', id: USER_ID },
    });
    const byPerson = assertValidEvent(
      repositoryEventContracts(),
      envelopeOf(eligibilityBlockCreatedEvent(manual)),
    );
    expect(byPerson).toMatchObject({ actor_type: 'user', actor_id: USER_ID });
    expect(byPerson.payload).toMatchObject({ cause_id: null, source_event_id: null });
  });

  test('a cleared block builds a valid ELIGIBILITY_BLOCK_CLEARED, occurring when it was cleared', () => {
    const subject = cleared();
    const input = eligibilityBlockClearedEvent(subject);
    const stored = assertValidEvent(repositoryEventContracts(), envelopeOf(input));
    expect(stored).toMatchObject({
      aggregate_type: 'EligibilityBlock',
      aggregate_id: subject.id,
      actor_type: 'user',
      actor_id: USER_ID,
      occurred_at: '2026-11-09T09:30:00.000Z',
    });
    expect(stored.payload).toEqual({
      eligibility_block_id: subject.id,
      subject_type: 'technician',
      subject_id: subject.subject.id,
      reason_code: 'CREDENTIAL_EXPIRED',
      clear_reason_code: 'CREDENTIAL_RENEWED',
      status: 'CLEARED',
      cleared_at: '2026-11-09T09:30:00.000Z',
    });
  });

  test('the cleared producer refuses a block that is not CLEARED', () => {
    expect(() => eligibilityBlockClearedEvent(block())).toThrow(TypeError);
  });

  test('the payloads hold no cause of a clear, operation id, actor or free text (redaction)', () => {
    const created = block();
    const clearedBlock = cleared();
    const createdText = JSON.stringify(eligibilityBlockCreatedEvent(created).payload);
    const clearedText = JSON.stringify(eligibilityBlockClearedEvent(clearedBlock).payload);
    expect(Object.keys(eligibilityBlockCreatedEvent(created).payload).sort()).toEqual([
      'cause_id',
      'eligibility_block_id',
      'reason_code',
      'source_event_id',
      'status',
      'subject_id',
      'subject_type',
    ]);
    expect(Object.keys(eligibilityBlockClearedEvent(clearedBlock).payload).sort()).toEqual(
      [
        'cleared_at',
        'clear_reason_code',
        'eligibility_block_id',
        'reason_code',
        'status',
        'subject_id',
        'subject_type',
      ].sort(),
    );
    for (const hidden of [created.operationId, CONSUMER_ID]) {
      expect(createdText).not.toContain(hidden);
    }
    for (const hidden of [
      clearedBlock.operationId,
      clearedBlock.clear?.operationId ?? 'unreachable',
      clearedBlock.causeId ?? 'unreachable',
      USER_ID,
      CONSUMER_ID,
    ]) {
      expect(clearedText).not.toContain(hidden);
    }
  });
});
