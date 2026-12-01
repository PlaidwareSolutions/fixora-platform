import { randomUUID } from 'node:crypto';

import {
  DELIVERY_CONSUMERS,
  ECOSYSTEM_JOBS,
  type EcosystemApplication,
  composeEcosystemApplication,
  createEcosystemWorker,
} from '@fixora/domain-ecosystem/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createKeyring } from '@fixora/platform-integrations';
import {
  type ScriptedPartner,
  answer,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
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
import { createScheduler } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';

/**
 * FIX-ECO-004 acceptance criteria 2 to 4 over a REAL PostgreSQL and a REAL Redis, composed as
 * `fixora-worker` composes them: the activation event of an entitled partner, appended through the
 * real outbox in the command's transaction and published by the dispatcher to BullMQ, is consumed
 * by the Ecosystem delivery consumer through the real runner and router, which creates one PENDING
 * delivery; the same event published again creates nothing more. The integration lane (its own
 * scheduler, plan D-13) then attempts it against the scripted partner, which is DOWN (every answer
 * slower than the deadline): RETRYING, then FAILED_FINAL at the attempt cap, with
 * WEBHOOK_DELIVERY_FAILED and one attention item (OD-W10-14 A). While the lane waits on the
 * partner, another partner's event is consumed without delay: no consumer calls a partner.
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
const SECRET = 'eco004-worker-secret-0123456789abcdef-0123456789';
const DEADLINE_MS = 400;
/** Slower than the deadline: the partner is down for this suite. */
const DOWN_MS = 1_500;
const LANE = { intervalMs: 100, runBoundMs: 20_000, pageSize: 50 };
const RETRY = { maxAttempts: 3, backoffMs: [100, 100] };
const DELIVERY_JOBS = new Set<string>([
  ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name,
  ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name,
]);

async function until(check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('FIX-ECO-004: Ecosystem deliveries through the real router, Redis and the integration lane', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const root = findRepositoryRoot(process.cwd()) ?? '';
  const contracts = loadEventContracts({ repositoryRoot: root });
  const outbox = createOutbox({ contracts });
  const variables = Array.from(
    { length: 8 },
    () => `INTEGRATION_SECRET_ECO004_${randomUUID().replaceAll('-', '').toUpperCase()}`,
  );
  const secrets = Object.fromEntries(variables.map((name) => [name, SECRET]));
  const staff = { type: 'user' as const, userId: randomUUID() };
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let connection: QueueConnection | undefined;
  let harness: TestQueueHarness | undefined;
  let partner: ScriptedPartner;
  let app: EcosystemApplication;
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
      run: `eco004-${randomUUID().slice(0, 8)}`,
    });
    partner = createScriptedPartner({
      environment: 'development',
      partner: 'scripted-partner',
      inboundKeyring: createKeyring([
        {
          secret: new SecretValue('eco004-inbound-secret-0123456789abcdef-01234'),
          activeFrom: new Date('2026-11-01T00:00:00Z'),
        },
      ]),
      now: () => new Date(),
    });
    app = composeEcosystemApplication({
      database: db(),
      logger,
      adapters: [partner],
      secrets,
      resolveDestination: () =>
        Promise.resolve([Object.freeze({ address: '93.184.216.34', family: 4 as const })]),
      outbox,
      partnerCallTimeoutMs: DEADLINE_MS,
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

  const run = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, work);
  const tx = <T>(work: (t: Transaction) => Promise<T>): Promise<T> =>
    run(() => db().transaction(work));
  const op = () => randomUUID();
  const take = (): string => {
    const name = variables.shift();
    if (name === undefined) throw new Error('the variable pool is exhausted');
    return name;
  };
  const count = async (text: string, params: readonly string[] = []) =>
    Number((await ta().rows<{ n: string }>(text, params))[0]?.n);

  /** An entitled partner whose ACTIVE integration has one signed endpoint; returns its event id. */
  async function activatedPartner(): Promise<{ partnerId: string; integrationId: string }> {
    const created = await tx((t) =>
      app.commands.createPartner(t, {
        actor: staff,
        operationId: op(),
        partnerKey: `p-${randomUUID().slice(0, 12)}`,
        displayName: 'Scripted Partner',
      }),
    );
    const partnerId = created.aggregateId;
    const integration = await tx((t) =>
      app.commands.createIntegration(t, {
        actor: staff,
        operationId: op(),
        partnerId,
        adapterKey: 'scripted-partner',
      }),
    );
    const integrationId = integration.aggregateId;
    const registered = await tx((t) =>
      app.commands.registerWebhookEndpoint(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: integration.data.version,
        url: 'https://hooks.acme-partner.com/in',
      }),
    );
    const signed = await tx((t) =>
      app.commands.rotateIntegrationCredential(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: registered.data.version,
        add: {
          purpose: 'OUTBOUND_SIGNING',
          webhook_endpoint_id: registered.data.endpoints[0]?.id,
          variable_name: take(),
        },
      }),
    );
    const configured = await tx((t) =>
      app.commands.configureIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: signed.data.version,
      }),
    );
    partner.script('testConnection', answer.success({ healthy: true }));
    const tested = await tx((t) =>
      app.commands.testIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: configured.data.version,
      }),
    );
    await tx((t) =>
      app.commands.grantPartnerEntitlement(t, {
        actor: staff,
        operationId: op(),
        partnerId,
        entitlementKey: 'INTEGRATION_ACTIVATED',
        reasonCode: 'SCRIPTED_TEST',
      }),
    );
    await tx((t) =>
      app.commands.activateIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId,
        expectedVersion: tested.data.integration.version,
      }),
    );
    return { partnerId, integrationId };
  }

  test('AC-2 to AC-4: one delivery per event, RETRYING then FAILED_FINAL with the fallback, and another consumer not delayed', async () => {
    if (connection === undefined || harness === undefined) throw new Error('not initialised');
    const ecosystem = createEcosystemWorker({
      database: db(),
      outbox,
      logger,
      telemetry: NOOP_TELEMETRY,
      adapters: [partner],
      secrets,
      partnerCallTimeoutMs: DEADLINE_MS,
      jobs: {
        delivery: RETRY,
        settings: { DELIVER_WEBHOOK: LANE, WEBHOOK_DELIVERY_RETRY: LANE },
      },
    });
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: ecosystem.consumers,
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
    const consumerRunner = createEventJobWorker({
      connection,
      environment: 'development',
      logger,
      settings: SETTINGS,
      prefix: harness.prefix,
      stalledIntervalMs: 1_000,
      process: (job) => router.process(job),
      onExhausted: (job, error) => router.onExhausted(job, error),
    });
    // as the bootstrap: the lane runs only the delivery jobs here (the probes need no partner down)
    const lane = createScheduler({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      jobs: ecosystem.integrationJobs.filter((job) => DELIVERY_JOBS.has(job.name)),
    });
    const deliveriesOf = (partnerId: string) =>
      ta().rows<{ id: string; state: string; attempts_made: number; source_event_id: string }>(
        `SELECT id, state, attempts_made, source_event_id FROM ecosystem.webhook_deliveries
         WHERE partner_id = $1`,
        [partnerId],
      );

    const down = await activatedPartner();
    // the partner is down: every attempt outlives the deadline (AMBIGUOUS, never success)
    partner.script(
      'deliver',
      // both partners' deliveries, every attempt
      ...Array.from({ length: 2 * RETRY.maxAttempts }, () =>
        answer.slow(DOWN_MS, answer.success(200)),
      ),
    );
    const callsBefore = partner.calls.deliver;
    const controller = new AbortController();
    const consuming = consumerRunner.run(controller.signal);
    const laning = lane.run(controller.signal);
    try {
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
      await until(async () => (await deliveriesOf(down.partnerId)).length === 1);
      const [created] = await deliveriesOf(down.partnerId);
      const eventId = created?.source_event_id ?? '';

      // the same event published once more creates nothing more (one delivery per event per endpoint)
      const [published] = await ta().rows<{ id: string }>(
        `SELECT id FROM platform.outbox_events WHERE id = $1`,
        [eventId],
      );
      expect(published?.id).toBe(eventId);
      const keys = await harness.remainingKeys();
      if (keys.length > 0) await connection.client.del(...keys);
      const [row] = await ta().rows<Record<string, unknown>>(
        `SELECT * FROM platform.outbox_events WHERE id = $1`,
        [eventId],
      );
      await publisher.publish({
        event_id: eventId,
        event_type: String(row?.event_type),
        event_version: Number(row?.event_version),
        aggregate_type: String(row?.aggregate_type),
        aggregate_id: String(row?.aggregate_id),
        occurred_at: (row?.occurred_at as Date).toISOString(),
        recorded_at: (row?.recorded_at as Date).toISOString(),
        actor_type: row?.actor_type as 'user',
        actor_id: String(row?.actor_id),
        market_id: null,
        correlation_id: String(row?.correlation_id),
        causation_id: null,
        payload: row?.payload_json as Record<string, unknown>,
        metadata: row?.metadata_json as never,
      });
      await until(() =>
        Promise.resolve(
          sink.records.some(
            (r) =>
              r.message === 'event consumer' &&
              r.event_id === eventId &&
              r.consumer === DELIVERY_CONSUMERS.INTEGRATION_ACTIVATED &&
              r.outcome !== 'applied',
          ),
        ),
      );
      expect(await deliveriesOf(down.partnerId)).toHaveLength(1);

      // while the lane waits on the partner that is down, another partner's event is consumed at once
      await until(() => Promise.resolve(partner.calls.deliver > callsBefore));
      const other = await activatedPartner();
      const published2 = Date.now();
      expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
      await until(async () => (await deliveriesOf(other.partnerId)).length === 1, DOWN_MS);
      expect(Date.now() - published2).toBeLessThan(DOWN_MS);

      // the down partner's delivery: RETRYING, then FAILED_FINAL at the cap, with the fallback
      await until(
        async () => (await deliveriesOf(down.partnerId))[0]?.state === 'FAILED_FINAL',
        30_000,
      );
    } finally {
      controller.abort();
      await Promise.all([consuming, laning]);
    }
    const [final] = await deliveriesOf(down.partnerId);
    expect(final).toMatchObject({ state: 'FAILED_FINAL', attempts_made: RETRY.maxAttempts });
    expect(
      await count(
        `SELECT count(*) AS n FROM platform.outbox_events
         WHERE event_type = 'fixora.ecosystem.webhook_delivery_failed' AND aggregate_id = $1
           AND payload_json->>'final_reason' = 'RETRY_BUDGET_EXHAUSTED'`,
        [final?.id ?? ''],
      ),
    ).toBe(1);
    expect(
      await count(
        `SELECT count(*) AS n FROM ecosystem.attention_items
         WHERE kind = 'DELIVERY_FAILED_FINAL' AND subject_id = $1`,
        [final?.id ?? ''],
      ),
    ).toBe(1);
    // every unit of the lane completed (none failed), and a partner's answer never moved the integration
    expect(sink.records.filter((r) => r.message === 'ecosystem job unit failed')).toEqual([]);
    expect((await app.queries.getIntegrationStatus(down.integrationId)).state).toBe('ACTIVE');
  }, 60_000);
});
