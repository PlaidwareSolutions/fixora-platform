import { randomUUID } from 'node:crypto';

import {
  UNAVAILABLE_CANDIDATE_POOL,
  UNAVAILABLE_TECHNICIAN_IDENTITY,
  createFulfillmentWorker,
} from '@fixora/domain-marketplace-fulfillment/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox, createOutboxDispatcher } from '@fixora/platform-outbox';
import {
  type EventQueuePublisher,
  type QueueConnection,
  createBullmqEventPublisher,
  createEventJobWorker,
  createQueueConnection,
} from '@fixora/platform-queues';
import { type TestQueueHarness, createTestQueueHarness } from '@fixora/platform-queues/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';

/**
 * FIX-FUL-005 plan D-9: the duplicate-delivery battery of the Fulfillment consumers over a REAL
 * PostgreSQL and a REAL Redis. `TECHNICIAN_SUSPENDED` goes through the real outbox, the dispatcher,
 * BullMQ and the consumer runner; the same event is then delivered again as a NEW job (the queue
 * forgot it: a Redis that lost its jobs, a redispatch) and a third time with its processed marker
 * gone: the offer is withdrawn once, one decision row exists, and nothing is published. A second
 * event of another technician on the same queue is untouched. Everything Redis-side lives under a run
 * prefix and is removed afterwards.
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
async function until(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('FIX-FUL-005: Fulfillment consumers, duplicate delivery over real PostgreSQL and Redis', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const root = findRepositoryRoot(process.cwd()) ?? '';
  const contracts = loadEventContracts({ repositoryRoot: root });
  const outbox = createOutbox({ contracts });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let connection: QueueConnection | undefined;
  let harness: TestQueueHarness | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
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
      run: `ful005-${randomUUID().slice(0, 8)}`,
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

  /** A request in OFFERING with the technician admitted and one open offer, as the offer job leaves it. */
  async function seed(technicianId: string): Promise<{ requestId: string; offerId: string }> {
    const requestId = randomUUID();
    const candidateId = randomUUID();
    const offerId = randomUUID();
    await ta().rows(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'OFFERING')`,
      [requestId, randomUUID(), randomUUID(), randomUUID()],
    );
    await ta().rows(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    await ta().rows(
      `INSERT INTO fulfillment.job_offers (id, match_candidate_id, service_request_id, technician_id, state, offered_at, expires_at)
       VALUES ($1, $2, $3, $4, 'OFFERED', now(), now() + interval '2 hours')`,
      [offerId, candidateId, requestId, technicianId],
    );
    return { requestId, offerId };
  }
  const offerState = async (offerId: string) =>
    (
      await ta().rows<{ state: string }>('SELECT state FROM fulfillment.job_offers WHERE id = $1', [
        offerId,
      ])
    )[0]?.state;
  const count = async (text: string, params: readonly string[]) =>
    Number((await ta().rows<{ n: string }>(text, params))[0]?.n);

  test('a duplicate, a re-enqueued and a marker-less delivery of one suspension withdraw the offer once and append nothing', async () => {
    if (connection === undefined || harness === undefined) throw new Error('not initialised');
    const fulfillment = createFulfillmentWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      pool: UNAVAILABLE_CANDIDATE_POOL,
      technicians: UNAVAILABLE_TECHNICIAN_IDENTITY,
      matching: { wired: false },
      jobs: { intervalMs: 60_000, runBoundMs: 30_000, pageSize: 50 },
      retry: { maxConsecutiveFailures: 3, backoffBaseMs: 60_000, backoffMaxMs: 600_000 },
    });
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: fulfillment.consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: SETTINGS.jobTimeoutMs,
    });
    const publisher: EventQueuePublisher = createBullmqEventPublisher({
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
    const worker = createEventJobWorker({
      connection,
      environment: 'development',
      logger,
      settings: SETTINGS,
      prefix: harness.prefix,
      stalledIntervalMs: 1_000,
      process: (job) => router.process(job),
      onExhausted: (job, error) => router.onExhausted(job, error),
    });
    const controller = new AbortController();
    const running = worker.run(controller.signal);
    try {
      const target = randomUUID();
      const bystander = randomUUID();
      const mine = await seed(target);
      const theirs = await seed(bystander);
      const aggregateId = target;
      const envelope = await runWithContext({ correlation_id: randomUUID() }, () =>
        db().transaction((tx) =>
          outbox.append(tx, {
            event_type: 'fixora.marketplace_supply.technician_suspended',
            event_version: 1,
            producer: 'marketplace-supply',
            aggregate_type: 'Technician',
            aggregate_id: aggregateId,
            occurred_at: new Date(),
            actor_type: 'user',
            actor_id: randomUUID(),
            market_id: null,
            causation_id: null,
            payload: {
              technician_id: target,
              contractor_id: randomUUID(),
              previous_status: 'ACTIVE',
              status: 'SUSPENDED',
              reason_code: 'POLICY_VIOLATION',
              technician_version: 3,
            },
          }),
        ),
      );
      const outboxBefore = await count(
        'SELECT count(*) AS n FROM platform.outbox_events WHERE aggregate_id = $1',
        [mine.requestId],
      );

      // delivery 1: the real dispatcher, BullMQ and the consumer runner
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
      await until(async () => (await offerState(mine.offerId)) === 'WITHDRAWN');
      const decisions = () =>
        count(
          "SELECT count(*) AS n FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'ADMISSION_WITHDRAWN'",
          [mine.requestId],
        );
      await until(async () => (await decisions()) === 1);

      // delivery 2: the queue lost its jobs and the same event is enqueued again as a new job
      const keys = await harness.remainingKeys();
      if (keys.length > 0) await connection.client.del(...keys);
      await publisher.publish(envelope);
      // the runner took the second job and the consumer answered "duplicate" (the marker absorbed it)
      await until(() =>
        Promise.resolve(
          sink.records.some(
            (r) =>
              r.message === 'event consumer' &&
              r.event_id === envelope.event_id &&
              r.outcome === 'duplicate',
          ),
        ),
      );
      expect(
        sink.records.filter(
          (r) =>
            r.message === 'event consumer' &&
            r.event_id === envelope.event_id &&
            r.outcome === 'applied',
        ),
      ).toHaveLength(1);
      expect(await decisions()).toBe(1);
      expect(await offerState(mine.offerId)).toBe('WITHDRAWN');

      // delivery 3: the processed marker is gone (retention), the durable operation key still absorbs it
      const consumer = fulfillment.consumers.find((c) => c.eventType === envelope.event_type);
      if (consumer === undefined) throw new Error('no consumer');
      await db().transaction((tx) => consumer.handle(tx, envelope));
      expect(await decisions()).toBe(1);

      // the other technician's offer is untouched, and nothing was published by the withdrawal
      expect(await offerState(theirs.offerId)).toBe('OFFERED');
      expect(
        await count('SELECT count(*) AS n FROM platform.outbox_events WHERE aggregate_id = $1', [
          mine.requestId,
        ]),
      ).toBe(outboxBefore);
    } finally {
      controller.abort();
      await running;
      await publisher.close();
    }
  }, 60_000);
});
