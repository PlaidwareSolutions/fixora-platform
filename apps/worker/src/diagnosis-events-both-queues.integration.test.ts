import { randomUUID } from 'node:crypto';

import { createOperationsTimeline } from '@fixora/domain-operations/application';
import type { EventEnvelope } from '@fixora/event-types';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { consumeOnce } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox, createOutboxDispatcher, recordJobFailure } from '@fixora/platform-outbox';
import {
  type QueueConnection,
  type QueueName,
  createBullmqEventPublisher,
  createEventJobWorker,
  createLoggedQueueFactory,
  createQueueConnection,
  queuePrefix,
} from '@fixora/platform-queues';
import { type TestQueueHarness, createTestQueueHarness } from '@fixora/platform-queues/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { startWorker } from './bootstrap.js';
import { createConsumerRouter } from './consumers.js';
import { createRedispatchJob } from './redispatch.js';
import { REMOTE_DELIVERIES } from './remote-deliveries.js';

/**
 * G-OPS-004-7 against real PostgreSQL and Redis. Staff never saw "submitted" or "photo uploaded" on a
 * case: both events went to the AI worker's queue alone. The first part runs the **real worker**
 * (`startWorker`, every consumer and job it composes) and reads the timeline. The second runs the real
 * dispatcher, router, publisher and sweep under a prefix of their own, one step at a time, for what
 * must happen when Redis is emptied and while two versions of the workers run together. The AI worker
 * itself is another deployable: here its half is only its finished marker and its queue; its own
 * suites prove that it writes the one and reads the other.
 */
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} must be set`);
  return value;
}
async function until(check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const SUBMITTED = 'fixora.diagnosis_ai.diagnostic_case_submitted';
const UPLOADED = 'fixora.diagnosis_ai.media_uploaded';
const FINISHED: Readonly<Record<string, string>> = {
  [SUBMITTED]: 'diagnosis.ai-case-finished',
  [UPLOADED]: 'diagnosis.ai-media-finished',
};
const SOURCE = (): Record<string, string> => ({
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
  DATABASE_URL: required('DATABASE_URL'),
  REDIS_URL: required('REDIS_URL'),
  OUTBOX_DISPATCH_POLL_INTERVAL_MS: '100',
  OUTBOX_DISPATCH_BATCH_SIZE: '10',
  OUTBOX_DISPATCH_MAX_ATTEMPTS: '3',
  OUTBOX_DISPATCH_BACKOFF_BASE_MS: '100',
  OUTBOX_DISPATCH_BACKOFF_MAX_MS: '1000',
  OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: '2000',
  RETENTION_EXPIRY_INTERVAL_MS: '3600000',
  RETENTION_EXPIRY_BATCH_SIZE: '500',
  RETENTION_EXPIRY_MAX_BATCHES_PER_RUN: '100',
  RETENTION_EXPIRY_RUN_BOUND_MS: '600000',
  POLICY_EFFECTIVE_DATE_INTERVAL_MS: '300000',
  POLICY_EFFECTIVE_DATE_RUN_BOUND_MS: '60000',
  EVENT_CONSUMER_CONCURRENCY: '2',
  EVENT_CONSUMER_MAX_ATTEMPTS: '3',
  EVENT_CONSUMER_BACKOFF_BASE_MS: '100',
  EVENT_CONSUMER_BACKOFF_MAX_MS: '200',
  EVENT_CONSUMER_JOB_TIMEOUT_MS: '6000',
  EVENT_CONSUMER_JOB_RETENTION_MS: '60000',
  ACCOUNT_DELETION_INTERVAL_MS: '86400000',
  ACCOUNT_DELETION_RUN_BOUND_MS: '60000',
});

describe('G-OPS-004-7: a submitted case and an uploaded photo reach the timeline and the AI worker', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const contracts = loadEventContracts({
    repositoryRoot: findRepositoryRoot(process.cwd()) ?? '',
  });
  const outbox = createOutbox({ contracts });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let connection: QueueConnection | undefined;
  let harness: TestQueueHarness | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };
  const conn = (): QueueConnection => {
    if (connection === undefined) throw new Error('not initialised');
    return connection;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('not initialised');
    return admin;
  };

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
      run: `gops0047-${randomUUID().slice(0, 8)}`,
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

  const append = (type: typeof SUBMITTED | typeof UPLOADED): Promise<EventEnvelope> => {
    const caseId = randomUUID();
    return runWithContext({ correlation_id: randomUUID() }, () =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: type,
          event_version: 1,
          producer: 'diagnosis-ai',
          aggregate_type: 'DiagnosticCase',
          aggregate_id: caseId,
          occurred_at: new Date(),
          actor_type: 'user',
          actor_id: randomUUID(),
          market_id: null,
          causation_id: null,
          payload:
            type === SUBMITTED
              ? {
                  diagnostic_case_id: caseId,
                  case_version: 4,
                  property_id: randomUUID(),
                  status: 'SUBMITTED',
                  verified_media_count: 1,
                  safety_check_id: randomUUID(),
                  safety_check_outcome: 'allow',
                  safety_policy_decision_id: randomUUID(),
                  property_context_version: 3,
                }
              : {
                  diagnostic_case_id: caseId,
                  case_version: 3,
                  media_asset_id: randomUUID(),
                  object_class: 'original',
                  content_type: 'image/jpeg',
                  size_bytes: 1000,
                  processing_status: 'UPLOADED',
                  verified_at: new Date().toISOString(),
                },
        }),
      ),
    );
  };
  const timelineOf = (eventId: string) =>
    ta().rows<{ subject_type: string; subject_id: string; event_type: string }>(
      'SELECT subject_type, subject_id, event_type FROM operations.timeline_entries WHERE event_id = $1',
      [eventId],
    );
  const rowOf = async (eventId: string) =>
    (
      await ta().rows<{ published_at: Date | null; redispatch_settled_at: Date | null }>(
        'SELECT published_at, redispatch_settled_at FROM platform.outbox_events WHERE id = $1',
        [eventId],
      )
    )[0];
  const settled = async (eventId: string): Promise<boolean> =>
    ((await rowOf(eventId))?.redispatch_settled_at ?? null) !== null;
  /** What the AI worker writes when it has finished the delivery. */
  const aiFinishes = (event: EventEnvelope): Promise<unknown> =>
    db().transaction((tx) =>
      consumeOnce(tx, { consumer: FINISHED[event.event_type] ?? '', event }, () =>
        Promise.resolve(),
      ),
    );

  test('the real worker: both events are on the timeline and wait for the AI worker; one that an older worker sent to the AI queue alone is filled in by the sweep', async () => {
    // before the deployment: published, its job on ai-media only, no timeline entry
    const older = await append(SUBMITTED);
    const aiQueue = createLoggedQueueFactory(logger)('ai-media', {
      connection: conn().client,
      prefix: queuePrefix('development'),
    });
    await aiQueue.add('event.dispatch', older, { jobId: older.event_id });
    await ta().rows('UPDATE platform.outbox_events SET published_at = now() WHERE id = $1', [
      older.event_id,
    ]);
    const submitted = await append(SUBMITTED);
    const uploaded = await append(UPLOADED);
    const all = [older, submitted, uploaded];

    const controller = new AbortController();
    const running = startWorker({
      source: SOURCE(),
      signal: controller.signal,
      sink: createMemorySink(),
    });
    try {
      await until(async () => {
        const found = await Promise.all(all.map((e) => timelineOf(e.event_id)));
        return found.every((entries) => entries.length > 0);
      });
      for (const event of all) {
        expect(await timelineOf(event.event_id)).toEqual([
          {
            subject_type: 'DIAGNOSTIC_CASE',
            subject_id: event.aggregate_id,
            event_type: event.event_type,
          },
        ]);
        // the AI worker's half waits on its own queue, and the row is not called finished
        expect(await aiQueue.getJob(event.event_id)).toBeDefined();
        expect(await settled(event.event_id)).toBe(false);
      }
    } finally {
      controller.abort();
      await running;
      for (const event of all) {
        const job = (await aiQueue.getJob(event.event_id)) as
          { remove(): Promise<void> } | undefined;
        await job?.remove();
      }
      await aiQueue.close();
      await ta().rows('UPDATE platform.outbox_events SET redispatch_settled_at = now()');
    }
  }, 60_000);

  /** The worker's own parts over a prefix of the run, each step made by hand. */
  function parts() {
    if (harness === undefined) throw new Error('not initialised');
    const own = harness;
    const consumers = createOperationsTimeline().consumers;
    const bull = createBullmqEventPublisher({
      connection: conn(),
      environment: 'development',
      logger,
      createQueue: own.createQueue,
    });
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: 5_000,
    });
    const resent: string[] = [];
    const sweep = createRedispatchJob({
      database: db(),
      publisher: {
        isAvailable: () => bull.isAvailable(),
        hasJob: (envelope, queue) => bull.hasJob(envelope, queue),
        findFailedJob: (envelope, queue) => bull.findFailedJob(envelope, queue),
        publish: async (envelope, queue) => {
          resent.push(`${String(queue)}|${envelope.event_id}`);
          await bull.publish(envelope, queue);
        },
      },
      consumers,
      remoteDeliveries: REMOTE_DELIVERIES,
      logger,
      telemetry: NOOP_TELEMETRY,
      settings: { intervalMs: 60_000, runBoundMs: 30_000, pageSize: 200 },
      maxAgeMs: 28 * 86_400_000,
    });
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
    return {
      resent,
      dispatch: () => dispatcher.tick(),
      sweep: () =>
        sweep.run({
          signal: new AbortController().signal,
          correlationId: randomUUID(),
          runBoundMs: 30_000,
          boundReached: () => false,
        }),
      holds: (event: EventEnvelope, queue: QueueName) => bull.hasJob(event, queue),
      /** An older main worker's publish: the AI queue alone. */
      oldPublish: async (event: EventEnvelope) => {
        await bull.publish(event, 'ai-media');
        await ta().rows('UPDATE platform.outbox_events SET published_at = now() WHERE id = $1', [
          event.event_id,
        ]);
      },
      /** Runs the core-jobs consumers until `check` holds. */
      async consumeUntil(check: () => Promise<boolean>) {
        const controller = new AbortController();
        const running = createEventJobWorker({
          connection: conn(),
          environment: 'development',
          logger,
          settings: {
            concurrency: 1,
            maxAttempts: 2,
            backoffBaseMs: 50,
            backoffMaxMs: 100,
            jobTimeoutMs: 5_000,
            jobRetentionMs: 60_000,
          },
          prefix: own.prefix,
          process: (job) => router.process(job),
          onExhausted: (job, error) => router.onExhausted(job, error),
        }).run(controller.signal);
        try {
          await until(check);
        } finally {
          controller.abort();
          await running;
        }
      },
      /** Redis lost and rebuilt empty: every key of this run is gone. */
      async emptyRedis() {
        const keys = await own.remainingKeys();
        if (keys.length > 0) await conn().client.del(...keys);
      },
    };
  }

  test.each([SUBMITTED, UPLOADED] as const)(
    '%s: Redis is emptied twice: first both halves come back, then only the one not finished, and nothing after both are',
    async (type) => {
      const p = parts();
      const event = await append(type);
      const id = event.event_id;
      await p.dispatch();
      expect(await p.holds(event, 'core-jobs')).toBe(true);
      expect(await p.holds(event, 'ai-media')).toBe(true);
      await p.sweep();
      expect(p.resent).toEqual([]);

      await p.emptyRedis();
      await p.sweep();
      expect(p.resent).toEqual([`core-jobs|${id}`, `ai-media|${id}`]);
      await p.consumeUntil(async () => (await timelineOf(id)).length === 1);

      // the timeline is done; the lost AI job still comes back, alone
      await p.emptyRedis();
      await p.sweep();
      expect(p.resent.slice(2)).toEqual([`ai-media|${id}`]);
      expect(await settled(id)).toBe(false);

      // the AI worker finishes: Redis may lose everything, and nothing is sent to it again
      await aiFinishes(event);
      await p.emptyRedis();
      await p.sweep();
      expect(p.resent).toHaveLength(3);
      expect(await settled(id)).toBe(true);
      expect(await timelineOf(id)).toHaveLength(1);
    },
    60_000,
  );

  test('a deployment, new main worker beside the old AI worker: work done without a marker is sent once more, only to the AI queue, until a new AI worker writes it', async () => {
    const p = parts();
    const event = await append(SUBMITTED);
    const id = event.event_id;
    await p.dispatch();
    await p.consumeUntil(async () => (await timelineOf(id)).length === 1);
    // the old AI worker finished; its job is still kept, so nothing is sent
    await p.sweep();
    expect(p.resent).toEqual([]);
    // its kept job is cleaned up: one more delivery, which that worker's own suite proves is harmless
    await p.emptyRedis();
    await p.sweep();
    await p.sweep();
    expect(p.resent).toEqual([`ai-media|${id}`]);
    await aiFinishes(event);
    await p.sweep();
    expect(await settled(id)).toBe(true);
    expect(await timelineOf(id)).toHaveLength(1);
  }, 60_000);

  test('a deployment, old main worker beside the new AI worker: the AI half is finished and the timeline half is not lost; the new main worker sends it to core-jobs alone', async () => {
    const p = parts();
    const event = await append(UPLOADED);
    const id = event.event_id;
    await p.oldPublish(event);
    await aiFinishes(event);
    await p.emptyRedis();
    await p.sweep();
    expect(p.resent).toEqual([`core-jobs|${id}`]);
    await p.consumeUntil(async () => (await timelineOf(id)).length === 1);
    await p.sweep();
    expect(await settled(id)).toBe(true);
    expect(p.resent).toHaveLength(1);
  }, 60_000);

  test('an AI delivery that ended in a failure record belongs to a person: the row is settled and the AI queue gets nothing', async () => {
    const p = parts();
    const event = await append(SUBMITTED);
    const id = event.event_id;
    await p.dispatch();
    await p.consumeUntil(async () => (await timelineOf(id)).length === 1);
    await db().transaction((tx) =>
      recordJobFailure(tx, {
        jobType: 'ai-media:RunOrchestrator',
        jobId: id,
        entityType: 'DiagnosticCase',
        entityId: event.aggregate_id,
        code: 'AI_ORCHESTRATOR_WAITING',
        attemptCount: 3,
        failedAt: new Date(),
        correlationId: event.correlation_id,
      }),
    );
    await p.emptyRedis();
    await p.sweep();
    expect(p.resent).toEqual([]);
    expect(await settled(id)).toBe(true);
  }, 60_000);
});
