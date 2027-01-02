import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  completeEventRedelivery,
  readEventRedelivery,
  readPendingEventRedeliveries,
  readPublishedEvent,
  requestEventRedelivery,
} from './redelivery.js';
import { readMatchingEvent } from './stored-event.js';

/**
 * G-PLAT-EVT-REDELIVER-1 (plan D-2, D-3, D-6) against the dedicated test database named by
 * `DATABASE_URL`, under the shared marker guard; fails closed without it. Applies the outbox
 * migrations and the request table. The D-3 checks run against real outbox rows; the partial unique
 * index allows one pending request per event and consumer; the table's CHECKs refuse an outcome
 * that does not pair its status, code and completion time.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the G-PLAT-EVT-REDELIVER-1 suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const WINDOW = { years: 0, days: 30 };
const CONSUMER = 'commerce.claim-closed';

describe('G-PLAT-EVT-REDELIVER-1 the redelivery request record over PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not open');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not ready');
    return admin;
  };

  /** One outbox row, published at the given instant (null: unpublished). */
  async function event(publishedAt: string | null, recordedAt?: string): Promise<string> {
    const id = randomUUID();
    await adm().rows(
      `INSERT INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id, published_at)
       VALUES ($1, 'fixora.trust_risk.claim_closed', 2, 'Claim', $2, '{"claim_id":"x"}', '{}', now(), COALESCE($6::timestamptz, LEAST(now(), $5::timestamptz), now()), $3, NULL, NULL, 'user', $4, $5) RETURNING id`,
      [id, randomUUID(), randomUUID(), randomUUID(), publishedAt, recordedAt ?? null],
    );
    return id;
  }

  const request = (eventId: string, now: Date, consumer = CONSUMER, user = randomUUID()) =>
    db().transaction((tx) =>
      requestEventRedelivery(tx, {
        eventId,
        consumer,
        requestedByUserId: user,
        now,
        markerWindow: WINDOW,
      }),
    );
  const count = async () =>
    Number(
      (
        await adm().rows<{ n: string }>(
          'SELECT count(*)::text AS n FROM platform.event_redeliveries',
        )
      )[0]?.n,
    );

  beforeAll(async () => {
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    admin = createDatabaseTestAdmin(database, {
      migrations: [
        migrationSql('0003_outbox-events.sql'),
        migrationSql('0005_outbox-dispatch.sql'),
        migrationSql('0022_outbox-redispatch.sql'),
        migrationSql('0109_platform-event-redeliveries.sql'),
      ],
      tables: ['platform.event_redeliveries', 'platform.job_failures', 'platform.outbox_events'],
      functions: ['platform.outbox_events_event_immutable()'],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('D-3: an unknown, an unpublished and an expired event are refused and nothing is written', async () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const before = await count();
    expect(await request(randomUUID(), now)).toEqual({ outcome: 'event-not-found' });
    expect(await request(await event(null), now)).toEqual({ outcome: 'not-published' });
    // published 30 days less one hour ago: exactly at the deadline
    expect(await request(await event('2026-11-01T13:00:00.000Z'), now)).toEqual({
      outcome: 'expired',
    });
    expect(await count()).toBe(before);
  });

  test('M-1: an event marked published long after it was recorded is refused once recorded_at + window - margin has passed', async () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const before = await count();
    // recorded (and possibly applied) 30 days less one hour ago, marked published only yesterday
    const late = await event('2026-11-30T12:00:00.000Z', '2026-11-01T13:00:00.000Z');
    expect(await request(late, now)).toEqual({ outcome: 'expired' });
    // one millisecond younger: accepted
    const younger = await event('2026-11-30T12:00:00.000Z', '2026-11-01T13:00:00.001Z');
    expect((await request(younger, now)).outcome).toBe('requested');
    expect(await count()).toBe(before + 1);
    const stored = await db().transaction((tx) => readPublishedEvent(tx, late));
    expect(stored?.anchor.toISOString()).toBe('2026-11-01T13:00:00.000Z');
    expect(stored?.publishedAt.toISOString()).toBe('2026-11-30T12:00:00.000Z');
  });

  test('D-2, D-3: a published event inside the window is requested once per consumer while pending; a finished request does not block a new one', async () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const eventId = await event('2026-11-01T13:00:00.001Z');
    const user = randomUUID();
    const first = await request(eventId, now, CONSUMER, user);
    expect(first.outcome).toBe('requested');
    if (first.outcome !== 'requested') throw new Error('not requested');
    expect(first.redelivery).toMatchObject({
      eventId,
      consumer: CONSUMER,
      requestedByUserId: user,
      status: 'REQUESTED',
      outcomeCode: null,
      completedAt: null,
    });
    expect(first.redelivery.requestedAt.toISOString()).toBe(now.toISOString());
    // the same pair is pending: refused, and nothing is added
    expect(await request(eventId, now)).toEqual({ outcome: 'pending' });
    // another consumer of the same event is its own pair
    expect((await request(eventId, now, 'operations.claim-closed')).outcome).toBe('requested');

    const id = first.redelivery.id;
    expect(await db().transaction((tx) => readEventRedelivery(tx, id))).toEqual(first.redelivery);
    expect(await db().transaction((tx) => readEventRedelivery(tx, randomUUID()))).toBeNull();
    const pending = await db().transaction((tx) => readPendingEventRedeliveries(tx, { limit: 50 }));
    expect(pending.map((row) => row.id)).toContain(id);

    const done = new Date('2026-12-01T12:00:05.000Z');
    const complete = () =>
      db().transaction((tx) =>
        completeEventRedelivery(tx, {
          redeliveryId: id,
          status: 'FAILED',
          outcomeCode: 'DATABASE_UNAVAILABLE',
          completedAt: done,
        }),
      );
    expect(await complete()).toBe(true);
    // written once: a second outcome changes nothing
    expect(await complete()).toBe(false);
    expect(await db().transaction((tx) => readEventRedelivery(tx, id))).toMatchObject({
      status: 'FAILED',
      outcomeCode: 'DATABASE_UNAVAILABLE',
      completedAt: done,
    });
    const after = await db().transaction((tx) => readPendingEventRedeliveries(tx, { limit: 50 }));
    expect(after.map((row) => row.id)).not.toContain(id);
    // the finished request no longer blocks the pair
    expect((await request(eventId, now)).outcome).toBe('requested');
  });

  test('the table refuses an outcome that does not pair status, code and completion, and a malformed consumer', async () => {
    const eventId = randomUUID();
    const insert = (
      status: string,
      code: string | null,
      completed: string | null,
      consumer = CONSUMER,
    ) =>
      adm().rows(
        'INSERT INTO platform.event_redeliveries (event_id, consumer, requested_by_user_id, requested_at, status, outcome_code, completed_at) VALUES ($1, $2, $3, now(), $4, $5, $6) RETURNING id',
        [eventId, consumer, randomUUID(), status, code, completed],
      );
    for (const [status, code, completed, consumer] of [
      ['REQUESTED', 'UNKNOWN', null, CONSUMER],
      ['REQUESTED', null, '2026-12-01T00:00:00Z', CONSUMER],
      ['DELIVERED', 'UNKNOWN', '2026-12-01T00:00:00Z', CONSUMER],
      ['ALREADY_APPLIED', null, null, CONSUMER],
      ['FAILED', null, '2026-12-01T00:00:00Z', CONSUMER],
      ['REFUSED', 'not a code', '2026-12-01T00:00:00Z', CONSUMER],
      ['PARKED', null, null, CONSUMER],
      ['REQUESTED', null, null, 'Commerce'],
    ] as const) {
      await expect(
        insert(status, code, completed, consumer),
        `${status} ${String(code)}`,
      ).rejects.toThrow();
    }
    await insert('REFUSED', 'EVENT_CONTRACT_VIOLATION', '2026-12-01T00:00:00Z');
  });

  test('readPublishedEvent returns the stored envelope of a published row only', async () => {
    const published = await event('2026-11-30T00:00:00.000Z');
    const stored = await db().transaction((tx) => readPublishedEvent(tx, published));
    expect(stored?.envelope).toMatchObject({
      event_id: published,
      event_type: 'fixora.trust_risk.claim_closed',
      event_version: 2,
      payload: { claim_id: 'x' },
    });
    expect(stored?.publishedAt.toISOString()).toBe('2026-11-30T00:00:00.000Z');
    const unpublished = await event(null);
    expect(await db().transaction((tx) => readPublishedEvent(tx, unpublished))).toBeNull();
    expect(await db().transaction((tx) => readPublishedEvent(tx, randomUUID()))).toBeNull();
  });

  test('readMatchingEvent returns the stored envelope of the event a job names, published or not', async () => {
    const match = (job: EventEnvelope) => db().transaction((tx) => readMatchingEvent(tx, job));
    for (const publishedAt of ['2026-11-30T00:00:00.000Z', null]) {
      const id = await event(publishedAt);
      const [row] = await adm().rows<{ aggregate_id: string; actor_id: string }>(
        'SELECT aggregate_id, actor_id FROM platform.outbox_events WHERE id = $1',
        [id],
      );
      const job = {
        event_id: id,
        event_type: 'fixora.trust_risk.claim_closed',
        event_version: 2,
        aggregate_type: 'Claim',
        aggregate_id: row?.aggregate_id,
        actor_id: randomUUID(),
        payload: { claim_id: 'x' },
      } as unknown as EventEnvelope;
      const stored = await match(job);
      expect(stored).toMatchObject({ event_id: id, actor_id: row?.actor_id, actor_type: 'user' });
      for (const other of [
        { event_id: randomUUID() },
        { event_type: 'fixora.trust_risk.claim_opened' },
        { event_version: 1 },
        { aggregate_type: 'Case' },
        { aggregate_id: randomUUID() },
        { payload: { claim_id: 'y' } },
      ]) {
        expect(await match({ ...job, ...other }), JSON.stringify(other)).toBeUndefined();
      }
    }
  });
});
