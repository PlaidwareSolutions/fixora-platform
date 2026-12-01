import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { assertValidEvent, findRepositoryRoot, validateEvent } from '@fixora/platform-events';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import {
  CLAIM_CLOSED,
  CLAIM_DECIDED,
  CLAIM_OPENED,
  RETIRED_TRUST_RISK_EVENTS,
} from '../../contracts/events.js';
import type { ClaimAggregate } from '../../domain/aggregates/claim.js';
import {
  claimClosedEvent,
  claimDecidedEvent,
  claimOpenedEvent,
  claimWithdrawnEvent,
} from './claim-events.js';
import { repositoryEventContracts } from './operations.test-support.js';

/*
 * FIX-RISK-009 (decision D-8): the registered contracts of `CLAIM_OPENED`, `CLAIM_DECIDED` and
 * `CLAIM_CLOSED` v1. The examples validate, a payload missing a required field or carrying an extra
 * one does not, a value outside the token grammar or a closed set does not, and the producers build
 * payloads from a stored claim whose whole envelope validates against the loaded contracts. The
 * payloads hold identifiers, a status and the governed outcome code: never an operation id, an
 * actor, a category, an amount or free text. CONFIDENTIAL. Runs under `pnpm test:contract` and
 * `pnpm test`.
 */

const contracts = repositoryEventContracts();
const root = findRepositoryRoot(process.cwd()) ?? '';
const OPENER = '4d2c1b1a-0c9e-4a7f-8e2b-000000090022';
const DECIDER = '4d2c1b1a-0c9e-4a7f-8e2b-000000090023';
const NAMES = ['claim_opened', 'claim_decided', 'claim_closed'] as const;
const IDENTITIES = {
  claim_opened: CLAIM_OPENED,
  claim_decided: CLAIM_DECIDED,
  claim_closed: CLAIM_CLOSED,
};

function examples(name: string): Record<string, unknown>[] {
  return JSON.parse(
    readFileSync(join(root, `contracts/events/trust-risk/${name}.v1.examples.json`), 'utf8'),
  ) as Record<string, unknown>[];
}

