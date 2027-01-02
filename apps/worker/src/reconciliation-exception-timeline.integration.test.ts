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
 * G-COM-004-9, the reader half, over a REAL PostgreSQL and a REAL Redis:
 * `RECONCILIATION_EXCEPTION_CREATED` versions 1 and 2, appended through the real outbox, reach the
 * Operations timeline through the real router. The last test holds the deployment order of
 * `docs/implementation/G-COM-004-9-plan.md` section 6: a worker that knows only version 1 refuses
 * version 2 and finishes it.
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
const TYPE = 'fixora.commerce.reconciliation_exception_created';
const CONSUMER = 'ops-timeline.commerce.reconciliation_exception_created';

async function until(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('G-COM-004-9: the Operations timeline reads version 2 of a reconciliation exception', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const contracts = loadEventContracts({
    repositoryRoot: findRepositoryRoot(process.cwd()) ?? '',
  });
  const outbox = createOutbox({ contracts });
  const consumers = createOperationsTimeline().consumers;
  /** What a worker built before this change carries: version 1 only, contract and consumer. */
  const known = contracts.byType.get(TYPE);
  const versionOne = known?.versions.get(1);
  if (known === undefined || versionOne === undefined) throw new Error('version 1');
  const oldContracts: EventContracts = {
    ...contracts,
    byType: new Map([
      ...contracts.byType,
      [TYPE, { identity: known.identity, versions: new Map([[1, versionOne]]) }],
    ]),
  };
  const oldConsumers = consumers.map((c) => (c.eventType === TYPE ? { ...c, versions: [1] } : c));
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
      run: `gcom0049-${randomUUID().slice(0, 8)}`,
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

  const append = (version: 1 | 2, paymentId: string | null, kind: string) => {
    const itemId = randomUUID();
    return runWithContext({ correlation_id: randomUUID() }, () =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: TYPE,
          event_version: version,
          producer: 'commerce',
          aggregate_type: 'ReconciliationItem',
          aggregate_id: itemId,
          occurred_at: new Date(),
          actor_type: 'user',
          actor_id: randomUUID(),
          market_id: null,
          causation_id: null,
          payload: {
            reconciliation_item_id: itemId,
            payment_id: paymentId,
            kind,
            difference: { amount_minor: 0, currency: 'USD' },
          },
        }),
      ),
    );
  };
  const failuresOf = (eventId: string) =>
    rows<{ job_type: string; status: string; last_error_code: string }>(
      'SELECT job_type, status, last_error_code FROM platform.job_failures WHERE job_id = $1',
      [eventId],
    );
  const outcomesOf = (eventId: string) =>
    sink.records
      .filter(
        (r) => r.message === 'event consumer' && r.event_id === eventId && r.consumer === CONSUMER,
      )
      .map((r) => r.outcome);
  const timelineOf = (eventId: string) =>
    rows<{ event_version: number; subject_type: string; subject_id: string }>(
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

  test('versions 1 and 2 each write one entry on their payment; a repeated delivery writes none', async () => {
    const worker = workerOf(contracts, consumers);
    try {
      for (const version of [1, 2] as const) {
        const paymentId = randomUUID();
        const event = await append(version, paymentId, 'PROVIDER_OUTCOME_UNKNOWN');
        await worker.dispatch();
        await until(async () => (await timelineOf(event.event_id)).length > 0);
        await forgetJobs();
        await worker.publisher.publish(event);
        await until(() => Promise.resolve(outcomesOf(event.event_id).includes('duplicate')));
        expect(
          (await timelineOf(event.event_id)).map((e) => [
            e.event_version,
            e.subject_type,
            e.subject_id,
          ]),
        ).toEqual([[version, 'PAYMENT', paymentId]]);
        expect(await failuresOf(event.event_id)).toEqual([]);
      }
    } finally {
      await worker.stop();
    }
  });

  test.each(['UNMATCHED_REFUND', 'PROVIDER_OUTCOME_UNKNOWN'])(
    'version 2 with no payment (%s) is finished: no entry, no failure, and the sweep sends it no more',
    async (kind) => {
      const event = await append(2, null, kind);
      const worker = workerOf(contracts, consumers);
      try {
        await worker.dispatch();
        await until(() => Promise.resolve(outcomesOf(event.event_id).length > 0));
        expect(outcomesOf(event.event_id)).toEqual(['skipped']);
        expect(await timelineOf(event.event_id)).toEqual([]);
        expect(await failuresOf(event.event_id)).toEqual([]);
        expect((await worker.sweep()).summary).toMatchObject({ redispatched: 0 });
        expect((await outboxRow(event.event_id))?.redispatch_settled_at).not.toBeNull();
      } finally {
        await worker.stop();
      }
    },
  );

  test('deployment order: a worker that knows only version 1 refuses version 2 and finishes it; the new worker does not pick it up, and a redelivery applies it once', async () => {
    const event = await append(2, randomUUID(), 'PROVIDER_OUTCOME_UNKNOWN');
    const old = workerOf(oldContracts, oldConsumers);
    try {
      await old.dispatch();
      await until(async () => (await failuresOf(event.event_id)).length === 1);
      expect(await failuresOf(event.event_id)).toEqual([
        { job_type: 'event-router', status: 'open', last_error_code: 'EVENT_CONTRACT_VIOLATION' },
      ]);
      await old.sweep();
    } finally {
      await old.stop();
    }
    expect((await outboxRow(event.event_id))?.redispatch_settled_at).not.toBeNull();
    await forgetJobs();

    const next = workerOf(contracts, consumers);
    try {
      expect((await next.dispatch()).published).toBe(0);
      expect((await next.sweep()).summary).toMatchObject({ redispatched: 0 });
      expect(await timelineOf(event.event_id)).toEqual([]);
      expect(await next.router.redeliver(event, CONSUMER)).toEqual({ status: 'DELIVERED' });
      expect(await next.router.redeliver(event, CONSUMER)).toEqual({ status: 'ALREADY_APPLIED' });
      // G-PLAT-EVT-ROUTER-1: the refusal named no consumer, so the delivery leaves its record open
      expect(await failuresOf(event.event_id)).toEqual([
        { job_type: 'event-router', status: 'open', last_error_code: 'EVENT_CONTRACT_VIOLATION' },
      ]);
      expect(await timelineOf(event.event_id)).toHaveLength(1);
    } finally {
      await next.stop();
    }
  });
});
