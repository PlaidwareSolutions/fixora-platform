import { randomUUID } from 'node:crypto';

import {
  DELIVERY_CONSUMERS,
  ECOSYSTEM_JOBS,
  type EcosystemApplication,
  type EcosystemWorker,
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
import { type PartnerPort, createKeyring } from '@fixora/platform-integrations';
import {
  type ScriptedPartner,
  answer,
  createScriptedPartner,
} from '@fixora/platform-integrations/scripted';
import {
  type TelemetryRecord,
  createLogger,
  createMemorySink,
  createTelemetry,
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
import type { JobRunContext } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';

/**
 * FIX-ECO-005 plan section 3, the failure battery's worker half, over a REAL PostgreSQL and a REAL
 * Redis with the scripted partner, composed as `fixora-worker` composes it: every event reaches the
 * delivery consumers through the outbox dispatcher, BullMQ and the real router; the integration
 * lane's jobs make the attempts.
 *
 * - Duplicate outbound: the same event published twice creates one delivery, which reaches the
 *   partner once.
 * - Timeout: RETRYING, then FAILED_FINAL at the attempt cap, in the OD-W10-14 fallback list.
 * - Lost answer: an attempt counted and retried with the same delivery id, never acknowledged until
 *   the partner answers.
 * - Slow partner: a call past the deadline is cut and recorded ambiguous; another integration's
 *   delivery in the same run is acknowledged.
 * - Definite refusal: FAILED_FINAL at once, in the fallback list.
 * - The secret battery over the worker: after every consumer and every lane job, no planted secret
 *   value or credential variable name in any log record, audit row, outbox row or metric.
 *
 * In every case a partner's answer never moves the integration (invariant 4).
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
  concurrency: 1,
  maxAttempts: 2,
  backoffBaseMs: 50,
  backoffMaxMs: 100,
  jobTimeoutMs: 5_000,
  jobRetentionMs: 60_000,
};
const SECRET = 'eco005-worker-planted-secret-0123456789abcdef-01234';
const DEADLINE_MS = 1_000;
const RETRY = { maxAttempts: 2, backoffMs: [50] };
const RUN_CONTEXT = (): JobRunContext =>
  Object.freeze({
    signal: new AbortController().signal,
    correlationId: randomUUID(),
    runBoundMs: 30_000,
    boundReached: () => false,
  });

async function until(check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('FIX-ECO-005: the failure battery through the real router, Redis and the integration lane', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const metrics: TelemetryRecord[] = [];
  const telemetry = createTelemetry({
    identity: IDENTITY,
    exporter: {
      export(record) {
        metrics.push(record);
      },
    },
  });
  const root = findRepositoryRoot(process.cwd()) ?? '';
  const contracts = loadEventContracts({ repositoryRoot: root });
  const outbox = createOutbox({ contracts });
  const variables = Array.from(
    { length: 16 },
    () => `INTEGRATION_SECRET_ECO005_${randomUUID().replaceAll('-', '').toUpperCase()}`,
  );
  const secrets = Object.fromEntries(variables.map((name) => [name, SECRET]));
  const staff = { type: 'user' as const, userId: randomUUID() };
  /** The delivery ids the slow partner answers (every other goes to the main partner). */
  const slow = new Set<string>();
  /** Every delivery id the composed adapter was called with, in order. */
  const sent: string[] = [];
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let connection: QueueConnection | undefined;
  let harness: TestQueueHarness | undefined;
  let partner: ScriptedPartner;
  let slowPartner: ScriptedPartner;
  let app: EcosystemApplication;
  let ecosystem: EcosystemWorker;
  let dispatcher: ReturnType<typeof createOutboxDispatcher>;
  let publisher: ReturnType<typeof createBullmqEventPublisher>;
  const controller = new AbortController();
  let consuming: Promise<void> | undefined;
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
      run: `eco005-${randomUUID().slice(0, 8)}`,
    });
    const keyring = createKeyring([
      { secret: new SecretValue(SECRET), activeFrom: new Date('2026-11-01T00:00:00Z') },
    ]);
    const make = () =>
      createScriptedPartner({
        environment: 'development',
        partner: 'scripted-partner',
        inboundKeyring: keyring,
        now: () => new Date(),
      });
    partner = make();
    slowPartner = make();
    // one adapter label: the slow partner answers the deliveries the slow case names
    const composed: PartnerPort = {
      ...partner,
      deliver: (request, context) => {
        sent.push(request.deliveryId);
        return (slow.has(request.deliveryId) ? slowPartner : partner).deliver(request, context);
      },
    };
    app = composeEcosystemApplication({
      database: db(),
      logger,
      telemetry,
      adapters: [composed],
      secrets,
      resolveDestination: () =>
        Promise.resolve([Object.freeze({ address: '93.184.216.34', family: 4 as const })]),
      outbox,
      partnerCallTimeoutMs: DEADLINE_MS,
    });
    ecosystem = createEcosystemWorker({
      database: db(),
      outbox,
      logger,
      telemetry,
      adapters: [composed],
      secrets,
      partnerCallTimeoutMs: DEADLINE_MS,
      jobs: { delivery: RETRY },
    });
    const router = createConsumerRouter({
      database: db(),
      contracts,
      consumers: ecosystem.consumers,
      logger,
      // the capturing telemetry, so the router's metrics are scanned with the lane's
      telemetry,
      statementTimeoutMs: SETTINGS.jobTimeoutMs,
    });
    publisher = createBullmqEventPublisher({
      connection,
      environment: 'development',
      logger,
      createQueue: harness.createQueue,
    });
    dispatcher = createOutboxDispatcher({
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
    const runner = createEventJobWorker({
      connection,
      environment: 'development',
      logger,
      settings: SETTINGS,
      prefix: harness.prefix,
      stalledIntervalMs: 1_000,
      process: (job) => router.process(job),
      onExhausted: (job, error) => router.onExhausted(job, error),
    });
    consuming = runner.run(controller.signal);
  }, 60_000);
  afterAll(async () => {
    controller.abort();
    try {
      await consuming;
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
  const runJob = (name: string) =>
    run(() => {
      const job = ecosystem.integrationJobs.find((candidate) => candidate.name === name);
      if (job === undefined) return Promise.reject(new Error(`no job ${name}`));
      return job.run(RUN_CONTEXT());
    });
  const deliveryOf = async (partnerId: string) => {
    const rows = await ta().rows<{
      id: string;
      state: string;
      attempts_made: number;
      source_event_id: string;
    }>(
      `SELECT id, state, attempts_made, source_event_id FROM ecosystem.webhook_deliveries
       WHERE partner_id = $1`,
      [partnerId],
    );
    return rows;
  };
  const integrationOf = (integrationId: string) =>
    ta().rows('SELECT state, version FROM ecosystem.integrations WHERE id = $1', [integrationId]);
  const inFallbackList = async (deliveryId: string, reason: string) =>
    (await app.queries.listAttentionItems({ limit: 50 })).items.some(
      (item) =>
        item.kind === 'DELIVERY_FAILED_FINAL' &&
        item.subject_id === deliveryId &&
        item.reason_code === reason &&
        item.state === 'OPEN',
    );

  /**
   * An entitled partner whose ACTIVE integration has one signed endpoint; its activation event goes
   * through the outbox, BullMQ and the router, which create its one PENDING delivery.
   */
  async function pending(): Promise<{
    partnerId: string;
    integrationId: string;
    deliveryId: string;
  }> {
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
    expect((await dispatcher.tick()).published).toBeGreaterThanOrEqual(1);
    await until(async () => (await deliveryOf(partnerId)).length === 1);
    const [delivery] = await deliveryOf(partnerId);
    return { partnerId, integrationId, deliveryId: delivery?.id ?? '' };
  }

  test('duplicate outbound: the same event published twice creates one delivery, and the partner is called once', async () => {
    if (connection === undefined || harness === undefined) throw new Error('not initialised');
    const p = await pending();
    const [created] = await deliveryOf(p.partnerId);
    const eventId = created?.source_event_id ?? '';
    const [row] = await ta().rows<Record<string, unknown>>(
      'SELECT * FROM platform.outbox_events WHERE id = $1',
      [eventId],
    );
    const queue = harness.createQueue(
      publisher.queueNamesFor(String(row?.event_type))[0] ?? 'core-jobs',
      {
        connection: connection.client,
        prefix: harness.prefix,
      },
    );
    const finished = (await queue.getJob(eventId)) as { remove(): Promise<void> } | undefined;
    await finished?.remove();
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
            r.outcome === 'duplicate',
        ),
      ),
    );
    expect(await deliveryOf(p.partnerId)).toHaveLength(1);
    partner.script('deliver', answer.success(200));
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(sent.filter((id) => id === p.deliveryId)).toHaveLength(1);
    expect(await deliveryOf(p.partnerId)).toMatchObject([
      { state: 'ACKNOWLEDGED', attempts_made: 1 },
    ]);
  });

  test('timeout: RETRYING, then FAILED_FINAL at the attempt cap; never acknowledged; in the fallback list; the integration unmoved', async () => {
    const p = await pending();
    const before = await integrationOf(p.integrationId);
    partner.script('deliver', answer.timeout<number>(), answer.timeout<number>());
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(await deliveryOf(p.partnerId)).toMatchObject([{ state: 'RETRYING', attempts_made: 1 }]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runJob(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name);
    expect(await deliveryOf(p.partnerId)).toMatchObject([
      { state: 'FAILED_FINAL', attempts_made: 2 },
    ]);
    expect(await inFallbackList(p.deliveryId, 'RETRY_BUDGET_EXHAUSTED')).toBe(true);
    expect(await integrationOf(p.integrationId)).toEqual(before);
  });

  test('lost answer: the attempt is counted and retried with the same delivery id; acknowledged only when the partner answers; no fallback item', async () => {
    const p = await pending();
    partner.script('deliver', answer.lostAnswer<number>(), answer.success(202));
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(await deliveryOf(p.partnerId)).toMatchObject([{ state: 'RETRYING', attempts_made: 1 }]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runJob(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name);
    expect(await deliveryOf(p.partnerId)).toMatchObject([
      { state: 'ACKNOWLEDGED', attempts_made: 2 },
    ]);
    expect(sent.filter((id) => id === p.deliveryId)).toHaveLength(2);
    expect(
      (await app.queries.listAttentionItems({ limit: 50 })).items.some(
        (item) => item.subject_id === p.deliveryId,
      ),
    ).toBe(false);
  });

  test('slow partner: a call past the deadline is cut and recorded ambiguous (RETRYING); another integration in the same run is acknowledged', async () => {
    const slowOne = await pending();
    const healthy = await pending();
    slow.add(slowOne.deliveryId);
    slowPartner.script('deliver', answer.slow(DEADLINE_MS * 5, answer.success(200)));
    partner.script('deliver', answer.success(200));
    const started = Date.now();
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(Date.now() - started).toBeLessThan(DEADLINE_MS * 5);
    expect(await deliveryOf(slowOne.partnerId)).toMatchObject([
      { state: 'RETRYING', attempts_made: 1 },
    ]);
    expect(await deliveryOf(healthy.partnerId)).toMatchObject([
      { state: 'ACKNOWLEDGED', attempts_made: 1 },
    ]);
    // tidy: the partner answers the retry
    slowPartner.script('deliver', answer.success(200));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runJob(ECOSYSTEM_JOBS.WEBHOOK_DELIVERY_RETRY.name);
    expect(await deliveryOf(slowOne.partnerId)).toMatchObject([{ state: 'ACKNOWLEDGED' }]);
  });

  test('definite refusal: FAILED_FINAL at once with PARTNER_REJECTED, in the fallback list', async () => {
    const p = await pending();
    partner.script('deliver', answer.refusal<number>());
    await runJob(ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name);
    expect(await deliveryOf(p.partnerId)).toMatchObject([
      { state: 'FAILED_FINAL', attempts_made: 1 },
    ]);
    expect(await inFallbackList(p.deliveryId, 'PARTNER_REJECTED')).toBe(true);
  });

  test('the secret battery over the worker: after every consumer and lane job, no planted secret value or variable name in a log, audit row, outbox row or metric', async () => {
    // all three delivery consumers run through the router: an entitled integration is degraded,
    // then disabled (the activation ran in pending())
    const p = await pending();
    for (const key of ['INTEGRATION_DEGRADED', 'INTEGRATION_DISABLED']) {
      await tx((t) =>
        app.commands.grantPartnerEntitlement(t, {
          actor: staff,
          operationId: op(),
          partnerId: p.partnerId,
          entitlementKey: key,
          reasonCode: 'SCRIPTED_TEST',
        }),
      );
    }
    const [active] = await ta().rows<{ version: number }>(
      'SELECT version FROM ecosystem.integrations WHERE id = $1',
      [p.integrationId],
    );
    const degraded = await tx((t) =>
      app.commands.degradeIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: p.integrationId,
        expectedVersion: active?.version ?? 0,
        reasonCode: 'PARTNER_SLOW',
      }),
    );
    await dispatcher.tick();
    await until(async () => (await deliveryOf(p.partnerId)).length === 2);
    await tx((t) =>
      app.commands.disableIntegration(t, {
        actor: staff,
        operationId: op(),
        integrationId: p.integrationId,
        expectedVersion: degraded.data.version,
        reasonCode: 'PARTNER_GONE',
      }),
    );
    await dispatcher.tick();
    const ran = (consumer: string) =>
      sink.records.some(
        (r) =>
          r.message === 'event consumer' &&
          r.consumer === consumer &&
          typeof r.event_id === 'string',
      );
    await until(() => Promise.resolve(ran(DELIVERY_CONSUMERS.INTEGRATION_DISABLED)));
    for (const consumer of Object.values(DELIVERY_CONSUMERS))
      expect(ran(consumer), consumer).toBe(true);
    // every lane job once more (the health check, the syncs and the reconciliation included)
    partner.script(
      'testConnection',
      ...Array.from({ length: 20 }, () => answer.success({ healthy: false })),
    );
    for (const job of ecosystem.integrationJobs) await run(() => job.run(RUN_CONTEXT()));
    const haystacks: Record<string, string> = {
      logs: sink.records.map((record) => JSON.stringify(record)).join('\n'),
      audit: JSON.stringify(
        await ta().rows('SELECT row_to_json(r)::text AS t FROM platform.audit_events r'),
      ),
      outbox: JSON.stringify(
        await ta().rows('SELECT row_to_json(r)::text AS t FROM platform.outbox_events r'),
      ),
      metrics: JSON.stringify(metrics),
    };
    // the lane's and the router's own instruments are among those scanned
    expect(haystacks.metrics).toContain('ecosystem.deliveries.created');
    expect(haystacks.metrics).toContain('events.consumer');
    for (const [where, text] of Object.entries(haystacks)) {
      expect(text.length, where).toBeGreaterThan(2);
      for (const needle of [SECRET, 'INTEGRATION_SECRET_']) {
        expect(text.includes(needle), `${needle.slice(0, 20)} in ${where}`).toBe(false);
      }
    }
  }, 60_000);
});
