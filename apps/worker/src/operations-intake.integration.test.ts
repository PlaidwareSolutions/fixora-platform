import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import type { EventEnvelope } from '@fixora/event-types';
import { CASE_SIGNALS, createOperationsCaseIntake } from '@fixora/domain-operations/application';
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
  type QueueConnection,
  createBullmqEventPublisher,
  createEventJobWorker,
  createQueueConnection,
} from '@fixora/platform-queues';
import { type TestQueueHarness, createTestQueueHarness } from '@fixora/platform-queues/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';

/**
 * FIX-OPS-004 Part A1 acceptance criterion 1 and Part B (criterion 4) over a REAL PostgreSQL and a
 * REAL Redis: each of the thirteen signals, appended through the real outbox and published by the dispatcher to BullMQ,
 * is consumed by the Operations case intake through the real runner and router (which validates the
 * envelope against its registered contract) and opens exactly one case with one signal record and
 * one OPS_CASE_CREATED; the same event published again creates nothing more. Redis keys live under
 * a run prefix.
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

describe('FIX-OPS-004: the Operations case intake through the real router and Redis', () => {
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
      run: `ops004-${randomUUID().slice(0, 8)}`,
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

  const count = async (text: string, params: readonly string[] = []) =>
    Number((await ta().rows<{ n: string }>(text, params))[0]?.n);

  /** A fresh event of a signal about `subjectId`, from its registered example. */
  function signalInput(eventType: string, subjectId: string) {
    const entry = contracts.registry.events.find((e) => e.eventType === eventType);
    const [example] = JSON.parse(
      readFileSync(`${root}/contracts/events/${entry?.examples ?? 'missing'}`, 'utf8'),
    ) as EventEnvelope[];
    if (example === undefined) throw new Error(eventType);
    const payload: Record<string, unknown> = { ...example.payload };
    for (const field of [
      'service_request_id',
      'technician_id',
      'notification_id',
      'diagnostic_case_id',
      // FIX-OPS-004 Part B (D-21)
      'payment_id',
      'payout_id',
      'claim_id',
      // FIX-GROW-006 (plan D-4)
      'campaign_run_id',
      // G-OPS-004-8 (plan D-1)
      'complaint_id',
      // G-OPS-004-9 (plan D-2)
      'incident_id',
    ]) {
      if (field in payload) payload[field] = subjectId;
    }
    // G-FUL-002-1 step 3: the case is about the work order, and the request is only named beside it
    if (/work_(stopped_unfinished|completed_in_ended_visit)$/.test(eventType)) {
      payload.work_order_id = subjectId;
    }
    if ('escalate' in payload) {
      Object.assign(payload, {
        final: true,
        escalate: true,
        outcome_code: null,
        final_reason: 'RETRY_BUDGET_EXHAUSTED',
      });
    }
    return {
      event_type: eventType,
      event_version: 1,
      producer: example.metadata.producer,
      aggregate_type: example.aggregate_type,
      aggregate_id: randomUUID(),
      occurred_at: new Date(),
      actor_type: 'user' as const,
      actor_id: randomUUID(),
      market_id: null,
      causation_id: null,
      payload,
    };
  }

  /** The real dispatcher, publisher, router and event worker over the test database and Redis. */
  function pipeline() {
    if (connection === undefined || harness === undefined) throw new Error('not initialised');
    const intake = createOperationsCaseIntake({ outbox, logger, telemetry: NOOP_TELEMETRY });
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: intake.consumers,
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
    return { harness, connection, publisher, dispatcher, worker };
  }

  const casesAbout = (subjectId: string) =>
    count('SELECT count(*) AS n FROM operations.ops_cases WHERE subject_id = $1', [subjectId]);

  test('each of the thirteen signals (Part A1, Part B, FIX-GROW-006, G-OPS-004-8, G-OPS-004-9 and G-FUL-002-1) received twice opens one case', async () => {
    const { harness, connection, publisher, dispatcher, worker } = pipeline();
    const signalsAbout = (subjectId: string) =>
      count(
        `SELECT count(*) AS n FROM operations.ops_case_signals s
         JOIN operations.ops_cases c ON c.id = s.ops_case_id WHERE c.subject_id = $1`,
        [subjectId],
      );
    const createdAbout = (subjectId: string) =>
      count(
        `SELECT count(*) AS n FROM platform.outbox_events
         WHERE event_type = 'fixora.operations.ops_case_created'
           AND payload_json->>'subject_id' = $1`,
        [subjectId],
      );

    const controller = new AbortController();
    const running = worker.run(controller.signal);
    try {
      for (const signal of CASE_SIGNALS) {
        const subjectId = randomUUID();
        const published = await runWithContext({ correlation_id: randomUUID() }, () =>
          db().transaction((tx) => outbox.append(tx, signalInput(signal.eventType, subjectId))),
        );
        expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
        await until(async () => (await casesAbout(subjectId)) === 1);
        // received again: the same event published once more (BullMQ keeps a finished job's id, so
        // the run's keys are cleared first, as a redelivery after its retention would find them)
        const keys = await harness.remainingKeys();
        if (keys.length > 0) await connection.client.del(...keys);
        await publisher.publish(published);
        await until(() =>
          Promise.resolve(
            sink.records.some(
              (r) =>
                r.message === 'event consumer' &&
                r.event_id === published.event_id &&
                r.consumer === signal.consumer &&
                r.outcome !== 'applied',
            ),
          ),
        );
        expect(await casesAbout(subjectId), signal.consumer).toBe(1);
        expect(await signalsAbout(subjectId), signal.consumer).toBe(1);
        expect(await createdAbout(subjectId), signal.consumer).toBe(1);
      }
    } finally {
      controller.abort();
      await running;
    }
  });

  test('G-OPS-004-9: an incident whose case the database keeps refusing ends in one open failure record for staff, with nothing written and no detail of it', async () => {
    const { dispatcher, worker } = pipeline();
    const incidentId = randomUUID();
    const input = signalInput('fixora.trust_risk.incident_opened', incidentId);
    const failuresOf = (eventId: string) =>
      ta().rows<{ job_type: string; status: string }>(
        'SELECT * FROM platform.job_failures WHERE job_id = $1',
        [eventId],
      );
    await ta().rows(`CREATE FUNCTION operations.test_refuse_incident() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
    await ta().rows(`CREATE TRIGGER test_refuse_incident BEFORE INSERT ON operations.ops_cases
      FOR EACH ROW WHEN (NEW.subject_type = 'INCIDENT')
      EXECUTE FUNCTION operations.test_refuse_incident()`);
    const controller = new AbortController();
    const running = worker.run(controller.signal);
    try {
      const published = await runWithContext({ correlation_id: randomUUID() }, () =>
        db().transaction((tx) => outbox.append(tx, input)),
      );
      await dispatcher.tick();
      await until(async () => (await failuresOf(published.event_id)).length > 0);
      const failures = await failuresOf(published.event_id);
      expect(failures.map((f) => [f.job_type, f.status])).toEqual([
        ['event-consumer:operations.incident-opened', 'open'],
      ]);
      expect(await casesAbout(incidentId)).toBe(0);
      const { work_order_id, service_request_id, reason_code, policy_version_id } = input.payload;
      for (const fact of [work_order_id, service_request_id, reason_code, policy_version_id]) {
        expect(typeof fact).toBe('string');
        expect(JSON.stringify([failures, sink.records])).not.toContain(fact);
      }
    } finally {
      controller.abort();
      await running;
      await ta().rows('DROP FUNCTION operations.test_refuse_incident() CASCADE');
    }
  });
});