function schema(name: string) {
  return JSON.parse(
    readFileSync(join(root, `contracts/events/trust-risk/${name}.v1.schema.json`), 'utf8'),
  ) as {
    required: string[];
    properties: Record<
      string,
      { format?: string; enum?: string[]; pattern?: string; type?: string | string[] }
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

function claim(change: Partial<ClaimAggregate> = {}): ClaimAggregate {
  const at = new Date('2026-11-27T15:00:01.000Z');
  return Object.freeze({
    id: randomUUID(),
    workOrderId: randomUUID(),
    serviceRequestId: randomUUID(),
    incidentId: null,
    status: 'OPEN' as const,
    outcome: null,
    openedBy: { type: 'user' as const, id: OPENER },
    operationId: randomUUID(),
    version: 1,
    createdAt: at,
    updatedAt: at,
    ...change,
  });
}

describe('FIX-RISK-009 the registered claim contracts', () => {
  test.each(NAMES)(
    '%s is registered at version 1 as CONFIDENTIAL, delivered-outbox-event',
    (name) => {
      const registry = JSON.parse(
        readFileSync(join(root, 'contracts/events/registry.json'), 'utf8'),
      ) as { events: Record<string, unknown>[] };
      const entry = registry.events.find((e) => e.constant === IDENTITIES[name].constant);
      expect(entry).toMatchObject({
        event_type: `fixora.trust_risk.${name}`,
        owner: 'trust-risk',
        version: 1,
        status: 'registered',
        pii_classification: 'CONFIDENTIAL',
        retention_class: 'delivered-outbox-event',
      });
    },
  );

  test.each(NAMES)('every %s example validates and is caused by a person', (name) => {
    const list = examples(name);
    expect(list.length).toBeGreaterThanOrEqual(1);
    for (const example of list) {
      expect(assertValidEvent(contracts, example).event_type).toBe(IDENTITIES[name].eventType);
      expect(example.actor_type).toBe('user');
    }
  });

  test.each(NAMES)('%s: every field is required and no field is added (strict)', (name) => {
    const { required, properties } = schema(name);
    expect([...required].sort()).toEqual(Object.keys(properties).sort());
    const [example] = examples(name);
    if (example === undefined) throw new Error('no example');
    for (const field of required) {
      const payload = { ...(example.payload as Record<string, unknown>) };
      Reflect.deleteProperty(payload, field);
      expect(validateEvent(contracts, { ...example, payload }).ok, field).toBe(false);
    }
    for (const extra of [
      { description: 'the ceiling was damaged' },
      { category: 'DAMAGE' },
      { amount_minor: 1000 },
      { technician_id: randomUUID() },
    ]) {
      const payload = { ...(example.payload as Record<string, unknown>), ...extra };
      expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
    }
  });

  test.each([
    ['claim_opened', 'a non-uuid claim id', { claim_id: 'claim-1' }],
    ['claim_opened', 'a non-uuid incident id', { incident_id: 'incident-1' }],
    ['claim_opened', 'a status other than OPEN', { status: 'CLOSED' }],
    ['claim_decided', 'free text as an outcome code', { outcome_code: 'repaired for free' }],
    ['claim_decided', 'a lower-case outcome code', { outcome_code: 'upheld' }],
    ['claim_decided', 'an over-long outcome code', { outcome_code: 'A'.repeat(65) }],
    ['claim_decided', 'a status other than DECISION', { status: 'REVIEW' }],
    ['claim_closed', 'a null outcome code', { outcome_code: null }],
    ['claim_closed', 'a status other than CLOSED', { status: 'DECISION' }],
  ] as const)('%s: %s fails validation', (name, _label, change) => {
    const [example] = examples(name);
    if (example === undefined) throw new Error('no example');
    const payload = { ...(example.payload as Record<string, unknown>), ...change };
    expect(validateEvent(contracts, { ...example, payload }).ok).toBe(false);
  });

  test('claim_opened accepts a null incident and an incident id', () => {
    const [example] = examples('claim_opened');
    if (example === undefined) throw new Error('no example');
    for (const incident_id of [null, randomUUID()]) {
      const payload = { ...(example.payload as Record<string, unknown>), incident_id };
      expect(validateEvent(contracts, { ...example, payload }).ok).toBe(true);
    }
  });

  test.each(NAMES)('%s: every property is an id, a closed set or the token grammar', (name) => {
    for (const [property, definition] of Object.entries(schema(name).properties)) {
      const bounded =
        definition.format === 'uuid' ||
        definition.enum !== undefined ||
        definition.pattern === '^[A-Z][A-Z0-9_]{0,63}$';
      expect(bounded, property).toBe(true);
    }
  });
});

/*
 * FIX-RISK-009 withdrawal plan, Part A (founder round 31, OD-RISK-009-05 option A): CLAIM_CLOSED
 * version 2 is registered beside version 1. `closed_reason` is required; DECIDED carries both codes,
 * WITHDRAWN_IN_ERROR neither, and the schema refuses every other pairing.
 */
describe('FIX-RISK-009 withdrawal: CLAIM_CLOSED version 2', () => {
  const registry = () =>
    (
      JSON.parse(readFileSync(join(root, 'contracts/events/registry.json'), 'utf8')) as {
        events: Record<string, unknown>[];
      }
    ).events.filter((e) => e.constant === 'CLAIM_CLOSED');
  const v2 = (): Record<string, unknown>[] =>
    JSON.parse(
      readFileSync(join(root, 'contracts/events/trust-risk/claim_closed.v2.examples.json'), 'utf8'),
    ) as Record<string, unknown>[];
  const withPayload = (example: Record<string, unknown>, change: Record<string, unknown>) => ({
    ...example,
    payload: { ...(example.payload as Record<string, unknown>), ...change },
  });

  test('versions 1 and 2 are registered, both CONFIDENTIAL, delivered-outbox-event', () => {
    expect(
      registry().map((e) => [e.version, e.status, e.pii_classification, e.retention_class]),
    ).toEqual([
      [1, 'registered', 'CONFIDENTIAL', 'delivered-outbox-event'],
      [2, 'registered', 'CONFIDENTIAL', 'delivered-outbox-event'],
    ]);
  });

  test('the two examples (DECIDED and WITHDRAWN_IN_ERROR) validate at version 2', () => {
    const list = v2();
    expect(list.map((e) => (e.payload as Record<string, unknown>).closed_reason)).toEqual([
      'DECIDED',
      'WITHDRAWN_IN_ERROR',
    ]);
    for (const example of list) {
      expect(assertValidEvent(contracts, example).event_version).toBe(2);
    }
  });

  test.each([
    ['DECIDED without an outcome code', 0, { outcome_code: null }],
    ['DECIDED without a policy version', 0, { policy_version_id: null }],
    ['WITHDRAWN_IN_ERROR with an outcome code', 1, { outcome_code: 'A' }],
    ['WITHDRAWN_IN_ERROR with a policy version', 1, { policy_version_id: randomUUID() }],
    ['an unknown reason', 0, { closed_reason: 'OTHER' }],
    ['free text as a reason', 1, { closed_reason: 'opened by mistake' }],
    ['a status other than CLOSED', 1, { status: 'OPEN' }],
    ['a free-text note', 1, { note: 'typed by staff' }],
  ] as const)('version 2 refuses %s', (_label, index, change) => {
    const example = v2()[index];
    if (example === undefined) throw new Error('no example');
    expect(validateEvent(contracts, withPayload(example, change)).ok).toBe(false);
  });

  test('version 2 requires every field, closed_reason included', () => {
    const example = v2()[1];
    if (example === undefined) throw new Error('no example');
    for (const field of [
      'claim_id',
      'work_order_id',
      'service_request_id',
      'outcome_code',
      'policy_version_id',
      'closed_reason',
      'status',
    ]) {
      const payload = { ...(example.payload as Record<string, unknown>) };
      Reflect.deleteProperty(payload, field);
      expect(validateEvent(contracts, { ...example, payload }).ok, field).toBe(false);
    }
  });

  test('a version 1 payload is not a version 2 payload, and the reverse', () => {
    const [decided] = v2();
    if (decided === undefined) throw new Error('no example');
    const payload = { ...(decided.payload as Record<string, unknown>) };
    const asV1 = {
      ...decided,
      event_version: 1,
      metadata: { producer: 'trust-risk', schema: 'fixora.trust_risk.claim_closed.v1' },
    };
    expect(validateEvent(contracts, asV1).ok).toBe(false);
    Reflect.deleteProperty(payload, 'closed_reason');
    expect(validateEvent(contracts, { ...asV1, payload }).ok).toBe(true);
  });

  test('Part B: the producer publishes version 2; version 1 is retired (registered, not published)', () => {
    expect(CLAIM_CLOSED.version).toBe(2);
    expect(RETIRED_TRUST_RISK_EVENTS).toEqual([
      { constant: 'CLAIM_CLOSED', eventType: 'fixora.trust_risk.claim_closed', version: 1 },
    ]);
  });
});

describe('FIX-RISK-009 the producers', () => {
  const DECIDED_AT = new Date('2026-11-28T15:00:01.000Z');
  const outcome = Object.freeze({ code: 'TEST_OUTCOME_A', policyVersionId: randomUUID() });

  test('an opened claim builds a valid CLAIM_OPENED, occurring when it was opened, by the opener', () => {
    for (const incidentId of [null, randomUUID()]) {
      const opened = claim({ incidentId });
      const stored = assertValidEvent(contracts, envelopeOf(claimOpenedEvent(opened)));
      expect(stored).toMatchObject({
        aggregate_type: 'Claim',
        aggregate_id: opened.id,
        actor_type: 'user',
        actor_id: OPENER,
        market_id: null,
        occurred_at: '2026-11-27T15:00:01.000Z',
      });
      expect(stored.payload).toEqual({
        claim_id: opened.id,
        work_order_id: opened.workOrderId,
        service_request_id: opened.serviceRequestId,
        incident_id: incidentId,
        status: 'OPEN',
      });
    }
  });

  test('a decided and a closed claim build valid events at the step instant, by the person who acted', () => {
    const decided = claim({ status: 'DECISION', outcome, version: 4 });
    const actor = { type: 'user' as const, id: DECIDER };
    const event = assertValidEvent(
      contracts,
      envelopeOf(claimDecidedEvent(decided, actor, DECIDED_AT)),
    );
    expect(event).toMatchObject({ actor_id: DECIDER, occurred_at: DECIDED_AT.toISOString() });
    expect(event.payload).toEqual({
      claim_id: decided.id,
      work_order_id: decided.workOrderId,
      service_request_id: decided.serviceRequestId,
      outcome_code: 'TEST_OUTCOME_A',
      policy_version_id: outcome.policyVersionId,
      status: 'DECISION',
    });
    const closed = claim({ status: 'CLOSED', outcome, version: 6 });
    const end = assertValidEvent(
      contracts,
      envelopeOf(claimClosedEvent(closed, actor, DECIDED_AT)),
    );
    expect(end.payload).toMatchObject({ status: 'CLOSED', outcome_code: 'TEST_OUTCOME_A' });
  });

  test('withdrawal Part B: a decided close is version 2 DECIDED with both codes', () => {
    const closed = claim({ status: 'CLOSED', outcome, version: 6 });
    const actor = { type: 'user' as const, id: DECIDER };
    const event = assertValidEvent(
      contracts,
      envelopeOf(claimClosedEvent(closed, actor, DECIDED_AT)),
    );
    expect([event.event_version, event.actor_id, event.occurred_at]).toEqual([
      2,
      DECIDER,
      DECIDED_AT.toISOString(),
    ]);
    expect(event.payload).toEqual({
      claim_id: closed.id,
      work_order_id: closed.workOrderId,
      service_request_id: closed.serviceRequestId,
      outcome_code: 'TEST_OUTCOME_A',
      policy_version_id: outcome.policyVersionId,
      closed_reason: 'DECIDED',
      status: 'CLOSED',
    });
  });

  test('withdrawal Part B: a withdrawn claim is version 2 WITHDRAWN_IN_ERROR with neither code', () => {
    const withdrawn = claim({ status: 'CLOSED', outcome: null, version: 2 });
    const actor = { type: 'user' as const, id: DECIDER };
    const event = assertValidEvent(
      contracts,
      envelopeOf(claimWithdrawnEvent(withdrawn, actor, DECIDED_AT)),
    );
    expect([event.event_version, event.actor_id, event.occurred_at]).toEqual([
      2,
      DECIDER,
      DECIDED_AT.toISOString(),
    ]);
    expect(event.payload).toEqual({
      claim_id: withdrawn.id,
      work_order_id: withdrawn.workOrderId,
      service_request_id: withdrawn.serviceRequestId,
      outcome_code: null,
      policy_version_id: null,
      closed_reason: 'WITHDRAWN_IN_ERROR',
      status: 'CLOSED',
    });
  });

  test('withdrawal Part B: a withdrawal event for a decided or not-closed claim is a programming error', () => {
    const actor = { type: 'user' as const, id: DECIDER };
    expect(() =>
      claimWithdrawnEvent(claim({ status: 'CLOSED', outcome }), actor, DECIDED_AT),
    ).toThrow();
    expect(() => claimWithdrawnEvent(claim({ status: 'OPEN' }), actor, DECIDED_AT)).toThrow();
  });

  test('a decision or close event without an outcome is a programming error, never an event', () => {
    const actor = { type: 'user' as const, id: DECIDER };
    expect(() => claimDecidedEvent(claim(), actor, DECIDED_AT)).toThrow();
    expect(() => claimClosedEvent(claim(), actor, DECIDED_AT)).toThrow();
  });

  test('the payloads hold no operation id and no actor (redaction)', () => {
    const opened = claim({ status: 'CLOSED', outcome });
    const actor = { type: 'user' as const, id: DECIDER };
    for (const input of [
      claimOpenedEvent(opened),
      claimDecidedEvent(opened, actor, DECIDED_AT),
      claimClosedEvent(opened, actor, DECIDED_AT),
    ]) {
      const text = JSON.stringify(input.payload);
      expect(text).not.toContain(opened.operationId);
      expect(text).not.toContain(OPENER);
      expect(text).not.toContain(DECIDER);
    }
  });
});
