import { randomUUID } from 'node:crypto';

import {
  PART_INSTALLED_EQUIPMENT_FACTS_CONSUMER,
  createEquipmentFactConsumer,
  createHomeIntelligenceApplication,
  createServiceHistoryConsumers,
} from '@fixora/domain-home-intelligence/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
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
 * FIX-SVC-008 Part A (plan D-5, D-9, D-10, D-16) over a REAL PostgreSQL and a REAL Redis: a
 * `PART_INSTALLED` version 2 event through the real outbox, dispatcher, BullMQ, consumer runner and
 * router (which validates the envelope against the registered version 2 schema) into Home
 * Intelligence's two consumers of the event. The equipment-fact consumer writes the
 * technician-confirmed facts and its `PROPERTY_FACT_CONFIRMED` events; the same event published again
 * writes nothing more; a poison delivery (an actor that is not a user) is retried, writes nothing and
 * is recorded in `platform.job_failures` for a person, while the installed-part projection of the
 * same event is recorded on its own. Everything Redis-side lives under a run prefix.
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

describe('FIX-SVC-008: technician-confirmed equipment facts through the real router', () => {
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
      run: `svc008-${randomUUID().slice(0, 8)}`,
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
  const unitOfWork = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );

  test('a version 2 part is applied once, a redelivery writes nothing more, a poison delivery reaches a person and writes nothing', async () => {
    if (connection === undefined || harness === undefined) throw new Error('not initialised');
    // a property with one equipment item, through the Home commands
    const home = createHomeIntelligenceApplication({
      database: db(),
      outbox,
      logger,
      telemetry: NOOP_TELEMETRY,
    });
    const owner = { type: 'user' as const, userId: randomUUID() };
    const created = await unitOfWork((tx) =>
      home.commands.createProperty(tx, { actor: owner, body: { household_id: randomUUID() } }),
    );
    const propertyId = created.aggregateId;
    const system = await unitOfWork((tx) =>
      home.commands.addPropertySystem(tx, {
        actor: owner,
        propertyId,
        body: { expected_version: 1, category_key: 'heating_cooling' },
      }),
    );
    const item = await unitOfWork((tx) =>
      home.commands.addEquipment(tx, {
        actor: owner,
        propertyId,
        body: {
          expected_version: 2,
          system_id: system.data.system.system_id,
          category_key: 'furnace',
        },
      }),
    );
    const equipmentId = item.data.equipment.equipment_id;

    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: [
        ...createServiceHistoryConsumers(),
        createEquipmentFactConsumer({ outbox, logger, telemetry: NOOP_TELEMETRY }),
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
    const requestId = randomUUID();
    const technicianUser = randomUUID();
    const partEvent = (actor: { type: 'user' | 'system'; id: string }) => {
      const partId = randomUUID();
      return {
        partId,
        input: {
          event_type: 'fixora.service_execution.part_installed',
          event_version: 2,
          producer: 'service-execution',
          aggregate_type: 'InstalledPart',
          aggregate_id: partId,
          occurred_at: new Date(),
          actor_type: actor.type,
          actor_id: actor.id,
          market_id: null,
          causation_id: null,
          payload: {
            installed_part_id: partId,
            work_order_id: randomUUID(),
            work_task_id: null,
            quantity: 1,
            technician_id: randomUUID(),
            installed_at: new Date().toISOString(),
            supersedes_installed_part_id: null,
            service_request_id: requestId,
            equipment_id: equipmentId,
            manufacturer: 'Example Heating Co',
            model_number: 'EXM-40-T',
            serial_number: 'WORKER-SERIAL-NEEDLE',
          },
        },
      };
    };
    const facts = () =>
      count(
        "SELECT count(*) AS n FROM home.facts WHERE equipment_id = $1 AND attribute <> 'category'",
        [equipmentId],
      );
    const confirmed = () =>
      count(
        "SELECT count(*) AS n FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.home_intelligence.property_fact_confirmed'",
        [propertyId],
      );
    const projected = (partId: string) =>
      count(
        'SELECT count(*) AS n FROM home.installed_part_projections WHERE installed_part_id = $1',
        [partId],
      );
    const ledger = (partId: string) =>
      count(
        'SELECT count(*) AS n FROM home.part_equipment_fact_records WHERE installed_part_id = $1',
        [partId],
      );

    const controller = new AbortController();
    const running = worker.run(controller.signal);
    try {
      await append({
        event_type: 'fixora.marketplace_fulfillment.service_requested',
        event_version: 1,
        producer: 'marketplace-fulfillment',
        aggregate_type: 'ServiceRequest',
        aggregate_id: requestId,
        occurred_at: new Date(),
        actor_type: 'user',
        actor_id: owner.userId,
        market_id: null,
        causation_id: null,
        payload: {
          service_request_id: requestId,
          requester_user_id: owner.userId,
          property_id: propertyId,
          diagnostic_case_id: randomUUID(),
          trade_code: 'HVAC',
          service_region_id: null,
          state: 'CREATED',
          requested_at: new Date().toISOString(),
        },
      });
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
      await until(
        async () =>
          (await count(
            'SELECT count(*) AS n FROM home.service_request_links WHERE service_request_id = $1',
            [requestId],
          )) === 1,
      );

      // applied: three facts and three events, the projection beside them
      const good = partEvent({ type: 'user', id: technicianUser });
      const published = await append(good.input);
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
      await until(async () => (await facts()) === 3 && (await projected(good.partId)) === 1);
      expect(await confirmed()).toBe(3);
      expect(await ledger(good.partId)).toBe(1);

      // the same event published again (a redelivery): one result
      const keys = await harness.remainingKeys();
      if (keys.length > 0) await connection.client.del(...keys);
      await publisher.publish(published);
      await until(() =>
        Promise.resolve(
          sink.records.some(
            (r) =>
              r.message === 'event consumer' &&
              r.event_id === published.event_id &&
              r.consumer === PART_INSTALLED_EQUIPMENT_FACTS_CONSUMER &&
              r.outcome !== 'applied',
          ),
        ),
      );
      expect(await facts()).toBe(3);
      expect(await confirmed()).toBe(3);

      // a poison delivery: a registered system actor is not a technician, retried, then recorded
      const poison = partEvent({ type: 'system', id: systemActorId('retention-expiry') });
      const poisoned = await append(poison.input);
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
      const failures = () =>
        ta().rows<{ job_type: string; status: string; attempt_count: number }>(
          'SELECT job_type, status, attempt_count FROM platform.job_failures WHERE job_id = $1',
          [poisoned.event_id],
        );
      await until(async () => (await failures()).length === 1);
      expect(await failures()).toEqual([
        {
          job_type: `event-consumer:${PART_INSTALLED_EQUIPMENT_FACTS_CONSUMER}`,
          status: 'open',
          attempt_count: SETTINGS.maxAttempts,
        },
      ]);
      expect(await ledger(poison.partId)).toBe(0);
      expect(await facts()).toBe(3);
      // the projection consumer recorded the same part on its own (a failure of the twin update
      // holds back nothing else)
      await until(async () => (await projected(poison.partId)) === 1);
      // no serial number in any log line
      expect(JSON.stringify(sink.records)).not.toContain('WORKER-SERIAL-NEEDLE');
    } finally {
      controller.abort();
      await running;
    }
  });
});
