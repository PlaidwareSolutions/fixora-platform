import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { assertValidEvent, findRepositoryRoot, validateEvent } from '@fixora/platform-events';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import { COMPLAINT_OPENED, COMPLAINT_RESOLVED } from '../../contracts/events.js';
import type { ComplaintAggregate, ComplaintTransition } from '../../domain/aggregates/complaint.js';
import { complaintOpenedEvent, complaintResolvedEvent } from './complaint-events.js';
import { repositoryEventContracts } from './operations.test-support.js';

/*
 * FIX-RISK-008 (decision D-14): the registered contracts of `COMPLAINT_OPENED` v1 and
 * `COMPLAINT_RESOLVED` v1. The examples validate, a payload missing a required field or carrying an
 * extra one does not, a value outside the token grammar or a closed set does not, and the producers
 * build payloads whose whole envelope validates against the loaded contracts. The payloads hold
 * identifiers, a closed subject kind and the governed category code: never an operation id, an actor
 * id or free text. Both are CONFIDENTIAL. Runs under `pnpm test:contract` and `pnpm test`.
 */

const contracts = repositoryEventContracts();
const root = findRepositoryRoot(process.cwd()) ?? '';
const OPENER = '4d2c1b1a-0c9e-4a7f-8e2b-000000080022';
const RESOLVER = '4d2c1b1a-0c9e-4a7f-8e2b-000000080023';

const EVENTS = [
  { identity: COMPLAINT_OPENED, file: 'complaint_opened', status: 'OPEN' },
  { identity: COMPLAINT_RESOLVED, file: 'complaint_resolved', status: 'RESOLVED' },
] as const;

function examples(file: string): Record<string, unknown>[] {
  return JSON.parse(
    readFileSync(join(root, `contracts/events/trust-risk/${file}.v1.examples.json`), 'utf8'),
  ) as Record<string, unknown>[];
}

