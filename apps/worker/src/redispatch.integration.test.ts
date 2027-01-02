import { randomUUID } from 'node:crypto';

import {
  type CustomerIdentityApplication,
  UNRESOLVED_RETENTION_HOLDS,
  createCustomerIdentityApplication,
  createCustomerIdentityWorker,
} from '@fixora/domain-customer-identity/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { AppError } from '@fixora/platform-errors';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  findRepositoryRoot,
  loadEventContracts,
} from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import {
  createOutbox,
  createOutboxDispatcher,
  readEventRedelivery,
  recordJobFailure,
  requestEventRedelivery,
  restartParkedEvent,
} from '@fixora/platform-outbox';
import {
  EVENT_JOB_STALLED,
  type EventQueuePublisher,
  type QueueConnection,
  createBullmqEventPublisher,
  createEventJobWorker,
  createFinishedJobCleaner,
  createQueueConnection,
} from '@fixora/platform-queues';
import { type TestQueueHarness, createTestQueueHarness } from '@fixora/platform-queues/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';
import { MARKER_WINDOW_MS } from './event-consumer-config.js';
import { EVENT_REDELIVERY_SETTINGS, createRedeliveryJob } from './redelivery.js';
import { EVENT_REDISPATCH_JOB_NAME, createRedispatchJob } from './redispatch.js';

