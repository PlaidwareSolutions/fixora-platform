import { randomUUID } from 'node:crypto';

import {
  type AssignmentContext,
  TECHNICIAN_ASSIGNED_CONSUMER,
  composeServiceApplication,
  createServiceWorker,
} from '@fixora/domain-service-execution/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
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
 * FIX-SVC-005 plan D-9 and the acceptance note of 2026-11-25 (the runtime contract of the two
 * consumers instead of the section 16 jobs, FIX-SVC-004 section 5): the `TECHNICIAN_ASSIGNED`
 * consumer of Service Execution over a REAL PostgreSQL and a REAL Redis. The event goes through the
 * real outbox, the dispatcher, BullMQ and the consumer runner; it is then delivered again as a NEW
 * job (the queue forgot it) and a third time with its processed marker gone: one work order, one
 * `WORK_ORDER_CREATED`. A second assignment whose Fulfillment read keeps failing is retried, never
 * acknowledged, creates nothing, and once the attempts are spent is recorded for an operator in
 * `platform.job_failures` (FIX-EVT-004). The third, marker-less delivery calls the handler directly,
 * not through the queue. Review m2: `TECHNICIAN_ARRIVED` through the same queue applies the visit
 * moves still due once, and its re-enqueued copy is a duplicate. The Fulfillment port is a stand-in;
 * everything Redis-side lives under a run prefix and is removed afterwards.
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