function schema(file: string) {
  return JSON.parse(
    readFileSync(join(root, `contracts/events/trust-risk/${file}.v1.schema.json`), 'utf8'),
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

function complaint(change: Partial<ComplaintAggregate> = {}): ComplaintAggregate {
  const at = new Date('2026-11-27T15:00:01.000Z');
  return Object.freeze({
    id: randomUUID(),
    workOrderId: randomUUID(),
    serviceRequestId: randomUUID(),
    subjectKind: 'CONTRACTOR' as const,
    categoryCode: 'TEST_CATEGORY_A',
    categoryPolicyVersionId: randomUUID(),
    status: 'OPEN' as const,
    openedBy: { type: 'user' as const, id: OPENER },
    operationId: randomUUID(),
    version: 1,
    createdAt: at,
    updatedAt: at,
    ...change,
  });
}

function resolution(of: ComplaintAggregate): ComplaintTransition {
  return Object.freeze({
    id: randomUUID(),
    complaintId: of.id,
    fromStatus: 'RESOLUTION_PENDING' as const,
    toStatus: 'RESOLVED' as const,
    actor: { type: 'user' as const, id: RESOLVER },
    operationId: randomUUID(),
    createdAt: new Date('2026-11-27T16:00:01.000Z'),
  });
}

describe.each(EVENTS)(
  'FIX-RISK-008 the registered $file contract',
  ({ identity, file, status }) => {
    test('is registered at version 1 as CONFIDENTIAL with the delivered-outbox-event retention class', () => {
      const registry = JSON.parse(
        readFileSync(join(root, 'contracts/events/registry.json'), 'utf8'),
      ) as { events: Record<string, unknown>[] };
      const entry = registry.events.find((e) => e.constant === identity.constant);
      expect(entry).toMatchObject({
        event_type: identity.eventType,
        owner: 'trust-risk',
        version: 1,
        status: 'registered',
        pii_classification: 'CONFIDENTIAL',
        retention_class: 'delivered-outbox-event',
      });
    });

    test('every example validates, is made by a person and carries its one status', () => {
      const list = examples(file);
      expect(list.length).toBeGreaterThanOrEqual(1);
      for (const example of list) {
        expect(assertValidEvent(contracts, example).event_type).toBe(identity.eventType);
        expect(example.actor_type).toBe('user');
        expect((example.payload as Record<string, unknown>).status).toBe(status);
      }
    });

    test('every field is required and no field is added (the schema is strict)', () => {
      const { required, properties } = schema(file);
      expect(required.sort()).toEqual(Object.keys(properties).sort());
      const [example] = examples(file);
      if (example === undefined) throw new Error('no example');
      for (const field of required) {
        const payload = { ...(example.payload as Record<string, unknown>) };
        Reflect.deleteProperty(payload, field);
        expect(validateEvent(contracts, { ...example, payload }).ok, field).toBe(false);
      }
      for (const extra of [
        { description: 'the technician was rude' },
        { severity: 'HIGH' },
        { technician_id: randomUUID() },
        { outcome: 'REFUND' },
      ]) {
        const payload = { ...(example.payload as Record<string, unknown>), ...extra };
        expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
      }
    });

    test.each([
      ['free text as a category code', { category_code: 'late and rude' }],
      ['a lower-case category code', { category_code: 'late_arrival' }],
      ['an over-long category code', { category_code: 'A'.repeat(65) }],
      ['a subject kind outside the closed set', { subject_kind: 'HOMEOWNER' }],
      ['a non-uuid complaint id', { complaint_id: 'complaint-1' }],
      ['a non-uuid work order id', { work_order_id: 'wo-1' }],
      ['another status', { status: 'CLOSED' }],
    ])('%s fails validation', (_label, change) => {
      const [example] = examples(file);
      if (example === undefined) throw new Error('no example');
      const payload = { ...(example.payload as Record<string, unknown>), ...change };
      expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
    });

    test('every string property is an id, a closed set or the token grammar (no free text)', () => {
      for (const [property, definition] of Object.entries(schema(file).properties)) {
        const bounded =
          definition.format === 'uuid' ||
          definition.enum !== undefined ||
          definition.pattern === '^[A-Z][A-Z0-9_]{0,63}$';
        expect(bounded, property).toBe(true);
      }
    });
  },
);

describe('FIX-RISK-008 the producers', () => {
  test('an opened complaint builds a valid COMPLAINT_OPENED by its opener, when it was opened', () => {
    const opened = complaint();
    const stored = assertValidEvent(contracts, envelopeOf(complaintOpenedEvent(opened)));
    expect(stored).toMatchObject({
      aggregate_type: 'Complaint',
      aggregate_id: opened.id,
      actor_type: 'user',
      actor_id: OPENER,
      market_id: null,
      occurred_at: '2026-11-27T15:00:01.000Z',
    });
    expect(stored.payload).toEqual({
      complaint_id: opened.id,
      work_order_id: opened.workOrderId,
      service_request_id: opened.serviceRequestId,
      subject_kind: 'CONTRACTOR',
      category_code: 'TEST_CATEGORY_A',
      policy_version_id: opened.categoryPolicyVersionId,
      status: 'OPEN',
    });
  });

  test('a resolved complaint builds a valid COMPLAINT_RESOLVED by the resolver, at the step', () => {
    const resolved = complaint({ status: 'RESOLVED', version: 5 });
    const step = resolution(resolved);
    const stored = assertValidEvent(contracts, envelopeOf(complaintResolvedEvent(resolved, step)));
    expect(stored).toMatchObject({
      aggregate_type: 'Complaint',
      aggregate_id: resolved.id,
      actor_id: RESOLVER,
      occurred_at: '2026-11-27T16:00:01.000Z',
    });
    expect(stored.payload.status).toBe('RESOLVED');
  });

  test('COMPLAINT_RESOLVED refuses a complaint that was not just resolved', () => {
    const open = complaint();
    expect(() => complaintResolvedEvent(open, resolution(open))).toThrow(TypeError);
  });

  test('no payload holds the operation id or an actor id (redaction)', () => {
    const resolved = complaint({ status: 'RESOLVED' });
    const step = resolution(resolved);
    for (const input of [complaintOpenedEvent(resolved), complaintResolvedEvent(resolved, step)]) {
      const text = JSON.stringify(input.payload);
      expect(text).not.toContain(resolved.operationId);
      expect(text).not.toContain(step.operationId);
      expect(text).not.toContain(OPENER);
      expect(text).not.toContain(RESOLVER);
    }
  });
});