/**
 * FIX-EVT-003B against a real PostgreSQL and Redis: a job that vanishes from Redis after the
 * dispatcher marked its outbox row published is sent again by the redispatch sweep and applied once
 * per consumer (AC-01); an event every consumer applied is left alone, and a redelivery of it changes
 * nothing (AC-02); two sweeps give one application (AC-03); a row past the redelivery cutoff is
 * recorded for an operator, not redispatched (AC-04); the log holds ids only (AC-05); Redis down
 * loses and re-marks nothing, and the next sweep completes the work (AC-06). The consumer under test
 * is the real Customer & Identity `property-created` consumer, so "applied" is a real access grant.
 */

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} must be set`);
  return value;
}

const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const FIXTURE_ACTOR_ID = '0c7a8e44-5d1b-4f3a-9e26-7b1d8c4f2a91';
const SETUP_REGISTRY: SystemActorRegistry = Object.freeze({
  version: SYSTEM_ACTORS.version,
  entries: Object.freeze([
    ...SYSTEM_ACTORS.entries,
    Object.freeze({
      key: 'fixture-worker-verify',
      actor_id: FIXTURE_ACTOR_ID,
      kind: 'job' as const,
      owner: 'FIX-EVT-003B',
      since: SYSTEM_ACTORS.version,
      description: 'A test-only actor that verifies the suite users.',
    }),
  ]),
});
const SETTINGS = {
  concurrency: 2,
  maxAttempts: 2,
  backoffBaseMs: 50,
  backoffMaxMs: 100,
  jobTimeoutMs: 5_000,
  jobRetentionMs: 60_000,
};
const DAY_MS = 86_400_000;
const SWEEP = { intervalMs: 60_000, runBoundMs: 30_000, pageSize: 50 };
const CONSUMER = 'customer-identity.property-created';

async function until(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('FIX-EVT-003B redispatch sweep against real PostgreSQL and Redis', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const root = findRepositoryRoot(process.cwd()) ?? '';
  const contracts = loadEventContracts({ repositoryRoot: root });
  const outbox = createOutbox({ contracts });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let connection: QueueConnection | undefined;
  let harness: TestQueueHarness | undefined;
  let setup: CustomerIdentityApplication | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('not initialised');
    return admin;
  };
  const conn = (): QueueConnection => {
    if (connection === undefined) throw new Error('not initialised');
    return connection;
  };
  const inContext = <T>(fn: () => Promise<T>, correlation = randomUUID()): Promise<T> =>
    runWithContext({ correlation_id: correlation }, fn);

  async function householdOwner(): Promise<{ userId: string; householdId: string }> {
    const app = setup;
    if (app === undefined) throw new Error('not initialised');
    const registered = await inContext(() =>
      db().transaction((tx) =>
        app.commands.registerUser(tx, {
          identity: { provider: 'test-provider', subject: `subject-${randomUUID()}` },
        }),
      ),
    );
    const userId = registered.data.user_id;
    await inContext(() =>
      db().transaction((tx) =>
        app.commands.verifyUser(tx, {
          actor: { type: 'system', id: FIXTURE_ACTOR_ID },
          userId,
          expectedVersion: registered.data.version,
        }),
      ),
    );
    const household = await inContext(() =>
      db().transaction((tx) =>
        app.commands.createHousehold(tx, { actor: { type: 'user', userId } }),
      ),
    );
    return { userId, householdId: household.data.household_id };
  }

  async function appendPropertyCreated(householdId: string, userId: string) {
    const propertyId = randomUUID();
    const correlation = randomUUID();
    const envelope = await inContext(
      () =>
        db().transaction((tx) =>
          outbox.append(tx, {
            event_type: 'fixora.home_intelligence.property_created',
            event_version: 1,
            producer: 'home-intelligence',
            aggregate_type: 'Property',
            aggregate_id: propertyId,
            occurred_at: new Date(),
            actor_type: 'user',
            actor_id: userId,
            market_id: null,
            causation_id: null,
            payload: {
              property_id: propertyId,
              property_version: 1,
              household_id: householdId,
              created_by_user_id: userId,
              status: 'DRAFT',
            },
          }),
        ),
      correlation,
    );
    return { propertyId, eventId: envelope.event_id, correlation };
  }

  const grants = (propertyId: string) =>
    ta().rows<{ id: string }>(
      'SELECT id FROM identity.property_access_grants WHERE property_id = $1',
      [propertyId],
    );
  const markers = (eventId: string) =>
    ta().rows<{ operation: string }>(
      'SELECT operation FROM platform.idempotency_records WHERE idempotency_key = $1',
      [eventId],
    );
  const settledAt = async (eventId: string) =>
    (
      await ta().rows<{ redispatch_settled_at: Date | null; published_at: Date | null }>(
        'SELECT redispatch_settled_at, published_at FROM platform.outbox_events WHERE id = $1',
        [eventId],
      )
    )[0];
  const expiredRecords = (eventId: string) =>
    ta().rows<{ last_error_code: string; status: string }>(
      'SELECT last_error_code, status FROM platform.job_failures WHERE job_type = $1 AND job_id = $2',
      [EVENT_REDISPATCH_JOB_NAME, eventId],
    );

  /** Everything BullMQ holds for the run: removing it is a Redis that lost its jobs. */
  async function loseEveryJob(): Promise<void> {
    const keys = await harness?.remainingKeys();
    if (keys !== undefined && keys.length > 0) await conn().client.del(...keys);
  }

  function parts(only?: readonly EventConsumer[]) {
    if (harness === undefined) throw new Error('not initialised');
    const identity = createCustomerIdentityWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      retentionHolds: UNRESOLVED_RETENTION_HOLDS,
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
    });
    const consumers = only ?? identity.consumers;
    const bull = createBullmqEventPublisher({
      connection: conn(),
      environment: 'development',
      logger,
      createQueue: harness.createQueue,
    });
    const published: string[] = [];
    // the same publisher, observed: what the sweep sends is what the test counts
    const spy: EventQueuePublisher = {
      ...bull,
      async publish(envelope) {
        published.push(envelope.event_id);
        await bull.publish(envelope);
      },
    };
    const dispatcher = createOutboxDispatcher({
      database: db(),
      publisher: bull,
      logger,
      settings: {
        batchSize: 50,
        maxAttempts: 3,
        backoffBaseMs: 100,
        backoffMaxMs: 1_000,
        publishTimeoutMs: 2_000,
      },
    });
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: SETTINGS.jobTimeoutMs,
    });
    const worker = createEventJobWorker({
      connection: conn(),
      environment: 'development',
      logger,
      settings: SETTINGS,
      prefix: harness.prefix,
      process: (job) => router.process(job),
      onExhausted: (job, error) => router.onExhausted(job, error),
    });
    const sweep = (
      publisher: Pick<
        EventQueuePublisher,
        'publish' | 'hasJob' | 'findFailedJob' | 'isAvailable'
      > = spy,
      keepOutBefore?: { consumers: ReadonlySet<string>; recordedBefore: Date },
    ) =>
      createRedispatchJob({
        database: db(),
        publisher,
        consumers,
        remoteDeliveries: [],
        logger,
        telemetry: NOOP_TELEMETRY,
        settings: SWEEP,
        maxAgeMs: MARKER_WINDOW_MS - 2 * DAY_MS,
        ...(keepOutBefore === undefined ? {} : { keepOutBefore }),
      });
    const controller = new AbortController();
    let running: Promise<void> | undefined;
    const context = () => ({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: SWEEP.runBoundMs,
      boundReached: () => false,
    });
    return {
      bull,
      spy,
      router,
      published,
      dispatch: () => dispatcher.tick(),
      sweep,
      context,
      /** The consumer runner starts only when asked, so a test can lose the job before it is taken. */
      start() {
        running ??= worker.run(controller.signal);
      },
      async stop() {
        controller.abort();
        await (running ?? worker.close());
        await bull.close();
      },
    };
  }

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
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
    connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(required('REDIS_URL')) },
      logger,
    });
    harness = createTestQueueHarness({
      connection,
      environment: 'development',
      logger,
      run: `evt003b-${randomUUID().slice(0, 8)}`,
    });
    setup = createCustomerIdentityApplication({
      database,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts, registry: SETUP_REGISTRY }),
      systemActors: { registry: SETUP_REGISTRY, keys: { VerifyUser: ['fixture-worker-verify'] } },
    });
  });

  beforeEach(() => {
    sink.clear();
  });

  afterAll(async () => {
    try {
      await harness?.close();
      await connection?.close();
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  /** A household, its PROPERTY_CREATED published by the real dispatcher, and its job lost from Redis. */
  async function publishedThenLost(run: ReturnType<typeof parts>) {
    const owner = await householdOwner();
    const created = await appendPropertyCreated(owner.householdId, owner.userId);
    const tick = await run.dispatch();
    expect(tick.published).toBeGreaterThanOrEqual(1);
    expect((await settledAt(created.eventId))?.published_at).not.toBeNull();
    await loseEveryJob();
    expect(
      await run.bull.hasJob(
        {
          event_id: created.eventId,
          event_type: 'fixora.home_intelligence.property_created',
        } as never,
        'core-jobs',
      ),
    ).toBe(false);
    return { owner, created };
  }

  test('FIX-PLAT-011 V-5: with the fixture watermark a published, unsettled row older than the run is not handed to the held-back consumer, and is settled; the same row without it is redispatched', async () => {
    const run = parts();
    try {
      const old = await publishedThenLost(run);
      const fresh = await publishedThenLost(run);
      run.start();
      // the run starts after `old` and `fresh` were published: both are older than it
      const watermark = new Date(Date.now() + 60_000);
      const keepOut = { consumers: new Set([CONSUMER]), recordedBefore: watermark };
      const held = await run.sweep(undefined, keepOut).run(run.context());
      expect(held.outcome).toBe('succeeded');
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(run.published).toEqual([]);
      expect(await grants(old.created.propertyId)).toHaveLength(0);
      expect(await grants(fresh.created.propertyId)).toHaveLength(0);
      expect(await markers(old.created.eventId)).toHaveLength(0);
      expect((await settledAt(old.created.eventId))?.redispatch_settled_at).not.toBeNull();
      expect((await settledAt(fresh.created.eventId))?.redispatch_settled_at).not.toBeNull();
    } finally {
      await run.stop();
    }
  });

  test('FIX-PLAT-011 V-5: a row published after the watermark is redispatched as usual', async () => {
    const run = parts();
    try {
      const { created } = await publishedThenLost(run);
      run.start();
      const keepOut = {
        consumers: new Set([CONSUMER]),
        recordedBefore: new Date(Date.now() - 3_600_000),
      };
      await run.sweep(undefined, keepOut).run(run.context());
      await until(async () => (await grants(created.propertyId)).length === 1);
      expect(run.published).toEqual([created.eventId]);
    } finally {
      await run.stop();
    }
  });

  test('AC-01, AC-03, AC-05: a published job that vanishes from Redis is redispatched and applied once; a second sweep changes nothing; the log holds ids only', async () => {
    const run = parts();
    try {
      const { owner, created } = await publishedThenLost(run);
      run.start();
      // without the sweep nothing is ever applied: the row is published, the job is gone
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await grants(created.propertyId)).toHaveLength(0);

      const first = await run.sweep().run(run.context());
      expect(first.outcome).toBe('succeeded');
      await until(async () => (await grants(created.propertyId)).length === 1);
      await until(async () => (await markers(created.eventId)).length === 1);
      expect(run.published).toEqual([created.eventId]);

      // a second sweep (and a third) finds the job retained in Redis or every marker present:
      // one application per consumer, nothing sent again
      await run.sweep().run(run.context());
      await run.sweep().run(run.context());
      expect(run.published).toEqual([created.eventId]);
      expect(await grants(created.propertyId)).toHaveLength(1);
      expect((await settledAt(created.eventId))?.redispatch_settled_at).not.toBeNull();

      // AC-05: event id, consumer and correlation; no payload
      const line = sink.records.find((r) => r.message === 'event redispatched');
      expect(line).toMatchObject({
        event_id: created.eventId,
        consumer: CONSUMER,
        correlation_id: created.correlation,
        event_type: 'fixora.home_intelligence.property_created',
        outcome: 'redispatched',
      });
      const text = JSON.stringify(sink.records.filter((r) => r.component === 'event-redispatch'));
      expect(text).toContain(created.eventId);
      expect(text).not.toContain(owner.householdId);
      expect(text).not.toContain(created.propertyId);
    } finally {
      await run.stop();
    }
  });

  test('AC-02: an event every consumer applied is not redispatched, and a redelivery of it changes nothing', async () => {
    const run = parts();
    try {
      const owner = await householdOwner();
      const created = await appendPropertyCreated(owner.householdId, owner.userId);
      run.start();
      await run.dispatch();
      await until(async () => (await grants(created.propertyId)).length === 1);
      await until(async () => (await markers(created.eventId)).length === 1);
      const outboxBefore = await ta().rows<{ n: string }>(
        'SELECT count(*)::text AS n FROM platform.outbox_events',
      );

      // the sweep sees the marker: settles the row, sends nothing
      await run.sweep().run(run.context());
      expect(run.published).toEqual([]);
      expect((await settledAt(created.eventId))?.redispatch_settled_at).not.toBeNull();

      // a redelivery anyway (the job lost, the envelope published again): consumeOnce answers duplicate
      await loseEveryJob();
      const [stored] = await ta().rows<{ id: string }>(
        'SELECT id FROM platform.outbox_events WHERE id = $1',
        [created.eventId],
      );
      expect(stored?.id).toBe(created.eventId);
      const { readWatchedEvents } = await import('@fixora/platform-outbox');
      await ta().rows(
        'UPDATE platform.outbox_events SET redispatch_settled_at = NULL WHERE id = $1',
        [created.eventId],
      );
      const [watched] = await db().transaction((tx) => readWatchedEvents(tx, { limit: 50 }));
      expect(watched?.envelope.event_id).toBe(created.eventId);
      if (watched === undefined) throw new Error('the row is not watched');
      await run.bull.publish(watched.envelope);
      await until(() =>
        Promise.resolve(
          sink.records.some(
            (r) =>
              r.message === 'event consumer' &&
              r.event_id === created.eventId &&
              r.outcome === 'duplicate',
          ),
        ),
      );
      expect(await grants(created.propertyId)).toHaveLength(1);
      expect(await markers(created.eventId)).toHaveLength(1);
      const outboxAfter = await ta().rows<{ n: string }>(
        'SELECT count(*)::text AS n FROM platform.outbox_events',
      );
      expect(outboxAfter).toEqual(outboxBefore);
    } finally {
      await run.stop();
    }
  });

  test('G-PROD-006-2: a parked event is started again and applied; one whose timed-out publish had arrived is applied once', async () => {
    const run = parts();
    try {
      const owner = await householdOwner();
      const landed = await appendPropertyCreated(owner.householdId, owner.userId);
      run.start();
      // `landed` was applied, but its publish timed out, so the dispatcher never marked it
      await run.dispatch();
      await until(async () => (await markers(landed.eventId)).length === 1);
      // `lost` never reached the queue at all
      const lost = await appendPropertyCreated(owner.householdId, owner.userId);
      await loseEveryJob();
      for (const { eventId } of [lost, landed]) {
        await ta().rows(
          "UPDATE platform.outbox_events SET published_at = NULL, parked_at = now(), attempt_count = 3, last_error = 'OUTBOX_PUBLISH_TIMEOUT' WHERE id = $1",
          [eventId],
        );
      }
      await run.dispatch(); // whatever else is due goes; nothing starts a parked event by itself
      for (const { eventId } of [lost, landed]) {
        expect((await settledAt(eventId))?.published_at).toBeNull();
      }
      sink.clear();
      for (const { eventId } of [lost, landed]) {
        expect(
          await db().transaction((tx) =>
            restartParkedEvent(tx, {
              eventId,
              now: new Date(),
              markerWindow: { years: 0, days: 30 },
            }),
          ),
        ).toMatchObject({ outcome: 'restarted' });
      }
      expect((await run.dispatch()).published).toBeGreaterThanOrEqual(2);
      const outcomeOf = (eventId: string) =>
        sink.records.find((r) => r.message === 'event consumer' && r.event_id === eventId)?.outcome;
      await until(() =>
        Promise.resolve(
          outcomeOf(lost.eventId) !== undefined && outcomeOf(landed.eventId) !== undefined,
        ),
      );
      expect([outcomeOf(lost.eventId), outcomeOf(landed.eventId)]).toEqual([
        'applied',
        'duplicate',
      ]);
      expect(await grants(lost.propertyId)).toHaveLength(1);
      expect(await grants(landed.propertyId)).toHaveLength(1);
    } finally {
      await run.stop();
    }
  });

  test('AC-04: a row past the redelivery cutoff is recorded for an operator and not redispatched', async () => {
    const run = parts();
    try {
      const { created } = await publishedThenLost(run);
      // the row was published 29 days ago: inside the 30-day window, past the cutoff (window less 2 days)
      await ta().rows(
        "UPDATE platform.outbox_events SET published_at = now() - interval '29 days' WHERE id = $1",
        [created.eventId],
      );
      run.start();
      const result = await run.sweep().run(run.context());
      expect(result.outcome).toBe('succeeded');
      expect(run.published).toEqual([]);
      expect(await expiredRecords(created.eventId)).toEqual([
        { last_error_code: 'EVENT_REDISPATCH_EXPIRED', status: 'open' },
      ]);
      expect((await settledAt(created.eventId))?.redispatch_settled_at).not.toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await grants(created.propertyId)).toHaveLength(0);
      // a second sweep neither records nor sends again
      await run.sweep().run(run.context());
      expect(run.published).toEqual([]);
    } finally {
      await run.stop();
    }
  });

  test('AC-06: Redis unavailable during the sweep loses nothing and re-marks nothing; the next sweep completes the work', async () => {
    const run = parts();
    try {
      const { created } = await publishedThenLost(run);
      const down = run.sweep({
        isAvailable: () => false,
        hasJob: () => Promise.reject(new Error('must not be asked while Redis is down')),
        findFailedJob: () => Promise.reject(new Error('must not be asked while Redis is down')),
        publish: () => Promise.reject(new Error('must not publish while Redis is down')),
      });
      const failed = await down.run(run.context());
      expect(failed.outcome).toBe('failed');
      expect((await settledAt(created.eventId))?.redispatch_settled_at).toBeNull();

      // Redis fails mid-sweep (the lookup is refused): nothing is marked, the run reports failed
      const flaky = run.sweep({
        isAvailable: () => true,
        hasJob: () => Promise.reject(new Error('connection lost')),
        findFailedJob: () => Promise.reject(new Error('connection lost')),
        publish: () => Promise.reject(new Error('must not publish')),
      });
      expect((await flaky.run(run.context())).outcome).toBe('failed');
      expect((await settledAt(created.eventId))?.redispatch_settled_at).toBeNull();
      expect(await grants(created.propertyId)).toHaveLength(0);

      run.start();
      expect((await run.sweep().run(run.context())).outcome).toBe('succeeded');
      await until(async () => (await grants(created.propertyId)).length === 1);
      expect(run.published).toEqual([created.eventId]);
    } finally {
      await run.stop();
    }
  });

  test('Concurrency: two sweeps at once send the lost event and it is applied once per consumer', async () => {
    const run = parts();
    try {
      const { created } = await publishedThenLost(run);
      run.start();
      const results = await Promise.all([
        run.sweep().run(run.context()),
        run.sweep().run(run.context()),
      ]);
      expect(results.map((r) => r.outcome)).toEqual(['succeeded', 'succeeded']);
      await until(async () => (await grants(created.propertyId)).length === 1);
      await until(async () => (await markers(created.eventId)).length === 1);
      // both may have sent (in production the scheduler lease allows one at a time); the job id
      // makes the second add a no-op, so Redis holds one job and the consumer applied once
      expect(run.published.length).toBeLessThanOrEqual(2);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await grants(created.propertyId)).toHaveLength(1);
      expect(await markers(created.eventId)).toHaveLength(1);
      await run.sweep().run(run.context());
      expect((await settledAt(created.eventId))?.redispatch_settled_at).not.toBeNull();
    } finally {
      await run.stop();
    }
  });

  test('Failure: a redispatched job that fails in a consumer takes the existing retry and exhaustion path, and the row settles on the open record', async () => {
    const failing = defineEventConsumer({
      name: 'operations.always-fails',
      eventType: 'fixora.home_intelligence.property_created',
      versions: [1],
      handle: () => Promise.reject(new Error('consumer failure')),
    });
    const run = parts([failing]);
    try {
      const { created } = await publishedThenLost(run);
      run.start();
      expect((await run.sweep().run(run.context())).outcome).toBe('succeeded');
      expect(run.published).toEqual([created.eventId]);
      // SETTINGS allow two attempts; the last failure writes the record under the consumer's name
      await until(async () => {
        const rows = await ta().rows<{ status: string; last_error_code: string }>(
          'SELECT status, last_error_code FROM platform.job_failures WHERE job_type = $1 AND job_id = $2',
          ['event-consumer:operations.always-fails', created.eventId],
        );
        return rows.length === 1 && rows[0]?.status === 'open';
      });
      expect(await markers(created.eventId)).toHaveLength(0);
      // the open record owns it now: the next sweep sends nothing and settles the row
      expect((await run.sweep().run(run.context())).outcome).toBe('succeeded');
      expect(run.published).toEqual([created.eventId]);
      expect((await settledAt(created.eventId))?.redispatch_settled_at).not.toBeNull();
    } finally {
      await run.stop();
    }
  });

  test('a job that ended as failed without its record is recorded once: two sweeps at once, and a writer that comes late', async () => {
    const run = parts();
    try {
      const owner = await householdOwner();
      const created = await appendPropertyCreated(owner.householdId, owner.userId);
      await run.dispatch();
      const key = (suffix: string): string => `${harness?.prefix ?? ''}:core-jobs:${suffix}`;
      // what Redis holds after BullMQ ended a job and its worker went away before writing anything
      await conn().client.lrem(key('wait'), 0, created.eventId);
      await conn().client.zadd(key('failed'), Date.now() - 61_000, created.eventId);
      await conn().client.hset(key(created.eventId), {
        finishedOn: String(Date.now() - 61_000),
        failedReason: 'job stalled more than allowable limit',
        ats: '5',
        stc: '4',
      });
      const records = () =>
        ta().rows<{ job_type: string; status: string; last_error_code: string }>(
          'SELECT job_type, status, last_error_code, attempt_count FROM platform.job_failures WHERE job_id = $1',
          [created.eventId],
        );
      await Promise.all([run.sweep().run(run.context()), run.sweep().run(run.context())]);
      const expected = {
        job_type: 'event-consumer:customer-identity.property-created',
        status: 'open',
        last_error_code: 'EVENT_JOB_STALLED',
        attempt_count: 5,
      };
      expect(await records()).toEqual([expected]);
      const envelope = JSON.parse(
        (await conn().client.hget(key(created.eventId), 'data')) ?? '{}',
      ) as unknown;
      await run.router.onExhausted(
        { id: created.eventId, name: 'event.dispatch', data: envelope, attempt: 5, final: true },
        new AppError(EVENT_JOB_STALLED),
      );
      expect(await records()).toEqual([expected]);
      expect(run.published).toEqual([]);
      await run.sweep().run(run.context());
      expect((await settledAt(created.eventId))?.redispatch_settled_at).not.toBeNull();
      expect(await records()).toEqual([expected]);
    } finally {
      await run.stop();
    }
  });

  test('G-PROD-005-1: a finished job removed for its age is not sent again, applied or failed, and the failure record stays open', async () => {
    const failing = defineEventConsumer({
      name: 'operations.always-fails',
      eventType: 'fixora.home_intelligence.property_created',
      versions: [1],
      handle: () => Promise.reject(new Error('consumer failure')),
    });
    const applying = defineEventConsumer({
      name: 'operations.always-applies',
      eventType: 'fixora.home_intelligence.property_created',
      versions: [1],
      handle: () => Promise.resolve('applied'),
    });
    const run = parts([applying, failing]);
    const cleaner = createFinishedJobCleaner({
      connection: conn(),
      environment: 'development',
      logger,
      ...(harness === undefined ? {} : { prefix: harness.prefix }),
    });
    const openRecords = (eventId: string) =>
      ta().rows<{ job_type: string }>(
        "SELECT job_type FROM platform.job_failures WHERE job_id = $1 AND status = 'open'",
        [eventId],
      );
    try {
      const owner = await householdOwner();
      const created = await appendPropertyCreated(owner.householdId, owner.userId);
      const envelope = {
        event_id: created.eventId,
        event_type: 'fixora.home_intelligence.property_created',
      } as never;
      run.start();
      await run.dispatch();
      await until(async () => (await openRecords(created.eventId)).length === 1);
      await until(async () => ((await harness?.counts('core-jobs'))?.completed ?? 0) >= 1);
      await until(async () => {
        await cleaner.clean(1, new AbortController().signal);
        return !(await run.bull.hasJob(envelope, 'core-jobs'));
      });
      for (let sweeps = 0; sweeps < 2; sweeps += 1) {
        expect((await run.sweep().run(run.context())).outcome).toBe('succeeded');
      }
      expect(run.published).toEqual([]);
      expect(await run.bull.hasJob(envelope, 'core-jobs')).toBe(false);
      expect((await markers(created.eventId)).map((m) => m.operation)).toHaveLength(1);
      expect(await openRecords(created.eventId)).toEqual([
        { job_type: 'event-consumer:operations.always-fails' },
      ]);
    } finally {
      await cleaner.close();
      await run.stop();
    }
  });

  /*
   * G-PLAT-EVT-REDELIVER-1 (Wave 8 register; FIX-RISK-009 withdrawal review A-M1; plan D-9). A worker
   * that once refused CLAIM_CLOSED version 2 left an open EVENT_CONTRACT_VIOLATION record for
   * commerce.claim-closed. The sweep is unchanged: a later worker that reads versions 1 and 2 still
   * does not redispatch the event (the open record means the consumer is not owed it) and settles the
   * row, and no later sweep looks at it again. The supported path is the operator's redelivery
   * command (requestEventRedelivery, then the worker's event-redelivery job): it delivers the stored
   * envelope to that one consumer, resolves its record and reads DELIVERED, without the sweep and
   * without Redis.
   */
  test('G-PLAT-EVT-REDELIVER-1: the sweep still settles a CLAIM_CLOSED v2 row with an open EVENT_CONTRACT_VIOLATION record without delivery; the redelivery command delivers it to that consumer only', async () => {
    const applied: string[] = [];
    const claimClosed = defineEventConsumer({
      name: 'commerce.claim-closed',
      eventType: 'fixora.trust_risk.claim_closed',
      versions: [1, 2],
      handle: (_tx, event) => {
        applied.push(event.event_id);
        return Promise.resolve('applied');
      },
    });
    const run = parts([claimClosed]);
    try {
      const claimId = randomUUID();
      const correlation = randomUUID();
      const envelope = await inContext(
        () =>
          db().transaction((tx) =>
            outbox.append(tx, {
              event_type: 'fixora.trust_risk.claim_closed',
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
        correlation,
      );
      expect((await run.dispatch()).published).toBeGreaterThanOrEqual(1);
      await loseEveryJob();
      // what an older worker that listed only version 1 wrote (apps/worker/src/consumers.ts)
      await db().transaction((tx) =>
        recordJobFailure(tx, {
          jobType: 'event-consumer:commerce.claim-closed',
          jobId: envelope.event_id,
          entityType: 'Claim',
          entityId: claimId,
          code: 'EVENT_CONTRACT_VIOLATION',
          attemptCount: 1,
          failedAt: new Date(),
          correlationId: correlation,
        }),
      );
      run.start();
      expect((await run.sweep().run(run.context())).outcome).toBe('succeeded');
      // nothing sent, nothing applied, the row settled: no later sweep looks at it again
      expect(run.published).toEqual([]);
      expect(applied).toEqual([]);
      expect(await markers(envelope.event_id)).toHaveLength(0);
      expect((await settledAt(envelope.event_id))?.redispatch_settled_at).not.toBeNull();
      expect((await run.sweep().run(run.context())).outcome).toBe('succeeded');
      expect(run.published).toEqual([]);
      expect(applied).toEqual([]);

      // the supported path: the operator's request, then the worker's redelivery job
      const requested = await db().transaction((tx) =>
        requestEventRedelivery(tx, {
          eventId: envelope.event_id,
          consumer: 'commerce.claim-closed',
          requestedByUserId: randomUUID(),
          now: new Date(),
          markerWindow: { years: 0, days: 30 },
        }),
      );
      if (requested.outcome !== 'requested') throw new Error('the request was refused');
      const redelivery = createRedeliveryJob({
        database: db(),
        router: run.router,
        consumers: [claimClosed],
        remoteDeliveries: [],
        logger,
        telemetry: NOOP_TELEMETRY,
        settings: EVENT_REDELIVERY_SETTINGS,
        markerWindow: { years: 0, days: 30 },
      });
      expect((await redelivery.run(run.context())).outcome).toBe('succeeded');
      expect(applied).toEqual([envelope.event_id]);
      expect(await markers(envelope.event_id)).toHaveLength(1);
      expect(
        await ta().rows<{ status: string }>(
          'SELECT status FROM platform.job_failures WHERE job_type = $1 AND job_id = $2',
          ['event-consumer:commerce.claim-closed', envelope.event_id],
        ),
      ).toEqual([{ status: 'resolved' }]);
      expect(
        await db().transaction((tx) => readEventRedelivery(tx, requested.redelivery.id)),
      ).toMatchObject({ status: 'DELIVERED' });
      // nothing went through Redis, and the sweep still sends nothing
      expect(run.published).toEqual([]);
      expect((await run.sweep().run(run.context())).outcome).toBe('succeeded');
      expect(run.published).toEqual([]);
    } finally {
      await run.stop();
    }
  });
});
