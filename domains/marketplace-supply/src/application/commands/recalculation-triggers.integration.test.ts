import type { EventEnvelope } from '@fixora/event-types';
import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { jobRepository } from '../../infrastructure/repositories/job-repository.js';
import {
  ELIGIBILITY_BLOCK_CLEARED_CONSUMER,
  ELIGIBILITY_BLOCK_CREATED_CONSUMER,
  POLICY_VERSION_ACTIVATED_CONSUMER,
  createRecalculationTriggerConsumers,
} from './recalculation-triggers.js';

/**
 * FIX-SUP-004 AC-02 (decision D-8) on PostgreSQL: each consumer, run the way the consumer runner runs
 * it (`consumeOnce` in one transaction), records one recalculation request per event; a duplicate
 * delivery, sequential or concurrent, changes nothing; a delivery whose marker is gone is still
 * absorbed by the unique event id; a malformed event writes nothing. The consumers read no payload.
 */

function envelope(eventType: string, eventId = newId()): EventEnvelope {
  return {
    event_id: eventId,
    event_type: eventType,
    event_version: 1,
    aggregate_type: 'Fixture',
    aggregate_id: newId(),
    occurred_at: '2026-11-08T12:00:00.000Z',
    recorded_at: '2026-11-08T12:00:00.100Z',
    actor_type: 'user',
    actor_id: newId(),
    market_id: null,
    correlation_id: newId(),
    causation_id: null,
    // the consumers read nothing from it: even an unexpected payload changes nothing about them
    payload: {},
    metadata: { producer: 'fixture', schema: `${eventType}.v1` },
  };
}

describe('FIX-SUP-004: the Supply event consumers', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  const consumers = createRecalculationTriggerConsumers(jobRepository);
  const byName = (name: string): EventConsumer => {
    const found = consumers.find((consumer) => consumer.name === name);
    if (found === undefined) throw new Error(`no consumer ${name}`);
    return found;
  };
  const deliver = (consumer: EventConsumer, event: EventEnvelope) =>
    db().transaction((tx) =>
      consumeOnce(tx, { consumer: consumer.name, event }, (inner) => consumer.handle(inner, event)),
    );
  const requestsFor = async (
    eventId: string,
  ): Promise<readonly { reason: string; status: string }[]> =>
    (
      await db().transaction((tx) =>
        tx.query<{ reason: string; status: string }>(
          'SELECT reason, status FROM supply.eligibility_recalculation_requests WHERE trigger_event_id = $1',
          [eventId],
        ),
      )
    ).rows;

  const CASES = [
    [
      POLICY_VERSION_ACTIVATED_CONSUMER,
      'fixora.trust_risk.policy_version_activated',
      'POLICY_VERSION_ACTIVATED',
    ],
    [
      ELIGIBILITY_BLOCK_CREATED_CONSUMER,
      'fixora.trust_risk.eligibility_block_created',
      'ELIGIBILITY_BLOCK_CREATED',
    ],
    [
      ELIGIBILITY_BLOCK_CLEARED_CONSUMER,
      'fixora.trust_risk.eligibility_block_cleared',
      'ELIGIBILITY_BLOCK_CLEARED',
    ],
  ] as const;

  test('the three consumers are declared for version 1 of their events, and CLAIM_OPENED is not consumed', () => {
    expect(
      consumers.map((consumer) => [consumer.name, consumer.eventType, consumer.versions]),
    ).toEqual(CASES.map(([name, type]) => [name, type, [1]]));
    expect(consumers.some((consumer) => consumer.eventType.endsWith('claim_opened'))).toBe(false);
    expect(Object.isFrozen(consumers)).toBe(true);
  });

  for (const [name, eventType, reason] of CASES) {
    test(`AC-02: ${name} records one request, and a duplicate delivery changes nothing`, async () => {
      const consumer = byName(name);
      const event = envelope(eventType);
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'applied' });
      expect(await requestsFor(event.event_id)).toEqual([{ reason, status: 'PENDING' }]);
      // the same delivery again: the runner's marker refuses it before the handler
      expect(await deliver(consumer, event)).toEqual({ outcome: 'duplicate' });
      expect(await requestsFor(event.event_id)).toHaveLength(1);
      // the marker gone (expired or lost): the unique event id still absorbs it
      const direct = await db().transaction((tx) => consumer.handle(tx, event));
      expect(direct).toBe('skipped');
      expect(await requestsFor(event.event_id)).toHaveLength(1);
    });
  }

  test('AC-02: two concurrent deliveries of one event leave one request and one applied outcome', async () => {
    const consumer = byName(POLICY_VERSION_ACTIVATED_CONSUMER);
    const event = envelope('fixora.trust_risk.policy_version_activated');
    const outcomes = await Promise.all([deliver(consumer, event), deliver(consumer, event)]);
    expect(outcomes.map((outcome) => outcome.outcome).sort()).toEqual(['applied', 'duplicate']);
    expect(await requestsFor(event.event_id)).toHaveLength(1);
  });

  test('two different events each leave a request, and an event id in upper case is the same event', async () => {
    const consumer = byName(ELIGIBILITY_BLOCK_CREATED_CONSUMER);
    const first = envelope('fixora.trust_risk.eligibility_block_created');
    const second = envelope('fixora.trust_risk.eligibility_block_created');
    await deliver(consumer, first);
    await deliver(consumer, second);
    expect(await requestsFor(first.event_id)).toHaveLength(1);
    expect(await requestsFor(second.event_id)).toHaveLength(1);
    const upper = { ...first, event_id: first.event_id.toUpperCase() };
    expect(await db().transaction((tx) => consumer.handle(tx, upper))).toBe('skipped');
    expect(await requestsFor(first.event_id)).toHaveLength(1);
  });

  test('a malformed event id writes nothing', async () => {
    const consumer = byName(ELIGIBILITY_BLOCK_CLEARED_CONSUMER);
    const count = async (): Promise<number> =>
      Number(
        (
          await db().transaction((tx) =>
            tx.query<{ n: string }>(
              'SELECT count(*) AS n FROM supply.eligibility_recalculation_requests',
            ),
          )
        ).rows[0]?.n ?? 0,
      );
    const before = await count();
    const bad = envelope('fixora.trust_risk.eligibility_block_cleared', 'not-a-uuid');
    await expect(db().transaction((tx) => consumer.handle(tx, bad))).rejects.toThrow(TypeError);
    expect(await count()).toBe(before);
  });
});
