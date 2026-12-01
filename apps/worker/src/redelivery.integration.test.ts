import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import {
  createOutbox,
  readEventRedelivery,
  recordJobFailure,
  requestEventRedelivery,
} from '@fixora/platform-outbox';
import { AppError } from '@fixora/platform-errors';
import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';
import { EVENT_REDELIVERY_SETTINGS, createRedeliveryJob } from './redelivery.js';
import { EVENT_REDISPATCH_JOB_NAME } from './redispatch.js';

/**
 * G-PLAT-EVT-REDELIVER-1 (plan section 3) against a real PostgreSQL, the real consumer router and
 * the real `consumeOnce`: a requested redelivery runs the named consumer only (the other consumer of
 * the event is not called), resolves its failure record and reads DELIVERED (AC-1); an event the
 * consumer already applied reads ALREADY_APPLIED and the effect is not repeated (AC-2); a failing
 * redelivery reads FAILED with the code and leaves the record open (AC-3); an unknown consumer, a
 * version the consumer does not read and an expired event are refused (AC-4); an open
 * `event-redispatch` expiry record is resolved only once every reader of the version has applied
 * the event (D-5). Nothing is published: no Redis is composed.
 */

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} must be set`);
  return value;
}

const TYPE = 'fixora.trust_risk.claim_closed';
const A = 'commerce.claim-closed';
const B = 'operations.claim-closed';
const WINDOW = { years: 0, days: 30 };

describe('G-PLAT-EVT-REDELIVER-1 the event-redelivery job against real PostgreSQL', () => {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink,
    level: 'debug',
  });
  const root = findRepositoryRoot(process.cwd()) ?? '';
  const contracts = loadEventContracts({ repositoryRoot: root });
  const outbox = createOutbox({ contracts });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('not initialised');
    return admin;
  };

  /** What each consumer applied, by name; `failing` makes a consumer throw while set. */
  const applied = new Map<string, string[]>();
  const failing = new Set<string>();
  const consumer = (name: string, versions: readonly number[] = [1, 2]): EventConsumer =>
    defineEventConsumer({
      name,
      eventType: TYPE,
      versions: [...versions],
      handle: async (tx, event) => {
        if (failing.has(name)) throw new AppError(DATABASE_UNAVAILABLE);
        await tx.query('SELECT 1');
        applied.set(name, [...(applied.get(name) ?? []), event.event_id]);
        return 'applied';
      },
    });

  function parts(consumers: readonly EventConsumer[] = [consumer(A), consumer(B)]) {
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: 5_000,
    });
    const job = createRedeliveryJob({
      database: db(),
      router,
      consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      settings: EVENT_REDELIVERY_SETTINGS,
      markerWindow: WINDOW,
    });
    const context = {
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: EVENT_REDELIVERY_SETTINGS.runBoundMs,
      boundReached: () => false,
    };
    return { router, run: () => job.run(context) };
  }

  /** A published CLAIM_CLOSED version 2 (published `ageMs` ago). */
  async function publishedEvent(ageMs = 60_000): Promise<string> {
    const claimId = randomUUID();
    const envelope = await runWithContext({ correlation_id: randomUUID() }, () =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: TYPE,
          event_version: 2,
          producer: 'trust-risk',
          aggregate_type: 'Claim',
          aggregate_id: claimId,
          occurred_at: new Date(),
          actor_type: 'user',
          actor_id: randomUUID(),
          market_id: null,
          causation_id: null,
          payload: {
            claim_id: claimId,
            work_order_id: randomUUID(),
            service_request_id: randomUUID(),
            outcome_code: null,
            policy_version_id: null,
            closed_reason: 'WITHDRAWN_IN_ERROR',
            status: 'CLOSED',
          },
        }),
      ),
    );
    await ta().rows(
      'UPDATE platform.outbox_events SET published_at = now() - make_interval(secs => $2::double precision / 1000), redispatch_settled_at = now() WHERE id = $1 RETURNING id',
      [envelope.event_id, ageMs],
    );
    return envelope.event_id;
  }

  async function exhausted(consumerName: string, eventId: string, code = 'DATABASE_UNAVAILABLE') {
    await db().transaction((tx) =>
      recordJobFailure(tx, {
        jobType: `event-consumer:${consumerName}`,
        jobId: eventId,
        entityType: 'Claim',
        entityId: randomUUID(),
        code,
        attemptCount: 5,
        failedAt: new Date(),
        correlationId: randomUUID(),
      }),
    );
  }

  async function ask(eventId: string, consumerName: string): Promise<string> {
    const result = await db().transaction((tx) =>
      requestEventRedelivery(tx, {
        eventId,
        consumer: consumerName,
        requestedByUserId: randomUUID(),
        now: new Date(),
        markerWindow: WINDOW,
      }),
    );
    if (result.outcome !== 'requested') throw new Error(`not requested: ${result.outcome}`);
    return result.redelivery.id;
  }

  const outcome = (id: string) => db().transaction((tx) => readEventRedelivery(tx, id));
  const failure = async (jobType: string, eventId: string) =>
    (
      await ta().rows<{ status: string; last_error_code: string; attempt_count: number }>(
        'SELECT status, last_error_code, attempt_count FROM platform.job_failures WHERE job_type = $1 AND job_id = $2',
        [jobType, eventId],
      )
    )[0];
  const markers = (eventId: string) =>
    ta().rows<{ operation: string }>(
      'SELECT operation FROM platform.idempotency_records WHERE idempotency_key = $1 ORDER BY operation',
      [eventId],
    );

  beforeAll(async () => {
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  beforeEach(() => {
    sink.clear();
    applied.clear();
    failing.clear();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-1: an exhausted event is delivered to the named consumer only; its record is resolved and the request reads DELIVERED', async () => {
    const eventId = await publishedEvent();
    await exhausted(A, eventId);
    const id = await ask(eventId, A);
    const run = parts();
    expect((await run.run()).outcome).toBe('succeeded');
    expect(applied.get(A)).toEqual([eventId]);
    expect(applied.get(B)).toBeUndefined();
    expect(await markers(eventId)).toEqual([{ operation: `event-consumer:${A}` }]);
    expect((await failure(`event-consumer:${A}`, eventId))?.status).toBe('resolved');
    expect(await outcome(id)).toMatchObject({ status: 'DELIVERED', outcomeCode: null });
    expect((await outcome(id))?.completedAt).toBeInstanceOf(Date);
    // the sweep's mark is untouched and nothing is pending any more: a second run does nothing
    expect((await run.run()).outcome).toBe('succeeded');
    expect(applied.get(A)).toEqual([eventId]);
    const line = sink.records.find((r) => r.message === 'event redelivery');
    expect(line).toMatchObject({
      redelivery_id: id,
      event_id: eventId,
      consumer: A,
      outcome: 'DELIVERED',
    });
  });

  test('AC-2: an event the consumer already applied reads ALREADY_APPLIED and is not applied again', async () => {
    const eventId = await publishedEvent();
    const run = parts();
    const first = await ask(eventId, A);
    await run.run();
    expect(await outcome(first)).toMatchObject({ status: 'DELIVERED' });
    const second = await ask(eventId, A);
    await run.run();
    expect(await outcome(second)).toMatchObject({ status: 'ALREADY_APPLIED', outcomeCode: null });
    expect(applied.get(A)).toEqual([eventId]);
  });

  test('AC-3: a failing redelivery reads FAILED with the code and leaves the record open (reopened at attempt 1)', async () => {
    const eventId = await publishedEvent();
    await exhausted(A, eventId, 'EVENT_CONSUMER_TIMEOUT');
    failing.add(A);
    const id = await ask(eventId, A);
    await parts().run();
    expect(await outcome(id)).toMatchObject({
      status: 'FAILED',
      outcomeCode: 'DATABASE_UNAVAILABLE',
    });
    expect(await failure(`event-consumer:${A}`, eventId)).toEqual({
      status: 'open',
      last_error_code: 'DATABASE_UNAVAILABLE',
      attempt_count: 1,
    });
    expect(await markers(eventId)).toEqual([]);
    // a first failure with no earlier record opens one
    const fresh = await publishedEvent();
    const next = await ask(fresh, A);
    await parts().run();
    expect(await outcome(next)).toMatchObject({ status: 'FAILED' });
    expect((await failure(`event-consumer:${A}`, fresh))?.status).toBe('open');
  });

  test('AC-4: an unknown consumer, a consumer of another type, a version the consumer does not read and an expired event are refused without delivery', async () => {
    const eventId = await publishedEvent();
    const unknown = await ask(eventId, 'growth.not-registered');
    const otherType = defineEventConsumer({
      name: 'growth.property-created',
      eventType: 'fixora.home_intelligence.property_created',
      versions: [1],
      handle: () => Promise.resolve('applied' as const),
    });
    const wrongType = await ask(eventId, otherType.name);
    await parts([consumer(A), consumer(B), otherType]).run();
    expect(await outcome(unknown)).toMatchObject({
      status: 'REFUSED',
      outcomeCode: 'EVENT_REDELIVERY_CONSUMER_UNKNOWN',
    });
    expect(await outcome(wrongType)).toMatchObject({
      status: 'REFUSED',
      outcomeCode: 'EVENT_REDELIVERY_CONSUMER_UNKNOWN',
    });

    // a worker whose A reads only version 1: refused, and A's record stays open
    await exhausted(A, eventId, 'EVENT_CONTRACT_VIOLATION');
    const version = await ask(eventId, A);
    await parts([consumer(A, [1]), consumer(B)]).run();
    expect(await outcome(version)).toMatchObject({
      status: 'REFUSED',
      outcomeCode: 'EVENT_CONTRACT_VIOLATION',
    });
    expect((await failure(`event-consumer:${A}`, eventId))?.status).toBe('open');

    // an event that aged past the marker window less one hour after the request was accepted
    const old = await publishedEvent();
    const expired = await ask(old, A);
    await ta().rows(
      "UPDATE platform.outbox_events SET published_at = now() - interval '30 days' + interval '59 minutes' WHERE id = $1 RETURNING id",
      [old],
    );
    await parts().run();
    expect(await outcome(expired)).toMatchObject({
      status: 'REFUSED',
      outcomeCode: 'EVENT_REDELIVERY_EXPIRED',
    });
    expect(applied.get(A)).toBeUndefined();
    expect(applied.get(B)).toBeUndefined();
  });

  test('D-5: an open event-redispatch expiry record is resolved only when every reader of the version has applied the event', async () => {
    const eventId = await publishedEvent();
    await db().transaction((tx) =>
      recordJobFailure(tx, {
        jobType: EVENT_REDISPATCH_JOB_NAME,
        jobId: eventId,
        entityType: 'Claim',
        entityId: randomUUID(),
        code: 'EVENT_REDISPATCH_EXPIRED',
        attemptCount: 1,
        failedAt: new Date(),
        correlationId: randomUUID(),
      }),
    );
    // a third consumer reads only version 1: it is not owed this version-2 event
    const consumers = [consumer(A), consumer(B), consumer('growth.v1-only', [1])];
    await ask(eventId, A);
    await parts(consumers).run();
    expect((await failure(EVENT_REDISPATCH_JOB_NAME, eventId))?.status).toBe('open');
    await ask(eventId, B);
    await parts(consumers).run();
    expect((await failure(EVENT_REDISPATCH_JOB_NAME, eventId))?.status).toBe('resolved');
    expect(applied.get(A)).toEqual([eventId]);
    expect(applied.get(B)).toEqual([eventId]);
  });
});
