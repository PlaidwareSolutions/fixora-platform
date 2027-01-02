import { randomUUID } from 'node:crypto';

import { createOperationsTimeline } from '@fixora/domain-operations/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import {
  type EventContracts,
  findRepositoryRoot,
  loadEventContracts,
} from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox, createOutboxDispatcher } from '@fixora/platform-outbox';
import {
  type QueueConnection,
  createBullmqEventPublisher,
  createEventJobWorker,
  createQueueConnection,
} from '@fixora/platform-queues';
import { type TestQueueHarness, createTestQueueHarness } from '@fixora/platform-queues/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';
import { createRedispatchJob } from './redispatch.js';

/**
 * G-COM-004-1 step 1 over a REAL PostgreSQL and a REAL Redis: `WORK_ORDER_CANCELLED`, appended
 * through the real outbox and published by the dispatcher, reaches the Operations timeline through
 * the real router. The second half holds the deployment-order statement of
 * `docs/implementation/G-COM-004-1-step-1-plan.md` section 7: what waits, and what does not.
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
const SETTINGS = {
  concurrency: 2,
  maxAttempts: 2,
  backoffBaseMs: 50,
  backoffMaxMs: 100,
  jobTimeoutMs: 5_000,
  jobRetentionMs: 60_000,
};
const TYPE = 'fixora.service_execution.work_order_cancelled';
const CONSUMER = 'ops-timeline.service_execution.work_order_cancelled';

async function until(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('G-COM-004-1 step 1: WORK_ORDER_CANCELLED reaches the Operations timeline', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const contracts = loadEventContracts({
    repositoryRoot: findRepositoryRoot(process.cwd()) ?? '',
  });
  const outbox = createOutbox({ contracts });
  const consumers = createOperationsTimeline().consumers;
  /** What a worker built before this change carries: neither the contract nor the consumer. */
  const oldContracts: EventContracts = {
    ...contracts,
    byType: new Map([...contracts.byType].filter(([type]) => type !== TYPE)),
  };
  const oldConsumers = consumers.filter((c) => c.eventType !== TYPE);
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let connection: QueueConnection | undefined;
  let harness: TestQueueHarness | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };
  const rows = <T extends Record<string, unknown>>(text: string, params: readonly string[]) => {
    if (admin === undefined) throw new Error('not initialised');
    return admin.rows<T>(text, params);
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
      run: `gcom0041-${randomUUID().slice(0, 8)}`,
    });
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

  const append = async () => {
    const workOrderId = randomUUID();
    const requestId = randomUUID();
    const event = await runWithContext({ correlation_id: randomUUID() }, () =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: TYPE,
          event_version: 1,
          producer: 'service-execution',
          aggregate_type: 'WorkOrder',
          aggregate_id: workOrderId,
          occurred_at: new Date(),
          actor_type: 'user',
          actor_id: randomUUID(),
          market_id: null,
          causation_id: null,
          payload: {
            work_order_id: workOrderId,
            service_request_id: requestId,
            state: 'CANCELLED',
            cause: 'ASSIGNMENT_ENDED',
            cancelled_at: new Date().toISOString(),
          },
        }),
      ),
    );
    return { event, workOrderId, requestId };
  };
  const timelineOf = (eventId: string) =>
    rows<{ subject_type: string; subject_id: string }>(
      'SELECT * FROM operations.timeline_entries WHERE event_id = $1 ORDER BY subject_type',
      [eventId],
    );
  const outboxRow = async (eventId: string) =>
    (
      await rows<{ published_at: Date | null; redispatch_settled_at: Date | null }>(
        'SELECT published_at, redispatch_settled_at FROM platform.outbox_events WHERE id = $1',
        [eventId],
      )
    )[0];

  /** One worker process: the dispatcher, the router over its contracts and consumers, the sweep. */
  function workerOf(using: EventContracts, own: readonly EventConsumer[]) {
    if (connection === undefined || harness === undefined) throw new Error('not initialised');
    const router = createConsumerRouter({
      database: db(),
      contracts: using,
      consumers: own,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: SETTINGS.jobTimeoutMs,
    });
    const publisher = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger,
      createQueue: harness.createQueue,
    });
    const dispatcher = createOutboxDispatcher({
      database: db(),
      publisher,
      logger,
      settings: {
        batchSize: 50,
        maxAttempts: 3,
        backoffBaseMs: 100,
        backoffMaxMs: 1_000,
        publishTimeoutMs: 2_000,
      },
    });
    const jobs = createEventJobWorker({
      connection,
      environment: 'development',
      logger,
      settings: SETTINGS,
      prefix: harness.prefix,
      stalledIntervalMs: 1_000,
      process: (job) => router.process(job),
      onExhausted: (job, error) => router.onExhausted(job, error),
    });
    const sweep = createRedispatchJob({
      database: db(),
      publisher,
      consumers: own,
      remoteDeliveries: [],
      logger,
      telemetry: NOOP_TELEMETRY,
      settings: { intervalMs: 60_000, runBoundMs: 30_000, pageSize: 200 },
      maxAgeMs: 28 * 86_400_000,
    });
    const controller = new AbortController();
    const running = jobs.run(controller.signal);
    return {
      router,
      publisher,
      dispatch: () => dispatcher.tick(),
      sweep: () =>
        sweep.run({
          signal: new AbortController().signal,
          correlationId: randomUUID(),
          runBoundMs: 30_000,
          boundReached: () => false,
        }),
      async stop() {
        controller.abort();
        await running;
      },
    };
  }
  /** As a redelivery after BullMQ's retention would find it: the finished job's keys are gone. */
  const forgetJobs = async () => {
    const keys = (await harness?.remainingKeys()) ?? [];
    if (keys.length > 0) await connection?.client.del(...keys);
  };

  test('one event writes one entry per subject, a repeated delivery none, and only identifiers, the type and times are kept', async () => {
    const worker = workerOf(contracts, consumers);
    try {
      expect(worker.router.routes[TYPE]).toEqual([CONSUMER]);
      const { event, workOrderId, requestId } = await append();
      await worker.dispatch();
      await until(async () => (await timelineOf(event.event_id)).length > 0);
      await forgetJobs();
      await worker.publisher.publish(event);
      await until(() =>
        Promise.resolve(
          sink.records.some(
            (r) =>
              r.message === 'event consumer' &&
              r.event_id === event.event_id &&
              r.consumer === CONSUMER &&
              r.outcome === 'duplicate',
          ),
        ),
      );
      const entries = await timelineOf(event.event_id);
      expect(entries.map((e) => [e.subject_type, e.subject_id])).toEqual([
        ['SERVICE_REQUEST', requestId],
        ['WORK_ORDER', workOrderId],
      ]);
      expect(Object.keys(entries[0] ?? {}).sort()).toEqual([
        'event_id',
        'event_type',
        'event_version',
        'id',
        'occurred_at',
        'producer',
        'recorded_at',
        'subject_id',
        'subject_type',
      ]);
      expect(JSON.stringify(entries)).not.toContain('ASSIGNMENT_ENDED');
    } finally {
      await worker.stop();
    }
  });

  test('deployment order: with no worker running the event waits in the outbox, and the new worker applies it', async () => {
    const { event } = await append();
    expect(await outboxRow(event.event_id)).toEqual({
      published_at: null,
      redispatch_settled_at: null,
    });
    const worker = workerOf(contracts, consumers);
    try {
      await worker.dispatch();
      await until(async () => (await timelineOf(event.event_id)).length === 2);
    } finally {
      await worker.stop();
    }
  });

  test('deployment order: an old worker refuses the event and settles it, so the new worker does not pick it up by itself; a redelivery applies it once', async () => {
    const { event } = await append();
    const refused = () =>
      rows<{ status: string; last_error_code: string }>(
        "SELECT status, last_error_code FROM platform.job_failures WHERE job_type = 'event-router' AND job_id = $1",
        [event.event_id],
      );
    const old = workerOf(oldContracts, oldConsumers);
    try {
      await old.dispatch();
      await until(async () => (await refused()).length === 1);
      expect(await refused()).toEqual([
        { status: 'open', last_error_code: 'EVENT_CONTRACT_VIOLATION' },
      ]);
      await old.sweep();
    } finally {
      await old.stop();
    }
    expect((await outboxRow(event.event_id))?.published_at).not.toBeNull();
    expect((await outboxRow(event.event_id))?.redispatch_settled_at).not.toBeNull();
    await forgetJobs();

    const next = workerOf(contracts, consumers);
    try {
      expect((await next.dispatch()).published).toBe(0);
      expect((await next.sweep()).summary).toMatchObject({ redispatched: 0 });
      expect(await timelineOf(event.event_id)).toEqual([]);
      expect(await next.router.redeliver(event, CONSUMER)).toEqual({ status: 'DELIVERED' });
      expect(await next.router.redeliver(event, CONSUMER)).toEqual({ status: 'ALREADY_APPLIED' });
      expect(await timelineOf(event.event_id)).toHaveLength(2);
      // the router's own record names no consumer: a person closes it
      expect((await refused())[0]?.status).toBe('open');
    } finally {
      await next.stop();
    }
  });

  test('deployment order: an event the old worker refused but had not settled is sent again by the new worker', async () => {
    const { event } = await append();
    const old = workerOf(oldContracts, oldConsumers);
    try {
      await old.dispatch();
      await until(
        async () =>
          (
            await rows(
              "SELECT 1 FROM platform.job_failures WHERE job_type = 'event-router' AND job_id = $1",
              [event.event_id],
            )
          ).length === 1,
      );
    } finally {
      await old.stop();
    }
    await forgetJobs();
    const next = workerOf(contracts, consumers);
    try {
      await next.sweep();
      await until(async () => (await timelineOf(event.event_id)).length === 2);
    } finally {
      await next.stop();
    }
  });
});