describe('FIX-SVC-005: the Service Execution consumers, duplicate delivery and exhaustion over real PostgreSQL and Redis', () => {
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
      run: `svc005-${randomUUID().slice(0, 8)}`,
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

  const count = async (text: string, params: readonly string[]) =>
    Number((await ta().rows<{ n: string }>(text, params))[0]?.n);

  test('a duplicate, a re-enqueued and a marker-less delivery create one work order and one event; a delivery whose Fulfillment read keeps failing is exhausted and recorded, never acknowledged', async () => {
    if (connection === undefined || harness === undefined) throw new Error('not initialised');
    const assignments = new Map<string, AssignmentContext>();
    const failing = new Set<string>();
    const service = createServiceWorker({
      logger,
      outbox,
      fulfillment: {
        assignment: (id) =>
          failing.has(id)
            ? Promise.reject(new Error('fulfillment down'))
            : Promise.resolve(assignments.get(id) ?? null),
        request: () => Promise.resolve(null),
      },
    });
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: service.consumers,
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
    const assign = (assignmentId: string, requestId: string, technicianId: string) =>
      runWithContext({ correlation_id: randomUUID() }, () =>
        db().transaction((tx) =>
          outbox.append(tx, {
            event_type: 'fixora.marketplace_fulfillment.technician_assigned',
            event_version: 1,
            producer: 'marketplace-fulfillment',
            aggregate_type: 'Assignment',
            aggregate_id: assignmentId,
            occurred_at: new Date(),
            actor_type: 'user',
            actor_id: randomUUID(),
            market_id: null,
            causation_id: null,
            payload: {
              assignment_id: assignmentId,
              service_request_id: requestId,
              technician_id: technicianId,
              job_offer_id: null,
              assignment_source: 'MANUAL_DISPATCH',
              assigned_at: new Date().toISOString(),
            },
          }),
        ),
      );
    const fact = (
      assignmentId: string,
      requestId: string,
      technicianId: string,
    ): AssignmentContext => ({
      assignmentId,
      serviceRequestId: requestId,
      technicianId,
      assignedAt: new Date(),
      endedAt: null,
      endReason: null,
      serviceRequestState: 'ASSIGNED',
      liveAppointment: { appointmentId: randomUUID(), state: 'SCHEDULED' },
    });
    const workOrders = (requestId: string) =>
      count('SELECT count(*) AS n FROM service.work_orders WHERE service_request_id = $1', [
        requestId,
      ]);
    const createdEvents = (requestId: string) =>
      count(
        `SELECT count(*) AS n FROM platform.outbox_events
          WHERE event_type = 'fixora.service_execution.work_order_created'
            AND aggregate_id IN (SELECT id FROM service.work_orders WHERE service_request_id = $1)`,
        [requestId],
      );

    const controller = new AbortController();
    const running = worker.run(controller.signal);
    try {
      const mine = { assignment: randomUUID(), request: randomUUID(), technician: randomUUID() };
      assignments.set(mine.assignment, fact(mine.assignment, mine.request, mine.technician));
      const envelope = await assign(mine.assignment, mine.request, mine.technician);

      // delivery 1: the real dispatcher, BullMQ and the consumer runner
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
      await until(async () => (await workOrders(mine.request)) === 1);
      await until(async () => (await createdEvents(mine.request)) === 1);

      // delivery 2: the queue lost its jobs and the same event is enqueued again as a new job
      const keys = await harness.remainingKeys();
      if (keys.length > 0) await connection.client.del(...keys);
      await publisher.publish(envelope);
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

      // delivery 3: the processed marker is gone (retention); the assignment's unique work order absorbs it
      const consumer = service.consumers.find((c) => c.name === TECHNICIAN_ASSIGNED_CONSUMER);
      if (consumer === undefined) throw new Error('no consumer');
      await runWithContext({ correlation_id: envelope.correlation_id }, () =>
        db().transaction((tx) => consumer.handle(tx, envelope)),
      );
      expect(await workOrders(mine.request)).toBe(1);
      expect(await createdEvents(mine.request)).toBe(1);

      // a second assignment whose Fulfillment read fails on every attempt: retried, then exhausted
      const down = { assignment: randomUUID(), request: randomUUID(), technician: randomUUID() };
      assignments.set(down.assignment, fact(down.assignment, down.request, down.technician));
      failing.add(down.assignment);
      const failed = await assign(down.assignment, down.request, down.technician);
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
      const failures = () =>
        ta().rows<{
          job_type: string;
          last_error_code: string;
          status: string;
          attempt_count: number;
        }>(
          'SELECT job_type, last_error_code, status, attempt_count FROM platform.job_failures WHERE job_id = $1',
          [failed.event_id],
        );
      await until(async () => (await failures()).length === 1);
      expect(await failures()).toEqual([
        {
          job_type: `event-consumer:${TECHNICIAN_ASSIGNED_CONSUMER}`,
          last_error_code: 'SERVICE_PORT_UNAVAILABLE',
          status: 'open',
          attempt_count: SETTINGS.maxAttempts,
        },
      ]);
      expect(await workOrders(down.request)).toBe(0);
      expect(
        sink.records.some(
          (r) =>
            r.message === 'event consumer' &&
            r.event_id === failed.event_id &&
            (r.outcome === 'applied' || r.outcome === 'duplicate'),
        ),
      ).toBe(false);

      // review m2: TECHNICIAN_ARRIVED through the same queue. A work order confirmed while the visit
      // was SCHEDULED; the visit then reaches ARRIVED and the arrival event applies the moves still
      // due (EN_ROUTE, ARRIVED), once; a re-enqueued copy is a duplicate and moves nothing
      const visit = { assignment: randomUUID(), request: randomUUID(), technician: randomUUID() };
      const technicianUser = randomUUID();
      assignments.set(visit.assignment, fact(visit.assignment, visit.request, visit.technician));
      const app = composeServiceApplication({
        database: db(),
        logger,
        outbox,
        fulfillment: {
          assignment: (id) => Promise.resolve(assignments.get(id) ?? null),
          request: (id) =>
            Promise.resolve({
              serviceRequestId: id,
              propertyId: randomUUID(),
              requesterUserId: randomUUID(),
              geography: { country: 'US' },
              tradeCode: 'PLUMBING',
            }),
        },
        technicians: {
          techniciansOfUser: (userId) =>
            Promise.resolve(
              userId === technicianUser
                ? [{ technicianId: visit.technician, contractorId: randomUUID(), status: 'ACTIVE' }]
                : [],
            ),
          ownerOfTechnician: () => Promise.resolve(null),
          isTechnicianOfContractor: () => Promise.resolve(false),
        },
        // C-10: a job whose trade nobody can name asks for every minimum in force
        trades: { tradeId: () => Promise.resolve(randomUUID()) },
        // G-SVC-006-1: the sample minimum is in force here
        policy: {
          evaluate: ({ policyName }) =>
            Promise.resolve({
              decisionId: randomUUID(),
              policyName,
              policyVersion: 'v1',
              outcome: 'allow',
              reasonCodes: ['PLACEHOLDER_MINIMUM_SET'],
            }),
          preview: () => Promise.reject(new Error('not used here')),
          valuesOf: () =>
            Promise.resolve({ minimumAmountMinor: 1, currency: 'USD', placeholder: true }),
        },
        acceptPlaceholderValues: true,
      });
      const inTx = <T>(work: (tx: Transaction) => Promise<T>) =>
        runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
          db().transaction(work),
        );
      const made = await inTx((tx) =>
        app.commands.createWorkOrder(tx, {
          actor: { type: 'user', userId: randomUUID() },
          operationId: randomUUID(),
          assignmentId: visit.assignment,
        }),
      );
      const asTech = () => ({
        actor: { type: 'user' as const, userId: technicianUser },
        operationId: randomUUID(),
        workOrderId: made.aggregateId,
      });
      await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech()));
      await inTx((tx) =>
        // FIX-TECH-021 D-1: every scope carries a price (TEST DATA)
        app.commands.confirmScope(tx, {
          ...asTech(),
          workDescription: 'Clear the line.',
          price: {
            lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
            total: { amount_minor: 12550, currency: 'USD' },
          },
        }),
      );
      const stateOf = async () =>
        (
          await ta().rows<{ state: string }>(
            'SELECT state FROM service.work_orders WHERE id = $1',
            [made.aggregateId],
          )
        )[0]?.state;
      expect(await stateOf()).toBe('SCHEDULED');
      const appointmentId = randomUUID();
      assignments.set(visit.assignment, {
        ...fact(visit.assignment, visit.request, visit.technician),
        liveAppointment: { appointmentId, state: 'ARRIVED' },
      });
      const arrival = await runWithContext({ correlation_id: randomUUID() }, () =>
        db().transaction((tx) =>
          outbox.append(tx, {
            event_type: 'fixora.marketplace_fulfillment.technician_arrived',
            event_version: 1,
            producer: 'marketplace-fulfillment',
            aggregate_type: 'Appointment',
            aggregate_id: appointmentId,
            occurred_at: new Date(),
            actor_type: 'user',
            actor_id: technicianUser,
            market_id: null,
            causation_id: null,
            payload: {
              appointment_id: appointmentId,
              service_request_id: visit.request,
              technician_id: visit.technician,
              arrived_at: new Date().toISOString(),
            },
          }),
        ),
      );
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
      await until(async () => (await stateOf()) === 'ARRIVED');
      const versionAfter = await ta().rows<{ version: number }>(
        'SELECT version FROM service.work_orders WHERE id = $1',
        [made.aggregateId],
      );
      const leftover = await harness.remainingKeys();
      if (leftover.length > 0) await connection.client.del(...leftover);
      await publisher.publish(arrival);
      await until(() =>
        Promise.resolve(
          sink.records.some(
            (r) =>
              r.message === 'event consumer' &&
              r.event_id === arrival.event_id &&
              r.outcome === 'duplicate',
          ),
        ),
      );
      expect(
        await ta().rows<{ version: number }>(
          'SELECT version FROM service.work_orders WHERE id = $1',
          [made.aggregateId],
        ),
      ).toEqual(versionAfter);
    } finally {
      controller.abort();
      await running;
      await publisher.close();
    }
  }, 90_000);
});
