import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';

import {
  WORK_COMPLETED_CONSUMER,
  createServiceHistoryConsumers,
} from '@fixora/domain-home-intelligence/application';
import {
  type AssignmentContext,
  TECHNICIAN_ASSIGNED_CONSUMER,
  createServiceWorker,
} from '@fixora/domain-service-execution/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox, createOutboxDispatcher } from '@fixora/platform-outbox';
import {
  createBullmqEventPublisher,
  createEventJobWorker,
  createQueueConnection,
  type QueueConnection,
} from '@fixora/platform-queues';
import { type TestQueueHarness, createTestQueueHarness } from '@fixora/platform-queues/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';

/**
 * FIX-HOME-008 acceptance criterion 3 and plan D-8 over a REAL PostgreSQL and a REAL Redis: a work
 * order created by Service Execution's own consumer, then `SERVICE_REQUESTED` and `WORK_COMPLETED`
 * through the real outbox, dispatcher, BullMQ and consumer runner into the Home Intelligence
 * consumers. With the work-completed consumer forced to fail AFTER its write, every attempt rolls
 * back: no `home` row is left, the work order row and every `service` table are unchanged, the
 * outbox row is untouched, and once the attempts are spent the delivery is recorded in
 * `platform.job_failures` for a person (FIX-EVT-004; the OD-W7-19 audited path re-drives it). The
 * same event through the real consumer then projects once. Everything Redis-side lives under a run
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

const SERVICE_TABLES = [
  'work_orders',
  'technician_findings',
  'installed_parts',
  'service_outcomes',
  'technician_completions',
  'customer_signoffs',
  'aggregate_operations',
] as const;

describe('FIX-HOME-008: a forced projection failure leaves the work order untouched and reaches a person', () => {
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
      run: `home008-${randomUUID().slice(0, 8)}`,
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
  const serviceCounts = async () =>
    Promise.all(SERVICE_TABLES.map((table) => count(`SELECT count(*) AS n FROM service.${table}`)));
  const homeRows = (workOrderId: string) =>
    count('SELECT count(*) AS n FROM home.service_history_entries WHERE work_order_id = $1', [
      workOrderId,
    ]);

  test('the work-completed consumer failing after its write: retried, nothing left in home, the work order unchanged, recorded for a person; the real consumer then projects once', async () => {
    if (connection === undefined || harness === undefined) throw new Error('not initialised');
    const propertyId = randomUUID();
    await ta().rows(
      "INSERT INTO home.properties (id, household_id, status, version) VALUES ($1, $2, 'DRAFT', 1)",
      [propertyId, randomUUID()],
    );
    const request = { assignment: randomUUID(), request: randomUUID(), technician: randomUUID() };
    const assignment: AssignmentContext = {
      assignmentId: request.assignment,
      serviceRequestId: request.request,
      technicianId: request.technician,
      assignedAt: new Date(),
      endedAt: null,
      endReason: null,
      serviceRequestState: 'ASSIGNED',
      liveAppointment: { appointmentId: randomUUID(), state: 'SCHEDULED' },
    };
    const service = createServiceWorker({
      logger,
      outbox,
      fulfillment: {
        assignment: (id) => Promise.resolve(id === request.assignment ? assignment : null),
        request: () => Promise.resolve(null),
      },
    });
    const home = createServiceHistoryConsumers();
    const real = home.find((c) => c.name === WORK_COMPLETED_CONSUMER);
    if (real === undefined) throw new Error('no consumer');
    let forced = true;
    const failing: EventConsumer = Object.freeze({
      name: real.name,
      eventType: real.eventType,
      versions: real.versions,
      handle: async (tx: Parameters<EventConsumer['handle']>[0], event: EventEnvelope) => {
        const done = await real.handle(tx, event); // the write happens, then the failure
        if (forced) throw new Error('forced projection failure');
        return done;
      },
    });
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: [
        ...service.consumers.filter((c) => c.name === TECHNICIAN_ASSIGNED_CONSUMER),
        ...home.filter((c) => c.name !== WORK_COMPLETED_CONSUMER),
        failing,
      ],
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
    const append = (input: Parameters<typeof outbox.append>[1]) =>
      runWithContext({ correlation_id: randomUUID() }, () =>
        db().transaction((tx) => outbox.append(tx, input)),
      );

    const controller = new AbortController();
    const running = worker.run(controller.signal);
    try {
      // a real work order, created by Service Execution's own consumer
      await append({
        event_type: 'fixora.marketplace_fulfillment.technician_assigned',
        event_version: 1,
        producer: 'marketplace-fulfillment',
        aggregate_type: 'Assignment',
        aggregate_id: request.assignment,
        occurred_at: new Date(),
        actor_type: 'user',
        actor_id: randomUUID(),
        market_id: null,
        causation_id: null,
        payload: {
          assignment_id: request.assignment,
          service_request_id: request.request,
          technician_id: request.technician,
          job_offer_id: null,
          assignment_source: 'MANUAL_DISPATCH',
          assigned_at: new Date().toISOString(),
        },
      });
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
      const workOrder = () =>
        ta().rows<Record<string, unknown>>(
          'SELECT * FROM service.work_orders WHERE service_request_id = $1',
          [request.request],
        );
      await until(async () => (await workOrder()).length === 1);
      const [before] = await workOrder();
      const workOrderId = String(before?.id);

      // the request link, then the completion (a fabricated completion fact for that work order:
      // this suite proves the projection, not CompleteWork)
      const technicianUser = randomUUID();
      await append({
        event_type: 'fixora.marketplace_fulfillment.service_requested',
        event_version: 1,
        producer: 'marketplace-fulfillment',
        aggregate_type: 'ServiceRequest',
        aggregate_id: request.request,
        occurred_at: new Date(),
        actor_type: 'user',
        actor_id: randomUUID(),
        market_id: null,
        causation_id: null,
        payload: {
          service_request_id: request.request,
          requester_user_id: randomUUID(),
          property_id: propertyId,
          diagnostic_case_id: randomUUID(),
          trade_code: 'HVAC',
          service_region_id: null,
          state: 'CREATED',
          requested_at: new Date().toISOString(),
        },
      });
      const completed = await append({
        event_type: 'fixora.service_execution.work_completed',
        event_version: 1,
        producer: 'service-execution',
        aggregate_type: 'WorkOrder',
        aggregate_id: workOrderId,
        occurred_at: new Date(),
        actor_type: 'user',
        actor_id: technicianUser,
        market_id: null,
        causation_id: null,
        payload: {
          work_order_id: workOrderId,
          service_request_id: request.request,
          assignment_id: request.assignment,
          technician_id: request.technician,
          technician_completion_id: randomUUID(),
          policy_decision_id: null,
          evidence_ids: [],
          completed_at: new Date().toISOString(),
        },
      });
      const outboxRow = () =>
        ta().rows<Record<string, unknown>>(
          'SELECT id, event_type, payload_json FROM platform.outbox_events WHERE id = $1',
          [completed.event_id],
        );
      const outboxBefore = await outboxRow();
      const servicesBefore = await serviceCounts();
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(2);

      const failures = () =>
        ta().rows<{ job_type: string; status: string; attempt_count: number }>(
          'SELECT job_type, status, attempt_count FROM platform.job_failures WHERE job_id = $1',
          [completed.event_id],
        );
      await until(async () => (await failures()).length === 1);
      expect(await failures()).toEqual([
        {
          job_type: `event-consumer:${WORK_COMPLETED_CONSUMER}`,
          status: 'open',
          attempt_count: SETTINGS.maxAttempts,
        },
      ]);
      // every attempt rolled back: nothing in home, the work order and Service Execution unchanged
      expect(await homeRows(workOrderId)).toBe(0);
      expect(await workOrder()).toEqual([before]);
      expect(await serviceCounts()).toEqual(servicesBefore);
      expect(await outboxRow()).toEqual(outboxBefore);
      // the request link (another consumer) was projected on its own
      expect(
        await count(
          'SELECT count(*) AS n FROM home.service_request_links WHERE service_request_id = $1',
          [request.request],
        ),
      ).toBe(1);
      expect(
        sink.records.some(
          (r) =>
            r.message === 'event consumer' &&
            r.event_id === completed.event_id &&
            r.consumer === WORK_COMPLETED_CONSUMER &&
            r.outcome === 'applied',
        ),
      ).toBe(false);

      // the person re-drives it (the redispatch path re-enqueues the same event): projected once
      // (the failed job keeps its id in the queue, so the queue's keys go first, as a re-drive of a
      // job BullMQ has forgotten; the FIX-SVC-005 suite does the same)
      forced = false;
      const keys = await harness.remainingKeys();
      if (keys.length > 0) await connection.client.del(...keys);
      await publisher.publish(completed);
      await until(async () => (await homeRows(workOrderId)) === 1);
      expect(await workOrder()).toEqual([before]);
    } finally {
      controller.abort();
      await running;
    }
  });
});
