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

import { RISK_FINDING_CREATED } from '../../contracts/events.js';
import type { RiskFindingAggregate } from '../../domain/aggregates/risk-finding.js';
import { repositoryEventContracts } from './operations.test-support.js';
import { riskFindingCreatedEvent } from './risk-finding-events.js';

/*
 * FIX-RISK-006 AC-05 (decision D-6): the registered contract of `RISK_FINDING_CREATED` v1. The
 * examples validate, an example missing a required field or carrying an extra one does not, a value
 * outside a closed set does not, and the producer builds the payload from a stored finding whose
 * whole envelope validates against the loaded contracts (the outbox validates the same way before
 * any statement). The payload holds identifiers and closed values: a sentinel in every other place
 * a finding could carry text never reaches it. Runs under `pnpm test:contract` and `pnpm test`.
 */

const contracts = repositoryEventContracts();
const root = findRepositoryRoot(process.cwd()) ?? '';
const CONSUMER_ID =
  SYSTEM_ACTORS.entries.find((e) => e.key === 'trust-risk.safety-escalated')?.actor_id ?? '';

function examples(): Record<string, unknown>[] {
  return JSON.parse(
    readFileSync(
      join(root, 'contracts/events/trust-risk/risk_finding_created.v1.examples.json'),
      'utf8',
    ),
  ) as Record<string, unknown>[];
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

function finding(change: Partial<RiskFindingAggregate> = {}): RiskFindingAggregate {
  const at = new Date('2026-11-06T16:00:01.000Z');
  return Object.freeze({
    id: randomUUID(),
    subject: { type: 'diagnostic_case', id: randomUUID() },
    kind: 'SAFETY_ESCALATION',
    severity: 'unclassified',
    policyVersionId: null,
    sourceEvent: { id: randomUUID(), type: 'fixora.diagnosis_ai.safety_escalated' },
    causeId: randomUUID(),
    operationId: randomUUID(),
    status: 'OPEN',
    createdBy: { type: 'system' as const, id: CONSUMER_ID },
    version: 1,
    createdAt: at,
    updatedAt: at,
    ...change,
  });
}

describe('FIX-RISK-006 AC-05: the registered RISK_FINDING_CREATED contract', () => {
  test('the contract is registered at version 1 with its two registry fields', () => {
    const registry = JSON.parse(
      readFileSync(join(root, 'contracts/events/registry.json'), 'utf8'),
    ) as {
      events: Record<string, unknown>[];
    };
    const entry = registry.events.find((e) => e.constant === RISK_FINDING_CREATED.constant);
    expect(entry).toMatchObject({
      event_type: 'fixora.trust_risk.risk_finding_created',
      version: 1,
      status: 'registered',
      pii_classification: 'INTERNAL',
      retention_class: 'delivered-outbox-event',
    });
  });

  test('every example validates, including one recorded by a person with no source event', () => {
    const list = examples();
    expect(list.length).toBeGreaterThanOrEqual(2);
    for (const example of list) {
      expect(assertValidEvent(contracts, example).event_type).toBe(RISK_FINDING_CREATED.eventType);
    }
    expect(
      list.some((e) => (e.payload as { source_event_id: unknown }).source_event_id === null),
    ).toBe(true);
  });

  test.each([
    'risk_finding_id',
    'subject_type',
    'subject_id',
    'kind',
    'severity',
    'status',
    'policy_version_id',
    'source_event_id',
  ])('an example without payload.%s fails validation', (field) => {
    const [example] = examples();
    if (example === undefined) throw new Error('no example');
    const payload = { ...(example.payload as Record<string, unknown>) };
    Reflect.deleteProperty(payload, field);
    expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
  });

  test.each([
    ['an extra field (case content)', { transcript: 'the furnace smells of gas' }],
    ['a kind outside the closed set', { kind: 'FRAUD_SIGNAL' }],
    ['a status outside the closed set', { status: 'RESOLVED' }],
    ['a severity that is not a token', { severity: 'High Risk' }],
    ['a non-uuid finding id', { risk_finding_id: 'finding-1' }],
    ['a subject type that is not a token', { subject_type: 'Diagnostic Case' }],
  ])('%s fails validation', (_name, change) => {
    const [example] = examples();
    if (example === undefined) throw new Error('no example');
    const payload = { ...(example.payload as Record<string, unknown>), ...change };
    expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
  });

  test('the producer builds a valid event from a consumer finding and from a reviewer finding', () => {
    const consumer = finding();
    const stored = assertValidEvent(contracts, envelopeOf(riskFindingCreatedEvent(consumer)));
    expect(stored).toMatchObject({
      aggregate_type: 'RiskFinding',
      aggregate_id: consumer.id,
      actor_type: 'system',
      actor_id: CONSUMER_ID,
      market_id: null,
    });
    expect(stored.payload).toEqual({
      risk_finding_id: consumer.id,
      subject_type: 'diagnostic_case',
      subject_id: consumer.subject.id,
      kind: 'SAFETY_ESCALATION',
      severity: 'unclassified',
      status: 'OPEN',
      policy_version_id: null,
      source_event_id: consumer.sourceEvent?.id,
    });

    const reviewer = finding({
      sourceEvent: null,
      causeId: null,
      createdBy: { type: 'user' as const, id: randomUUID() },
    });
    const byPerson = assertValidEvent(contracts, envelopeOf(riskFindingCreatedEvent(reviewer)));
    expect(byPerson).toMatchObject({ actor_type: 'user', actor_id: reviewer.createdBy.id });
    expect(byPerson.payload).toMatchObject({ source_event_id: null });
  });

  test('the payload holds no cause, operation id, actor or free text (redaction)', () => {
    const subject = finding();
    const input = riskFindingCreatedEvent(subject);
    const text = JSON.stringify(input.payload);
    expect(Object.keys(input.payload).sort()).toEqual([
      'kind',
      'policy_version_id',
      'risk_finding_id',
      'severity',
      'source_event_id',
      'status',
      'subject_id',
      'subject_type',
    ]);
    for (const hidden of [subject.causeId, subject.operationId, CONSUMER_ID]) {
      expect(text).not.toContain(hidden ?? 'unreachable');
    }
  });

  test('every string property of the schema is an id, a time, a token or a closed set', () => {
    const schema = JSON.parse(
      readFileSync(
        join(root, 'contracts/events/trust-risk/risk_finding_created.v1.schema.json'),
        'utf8',
      ),
    ) as {
      properties: Record<
        string,
        { format?: string; enum?: string[]; pattern?: string; maxLength?: number }
      >;
    };
    for (const [name, property] of Object.entries(schema.properties)) {
      const bounded =
        property.format === 'uuid' ||
        property.enum !== undefined ||
        (property.pattern !== undefined && property.maxLength !== undefined) ||
        name === 'subject_id';
      expect(bounded, name).toBe(true);
    }
  });
});
