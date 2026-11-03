import { randomUUID } from 'node:crypto';

import {
  type CustomerIdentityApplication,
  createCustomerIdentityApplication,
  createCustomerIdentityWorker,
  UNRESOLVED_RETENTION_HOLDS,
} from '@fixora/domain-customer-identity/application';
import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import { createDeclaredPolicies, createTrustRiskFacade } from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import { DECISION_POOL_SETTINGS, type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  assertSingleDomainWrites,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createOutbox, createOutboxDispatcher } from '@fixora/platform-outbox';
import {
  type EventJob,
  type QueueConnection,
  createBullmqEventPublisher,
  createEventJobWorker,
  createQueueConnection,
} from '@fixora/platform-queues';
import { type TestQueueHarness, createTestQueueHarness } from '@fixora/platform-queues/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';
import { createRetentionHoldAdapter } from './retention-holds.js';

/**
 * FIX-ID-004 AC-05 to AC-13 against a real PostgreSQL and Redis: `PROPERTY_CREATED` through the real
 * outbox, the dispatcher, BullMQ and the consumer runner grants the household access once, in one
 * Customer & Identity transaction, with the originating correlation and the event as causation;
 * duplicates apply once; failures retry and are recorded; the four consumer metrics and the log line
 * are written; a household with no member left still gets an inert grant; and the account-deletion
 * path publishes nothing while OD-0011-2 is open, erases with a fixture rule, and erases nothing
 * while a hold is active or the hold query fails. Everything Redis-side lives under a run prefix.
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
const FIXTURE_ACTOR_ID = '0c7a8e44-5d1b-4f3a-9e26-7b1d8c4f2a90';
/** The production registry plus a fixture actor that may verify users in the setup application. */
const SETUP_REGISTRY: SystemActorRegistry = Object.freeze({
  version: SYSTEM_ACTORS.version,
  entries: Object.freeze([
    ...SYSTEM_ACTORS.entries,
    Object.freeze({
      key: 'fixture-worker-verify',
      actor_id: FIXTURE_ACTOR_ID,
      kind: 'job' as const,
      owner: 'FIX-ID-004',
      since: SYSTEM_ACTORS.version,
      description: 'A test-only actor that verifies the suite users.',
    }),
  ]),
});
const PROPERTY_CONSUMER_ID = systemActorId('customer-identity.property-created');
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

describe('FIX-ID-004 consumer runner against real PostgreSQL and Redis', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const exporter = createMemoryExporter();
  const root = findRepositoryRoot(process.cwd()) ?? '';
  const contracts = loadEventContracts({ repositoryRoot: root });
  const outbox = createOutbox({ contracts });
  let database: Database | undefined;
  let decision: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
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
  const app = (): CustomerIdentityApplication => {
    if (setup === undefined) throw new Error('not initialised');
    return setup;
  };
  const inContext = <T>(fn: () => Promise<T>, correlation = randomUUID()): Promise<T> =>
    runWithContext({ correlation_id: correlation }, fn);
  const as = (userId: string) => ({ type: 'user' as const, userId });

  /** An ACTIVE user with a household it owns, through the commands. */
  async function householdOwner(): Promise<{
    userId: string;
    householdId: string;
    version: number;
  }> {
    const registered = await inContext(() =>
      db().transaction((tx) =>
        app().commands.registerUser(tx, {
          identity: { provider: 'test-provider', subject: `subject-${randomUUID()}` },
        }),
      ),
    );
    const userId = registered.data.user_id;
    const verified = await inContext(() =>
      db().transaction((tx) =>
        app().commands.verifyUser(tx, {
          actor: { type: 'system', id: FIXTURE_ACTOR_ID },
          userId,
          expectedVersion: registered.data.version,
        }),
      ),
    );
    const household = await inContext(() =>
      db().transaction((tx) => app().commands.createHousehold(tx, { actor: as(userId) })),
    );
    return { userId, householdId: household.data.household_id, version: verified.data.version };
  }

  /** `PROPERTY_CREATED` as Home Intelligence appends it, under a known request correlation. */
  async function appendPropertyCreated(
    householdId: string,
    userId: string,
    correlation = randomUUID(),
  ): Promise<{ propertyId: string; eventId: string; correlation: string }> {
    const propertyId = randomUUID();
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
    ta().rows<{ id: string; household_id: string; revoked_at: Date | null }>(
      'SELECT id, household_id, revoked_at FROM identity.property_access_grants WHERE property_id = $1',
      [propertyId],
    );
  const outboxRows = (aggregateId: string) =>
    ta().rows<{
      event_type: string;
      correlation_id: string;
      causation_id: string | null;
      actor_type: string;
      actor_id: string;
    }>(
      'SELECT event_type, correlation_id, causation_id, actor_type, actor_id FROM platform.outbox_events WHERE aggregate_id = $1 ORDER BY recorded_at',
      [aggregateId],
    );
  const failures = (jobType: string, jobId: string) =>
    ta().rows<{ last_error_code: string; status: string; attempt_count: number }>(
      'SELECT last_error_code, status, attempt_count FROM platform.job_failures WHERE job_type = $1 AND job_id = $2',
      [jobType, jobId],
    );

  /** A runner over the given consumers: dispatcher, BullMQ and router, under the run prefix. */
  function runner(consumers: readonly EventConsumer[]) {
    if (connection === undefined || harness === undefined || recording === undefined) {
      throw new Error('not initialised');
    }
    const router = createConsumerRouter({
      database: recording,
      contracts,
      consumers,
      logger,
      // a real telemetry over the memory exporter: the four reserved metrics are asserted
      telemetry: createTelemetry({ identity: IDENTITY, exporter }),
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
      process: (job) => router.process(job),
      onExhausted: (job, error) => router.onExhausted(job, error),
    });
    const controller = new AbortController();
    const running = worker.run(controller.signal);
    return {
      router,
      dispatch: () => dispatcher.tick(),
      async stop() {
        controller.abort();
        await running;
        await publisher.close();
      },
    };
  }

  beforeAll(async () => {
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
      logger,
    });
    decision = createDatabase({
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
      logger,
      pool: DECISION_POOL_SETTINGS,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    recording = recordTransactionWrites(database);
    connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(required('REDIS_URL')) },
      logger,
    });
    harness = createTestQueueHarness({
      connection,
      environment: 'development',
      logger,
      run: `id004-${randomUUID().slice(0, 8)}`,
    });
    setup = createCustomerIdentityApplication({
      database,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts, registry: SETUP_REGISTRY }),
      systemActors: {
        registry: SETUP_REGISTRY,
        keys: { VerifyUser: ['fixture-worker-verify'] },
      },
    });
  });

  afterAll(async () => {
    try {
      await harness?.close();
      await connection?.close();
      await admin?.tearDown();
    } finally {
      await decision?.close();
      await database?.close();
    }
  });

  test('AC-05, AC-08, AC-11: PROPERTY_CREATED through the outbox, dispatcher, BullMQ and runner grants the household once, in one identity transaction, on the originating correlation', async () => {
    const identity = createCustomerIdentityWorker({
      database: recording as Database,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      retentionHolds: UNRESOLVED_RETENTION_HOLDS,
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
    });
    const run = runner(identity.consumers);
    try {
      const owner = await householdOwner();
      const created = await appendPropertyCreated(owner.householdId, owner.userId);
      recording?.clearWrites();
      await run.dispatch();
      await until(async () => (await grants(created.propertyId)).length === 1);
      const [grant] = await grants(created.propertyId);
      expect(grant).toMatchObject({ household_id: owner.householdId, revoked_at: null });
      // T1: the consumer transaction wrote identity plus platform outbox, audit and marker rows only
      const consumerWrites = (recording?.writes ?? []).filter((write) =>
        write.tables.includes('identity.property_access_grants'),
      );
      expect(consumerWrites).toHaveLength(1);
      expect(consumerWrites[0]?.tables).toEqual([
        'identity.property_access_grants',
        'platform.audit_events',
        'platform.idempotency_records',
        'platform.outbox_events',
      ]);
      assertSingleDomainWrites(consumerWrites, { domain: 'identity' });
      // the grant's event: the request's correlation, the consumed event as causation, the system actor
      await until(async () => (await outboxRows(grant?.id ?? '')).length === 1);
      expect(await outboxRows(grant?.id ?? '')).toEqual([
        {
          event_type: 'fixora.customer_identity.property_access_granted',
          correlation_id: created.correlation,
          causation_id: created.eventId,
          actor_type: 'system',
          actor_id: PROPERTY_CONSUMER_ID,
        },
      ]);
      const audits = await ta().rows<{
        actor_type: string;
        actor_id: string;
        correlation_id: string;
      }>(
        "SELECT actor_type, actor_id, correlation_id FROM platform.audit_events WHERE action = 'identity.property_access_grant.grant' AND resource_id = $1",
        [grant?.id ?? ''],
      );
      expect(audits).toEqual([
        {
          actor_type: 'system',
          actor_id: PROPERTY_CONSUMER_ID,
          correlation_id: created.correlation,
        },
      ]);
      // the members see it at once through the facade
      const facade = createCustomerIdentityFacade({ database: db() });
      expect((await facade.getPropertyAccess(owner.userId)).propertyIds).toContain(
        created.propertyId,
      );
      // the consumer line: applied, the ids, never the payload
      const line = sink.records.find(
        (r) => r.message === 'event consumer' && r.event_id === created.eventId,
      );
      expect(line).toMatchObject({
        consumer: 'customer-identity.property-created',
        event_type: 'fixora.home_intelligence.property_created',
        correlation_id: created.correlation,
        causation_id: created.eventId,
        outcome: 'applied',
      });
      expect(JSON.stringify(line)).not.toContain(owner.householdId);
      const lag = exporter.records.filter(
        (r) => r.kind === 'metric' && r.name === 'events.consumer.lag',
      );
      expect(lag.length).toBeGreaterThan(0);
    } finally {
      await run.stop();
    }
  });

  test('AC-06, AC-11: the same PROPERTY_CREATED delivered again and concurrently grants once; the repeats are duplicates', async () => {
    const identity = createCustomerIdentityWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      retentionHolds: UNRESOLVED_RETENTION_HOLDS,
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
    });
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: identity.consumers,
      logger,
      telemetry: createTelemetry({ identity: IDENTITY, exporter }),
      statementTimeoutMs: SETTINGS.jobTimeoutMs,
    });
    const owner = await householdOwner();
    const created = await appendPropertyCreated(owner.householdId, owner.userId);
    const [row] = await ta().rows<{ envelope: unknown }>(ENVELOPE_SQL, [created.eventId]);
    const job = (attempt: number): EventJob => ({
      id: created.eventId,
      name: 'event.dispatch',
      data: row?.envelope,
      attempt,
      final: false,
    });
    const duplicatesBefore = exporter.records.filter(
      (r) => r.kind === 'metric' && r.name === 'events.consumer.duplicates',
    ).length;
    await Promise.all([router.process(job(1)), router.process(job(1))]);
    await router.process(job(2));
    expect(await grants(created.propertyId)).toHaveLength(1);
    const duplicates = exporter.records.filter(
      (r) => r.kind === 'metric' && r.name === 'events.consumer.duplicates',
    );
    expect(duplicates.length - duplicatesBefore).toBe(2);
  });

  test('AC-07, AC-11: a failing consumer rolls back its effect and marker, retries, and after the last attempt leaves one failure record; an unknown version is counted', async () => {
    const effects: string[] = [];
    const failing = defineEventConsumer({
      name: 'customer-identity.fixture-failing',
      eventType: 'fixora.home_intelligence.property_created',
      versions: [1],
      async handle(tx, event) {
        await tx.query(
          "INSERT INTO platform.idempotency_records (operation, idempotency_key, status) VALUES ('event-consumer:fixture.effect', $1, 'completed')",
          [event.event_id],
        );
        effects.push(event.event_id);
        throw new Error('fixture handler failure');
      },
    });
    const futureVersion = defineEventConsumer({
      name: 'customer-identity.fixture-v2',
      eventType: 'fixora.home_intelligence.property_created',
      versions: [2],
      handle: () => Promise.resolve('applied' as const),
    });
    const run = runner([failing, futureVersion]);
    try {
      const owner = await householdOwner();
      const created = await appendPropertyCreated(owner.householdId, owner.userId);
      await run.dispatch();
      await until(
        async () =>
          (await failures('event-consumer:customer-identity.fixture-failing', created.eventId))
            .length === 1,
      );
      expect(effects.filter((id) => id === created.eventId)).toHaveLength(2);
      expect(
        await failures('event-consumer:customer-identity.fixture-failing', created.eventId),
      ).toEqual([{ last_error_code: 'UNKNOWN', status: 'open', attempt_count: 2 }]);
      // the effect and the marker rolled back with each attempt
      expect(
        await ta().rows(
          "SELECT 1 FROM platform.idempotency_records WHERE idempotency_key = $1 AND operation IN ('event-consumer:fixture.effect', 'event-consumer:customer-identity.fixture-failing')",
          [created.eventId],
        ),
      ).toEqual([]);
      expect(
        (await failures('event-consumer:customer-identity.fixture-v2', created.eventId))[0]
          ?.last_error_code,
      ).toBe('EVENT_CONTRACT_VIOLATION');
      expect(
        exporter.records.some(
          (r) => r.kind === 'metric' && r.name === 'events.consumer.unknown_versions',
        ),
      ).toBe(true);
      expect(
        exporter.records.some((r) => r.kind === 'metric' && r.name === 'events.consumer.failures'),
      ).toBe(true);
      expect(
        sink.records.some(
          (r) =>
            r.message === 'event consumer' &&
            r.event_id === created.eventId &&
            r.outcome === 'failed',
        ),
      ).toBe(true);
    } finally {
      await run.stop();
    }
  });

  test('a job that is not a dispatched envelope is recorded and never applied', async () => {
    const identity = createCustomerIdentityWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      retentionHolds: UNRESOLVED_RETENTION_HOLDS,
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
    });
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: identity.consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: SETTINGS.jobTimeoutMs,
    });
    const forgedId = randomUUID();
    await router.process({
      id: forgedId,
      name: 'event.dispatch',
      data: { event_id: forgedId, event_type: 'fixora.home_intelligence.property_created' },
      attempt: 1,
      final: false,
    });
    expect(await failures('event-router', forgedId)).toEqual([
      { last_error_code: 'EVENT_CONTRACT_VIOLATION', status: 'open', attempt_count: 1 },
    ]);
  });

  test('AC-12: a household whose last member closed still gets the grant, and the grant gives nobody access', async () => {
    const identity = createCustomerIdentityWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      retentionHolds: UNRESOLVED_RETENTION_HOLDS,
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
    });
    const run = runner(identity.consumers);
    try {
      const owner = await householdOwner();
      await inContext(() =>
        db().transaction((tx) =>
          app().commands.closeOwnAccount(tx, {
            actor: as(owner.userId),
            body: { expected_version: owner.version },
          }),
        ),
      );
      const created = await appendPropertyCreated(owner.householdId, owner.userId);
      await run.dispatch();
      await until(async () => (await grants(created.propertyId)).length === 1);
      const facade = createCustomerIdentityFacade({ database: db() });
      expect((await facade.getPropertyAccess(owner.userId)).propertyIds).not.toContain(
        created.propertyId,
      );
      const members = await ta().rows(
        'SELECT 1 FROM identity.household_members WHERE household_id = $1 AND ended_at IS NULL',
        [owner.householdId],
      );
      expect(members).toEqual([]);
    } finally {
      await run.stop();
    }
  });

  test('AC-13: the workflow publishes nothing while OD-0011-2 is open; with a fixture rule the consumer erases, except while a hold is active or the hold query fails', async () => {
    if (decision === undefined) throw new Error('not initialised');
    const deletion = { intervalMs: 3_600_000, runBoundMs: 60_000 };
    const job = (rule?: { delayMs: number }, holds = UNRESOLVED_RETENTION_HOLDS) =>
      createCustomerIdentityWorker({
        database: db(),
        logger,
        telemetry: NOOP_TELEMETRY,
        outbox,
        retentionHolds: holds,
        accountDeletion: deletion,
        ...(rule === undefined ? {} : { fixtureDeletionRule: rule }),
      });
    const runContext = {
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: 60_000,
      boundReached: () => false,
    };
    const closedUser = async (): Promise<string> => {
      const owner = await householdOwner();
      await inContext(() =>
        db().transaction((tx) =>
          app().commands.closeOwnAccount(tx, {
            actor: as(owner.userId),
            body: { expected_version: owner.version },
          }),
        ),
      );
      return owner.userId;
    };
    const dueEvents = (userId: string) =>
      ta().rows<{ id: string }>(
        "SELECT id FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.customer_identity.user_deletion_due'",
        [userId],
      );
    const erased = async (userId: string) =>
      (
        await ta().rows<{ erased: boolean }>(
          'SELECT erased_at IS NOT NULL AS erased FROM identity.users WHERE id = $1',
          [userId],
        )
      )[0]?.erased;

    // the governed placeholder: nothing published, nothing erased
    const held = await closedUser();
    const free = await closedUser();
    const failing = await closedUser();
    const deferred = await inContext(
      () => job().accountDeletionJob.run(runContext),
      runContext.correlationId,
    );
    expect(deferred.summary).toEqual({ deferred: 'OD-0011-2' });
    expect(await dueEvents(free)).toEqual([]);

    // a fixture rule: every closed user is due at once
    const published = await inContext(
      () => job({ delayMs: 0 }).accountDeletionJob.run(runContext),
      runContext.correlationId,
    );
    expect(published.outcome).toBe('succeeded');
    for (const userId of [held, free, failing]) expect(await dueEvents(userId)).toHaveLength(1);

    // a real hold on one user, through the real Trust & Risk facade on the decision pool
    await ta().rows(
      "INSERT INTO risk.retention_holds (subject_type, subject_id, kind, reason, placed_by_actor_type, placed_by_actor_id) VALUES ('user', $1, 'legal', 'Fixture legal hold', 'user', $2)",
      [held, randomUUID()],
    );
    const facade = createTrustRiskFacade({
      database: decision,
      declared: createDeclaredPolicies([]),
      logger,
      telemetry: NOOP_TELEMETRY,
      serviceVersion: 'test',
    });
    const realHolds = createRetentionHoldAdapter(facade);
    const throwingHolds = { isHeld: () => Promise.reject(new Error('hold query unavailable')) };
    const consumerOf = (holds: typeof realHolds) =>
      (job(undefined, holds).consumers.find(
        (consumer) => consumer.name === 'customer-identity.account-deleted',
      ) ?? defineEventConsumerNever()) as EventConsumer;
    const routerOf = (holds: typeof realHolds) =>
      createConsumerRouter({
        database: db(),
        contracts,
        consumers: [consumerOf(holds)],
        logger,
        telemetry: NOOP_TELEMETRY,
        statementTimeoutMs: SETTINGS.jobTimeoutMs,
      });
    const deliver = async (userId: string, holds: typeof realHolds) => {
      const [event] = await dueEvents(userId);
      const [row] = await ta().rows<{ envelope: unknown }>(ENVELOPE_SQL, [event?.id ?? '']);
      return routerOf(holds).process({
        id: event?.id ?? '',
        name: 'event.dispatch',
        data: row?.envelope,
        attempt: 1,
        final: false,
      });
    };
    await deliver(held, realHolds);
    expect(await erased(held)).toBe(false);
    await expect(deliver(failing, throwingHolds)).rejects.toThrow('hold query unavailable');
    expect(await erased(failing)).toBe(false);
    // the production port fails closed too (OD-RISK-002-04)
    await expect(deliver(failing, UNRESOLVED_RETENTION_HOLDS)).rejects.toMatchObject({
      code: 'POLICY_UNRESOLVED',
    });
    expect(await erased(failing)).toBe(false);
    const auditsBefore = await ta().rows(
      'SELECT 1 FROM platform.audit_events WHERE actor_id = $1',
      [free],
    );
    await deliver(free, realHolds);
    expect(await erased(free)).toBe(true);
    // the anonymous User id and every audit row stay; the links to the person are gone
    expect(await ta().rows('SELECT 1 FROM identity.users WHERE id = $1', [free])).toHaveLength(1);
    expect(
      await ta().rows('SELECT 1 FROM platform.audit_events WHERE actor_id = $1', [free]),
    ).toHaveLength(auditsBefore.length);
    expect(
      await ta().rows('SELECT 1 FROM identity.auth_identity_references WHERE user_id = $1', [free]),
    ).toEqual([]);
    expect(
      await ta().rows('SELECT 1 FROM identity.user_profiles WHERE user_id = $1', [free]),
    ).toEqual([]);
  });
});

const ENVELOPE_SQL =
  "SELECT jsonb_build_object('event_id', id, 'event_type', event_type, 'event_version', event_version, 'aggregate_type', aggregate_type, 'aggregate_id', aggregate_id, 'occurred_at', to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), 'recorded_at', to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), 'actor_type', actor_type, 'actor_id', actor_id, 'market_id', market_id, 'correlation_id', correlation_id, 'causation_id', causation_id, 'payload', payload_json, 'metadata', metadata_json) AS envelope FROM platform.outbox_events WHERE id = $1";

function defineEventConsumerNever(): never {
  throw new Error('the account-deleted consumer is not registered');
}
