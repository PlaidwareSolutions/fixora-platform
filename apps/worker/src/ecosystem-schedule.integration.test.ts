import { randomUUID } from 'node:crypto';

import {
  ECOSYSTEM_JOBS,
  type EcosystemApplication,
  assertPartnerBody,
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
import {
  createKeyring,
  createOutboundTransport,
  verifySignature,
} from '@fixora/platform-integrations';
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
import { createOutbox } from '@fixora/platform-outbox';
import { createScheduler } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startWorker } from './bootstrap.js';

/**
 * FIX-VS-012 Part 2a: the integration lane on the worker's OWN schedule. No test here runs a job by
 * hand.
 *
 * 1. The deployed worker (`startWorker`, its real intervals): all six Ecosystem jobs run, the
 *    delivery job comes round again after its 15 seconds, and a waiting delivery is left as it is,
 *    because the deployed worker composes no partner (OD-W10-03 A): not attempted, not failed, not
 *    lost.
 * 2. Two workers' lanes side by side over the scripted partner, with short intervals: a delivery is
 *    sent once although both lanes look for it; with the partner down it is retried and fails for
 *    good, and one item each for the delivery and for the health check is raised for a person; on the
 *    stop signal both lanes end and hold no lease.
 * 3. (Part 2b) The deployed worker with its scripted partner switched on: answering, a delivery leaves
 *    once and the receiver's own verifier accepts it; down, nothing leaves and it is tried again.
 */
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} must be set`);
  return value;
}

const SOURCE = (): Record<string, string> => ({
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
  DATABASE_URL: required('DATABASE_URL'),
  REDIS_URL: required('REDIS_URL'),
  OUTBOX_DISPATCH_POLL_INTERVAL_MS: '100',
  OUTBOX_DISPATCH_BATCH_SIZE: '10',
  OUTBOX_DISPATCH_MAX_ATTEMPTS: '3',
  OUTBOX_DISPATCH_BACKOFF_BASE_MS: '100',
  OUTBOX_DISPATCH_BACKOFF_MAX_MS: '1000',
  OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: '2000',
  RETENTION_EXPIRY_INTERVAL_MS: '3600000',
  RETENTION_EXPIRY_BATCH_SIZE: '500',
  RETENTION_EXPIRY_MAX_BATCHES_PER_RUN: '100',
  RETENTION_EXPIRY_RUN_BOUND_MS: '600000',
  POLICY_EFFECTIVE_DATE_INTERVAL_MS: '300000',
  POLICY_EFFECTIVE_DATE_RUN_BOUND_MS: '60000',
  EVENT_CONSUMER_CONCURRENCY: '2',
  EVENT_CONSUMER_MAX_ATTEMPTS: '3',
  EVENT_CONSUMER_BACKOFF_BASE_MS: '100',
  EVENT_CONSUMER_BACKOFF_MAX_MS: '200',
  EVENT_CONSUMER_JOB_TIMEOUT_MS: '6000',
  EVENT_CONSUMER_JOB_RETENTION_MS: '60000',
  ACCOUNT_DELETION_INTERVAL_MS: '86400000',
  ACCOUNT_DELETION_RUN_BOUND_MS: '60000',
});

const VARIABLE = 'INTEGRATION_SECRET_TEST_RECEIVER';
const SECRETS = { [VARIABLE]: 'vs012-schedule-secret-0123456789abcdef-0123456789' };
const LANE = { intervalMs: 100, runBoundMs: 20_000, pageSize: 50 };
const RETRY = { maxAttempts: 3, backoffMs: [100, 100] };
const JOB_NAMES = Object.values(ECOSYSTEM_JOBS).map((job) => job.name);

async function until(what: string, check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('FIX-VS-012 part 2a: the integration lane on its own schedule', () => {
  const logger = createLogger({
    identity: {
      service_name: 'fixora-worker',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
  });
  const outbox = createOutbox({
    contracts: loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' }),
  });
  const staff = { type: 'user' as const, userId: randomUUID() };
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let partner: ScriptedPartner;
  let app: EcosystemApplication;
  let integrationId = '';
  let endpointId = '';
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('not initialised');
    return admin;
  };
  const tx = <T>(work: (t: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );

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
    partner = createScriptedPartner({
      environment: 'development',
      partner: 'scripted-partner',
      inboundKeyring: createKeyring([
        {
          secret: new SecretValue('vs012-inbound-secret-0123456789abcdef-012345'),
          activeFrom: new Date('2026-11-01T00:00:00Z'),
        },
      ]),
      now: () => new Date(),
    });
    app = composeEcosystemApplication({
      database,
      logger,
      adapters: [partner],
      secrets: SECRETS,
      resolveDestination: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      outbox,
    });
    await activeIntegration();
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  /** A partner that may get the test event, with one ACTIVE integration and one signed endpoint. */
  async function activeIntegration(): Promise<void> {
    const by = () => ({ actor: staff, operationId: randomUUID() });
    const { commands } = app;
    const { aggregateId: partnerId } = await tx((t) =>
      commands.createPartner(t, {
        ...by(),
        partnerKey: `p-${randomUUID().slice(0, 12)}`,
        displayName: 'Scripted Partner',
      }),
    );
    const created = await tx((t) =>
      commands.createIntegration(t, { ...by(), partnerId, adapterKey: 'scripted-partner' }),
    );
    integrationId = created.aggregateId;
    const at = (version: number) => ({ ...by(), integrationId, expectedVersion: version });
    const registered = await tx((t) =>
      commands.registerWebhookEndpoint(t, {
        ...at(created.data.version),
        url: 'https://hooks.acme-partner.com/in',
      }),
    );
    endpointId = registered.data.endpoints[0]?.id ?? '';
    const signed = await tx((t) =>
      commands.rotateIntegrationCredential(t, {
        ...at(registered.data.version),
        add: {
          purpose: 'OUTBOUND_SIGNING',
          webhook_endpoint_id: endpointId,
          variable_name: VARIABLE,
        },
      }),
    );
    const configured = await tx((t) => commands.configureIntegration(t, at(signed.data.version)));
    partner.script('testConnection', answer.success({ healthy: true }));
    const tested = await tx((t) => commands.testIntegration(t, at(configured.data.version)));
    await tx((t) => commands.activateIntegration(t, at(tested.data.integration.version)));
    await tx((t) =>
      commands.grantPartnerEntitlement(t, {
        ...by(),
        partnerId,
        entitlementKey: 'WEBHOOK_TEST',
        reasonCode: 'SCRIPTED_TEST',
      }),
    );
  }

  const sendTest = async (): Promise<string> =>
    (
      await tx((t) =>
        app.commands.sendTestDelivery(t, {
          actor: staff,
          integrationId,
          webhookEndpointId: endpointId,
        }),
      )
    ).aggregateId;
  const delivery = async (id: string) =>
    (
      await ta().rows<{ state: string; attempts_made: number }>(
        'SELECT state, attempts_made FROM ecosystem.webhook_deliveries WHERE id = $1',
        [id],
      )
    )[0];
  const items = () =>
    ta().rows<{ kind: string; subject_id: string }>(
      'SELECT kind, subject_id FROM ecosystem.attention_items WHERE integration_id = $1 ORDER BY kind',
      [integrationId],
    );
  const leases = () =>
    ta().rows(
      "SELECT job_name FROM platform.scheduled_jobs WHERE job_name LIKE 'ecosystem-%' AND lease_token IS NOT NULL",
    );

  test('1. the deployed worker (switch off) runs all six jobs, comes round again after its real interval and leaves a waiting delivery untouched', async () => {
    const waiting = await sendTest();
    const controller = new AbortController();
    const runs = new Map<string, { readonly outcome: unknown; readonly at: number }[]>();
    const deliver = ECOSYSTEM_JOBS.DELIVER_WEBHOOK.name;
    const finished = (name: string) => runs.get(name) ?? [];
    const calls = partner.calls.deliver;
    const messages: string[] = [];
    const running = startWorker({
      source: SOURCE(),
      signal: controller.signal,
      sink: {
        write(record) {
          messages.push(JSON.stringify(record));
          const name = record.job;
          if (record.message !== 'scheduled job finished' || typeof name !== 'string') return;
          runs.set(name, [...finished(name), { outcome: record.outcome, at: Date.now() }]);
        },
      },
    });
    try {
      await until(
        'every job once and the delivery job twice',
        () =>
          Promise.resolve(
            JOB_NAMES.every((name) => finished(name).length > 0) && finished(deliver).length > 1,
          ),
        45_000,
      );
    } finally {
      controller.abort();
      await running;
    }
    for (const name of JOB_NAMES) {
      expect([name, ...new Set(finished(name).map((run) => run.outcome))]).toEqual([
        name,
        'succeeded',
      ]);
    }
    expect(messages.join('\n')).not.toMatch(/scripted.partner/i);
    const [first, second] = finished(deliver);
    // 15 seconds of ECOSYSTEM_JOB_SETTINGS, less the few milliseconds between a run and its line
    expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThan(14_000);
    expect(partner.calls.deliver).toBe(calls);
    expect(await delivery(waiting)).toEqual({ state: 'PENDING', attempts_made: 0 });
    expect(await items()).toEqual([]);
    expect(await leases()).toEqual([]);
  }, 60_000);

  test('2. two workers, one partner: sent once; with the partner down retried, failed for good and raised once for a person; both stop without a lease', async () => {
    const lane = () => {
      const { integrationJobs } = createEcosystemWorker({
        database: db(),
        outbox,
        logger,
        adapters: [partner],
        secrets: SECRETS,
        jobs: {
          delivery: RETRY,
          settings: {
            DELIVER_WEBHOOK: LANE,
            WEBHOOK_DELIVERY_RETRY: LANE,
            PARTNER_HEALTH_CHECK: LANE,
          },
        },
      });
      return createScheduler({
        database: db(),
        logger,
        telemetry: NOOP_TELEMETRY,
        jobs: integrationJobs,
      });
    };
    // the partner answers from here on by this, whatever is asked and however often
    let up = true;
    const scripted = partner;
    partner = {
      ...scripted,
      deliver: (request, context) => {
        scripted.script('deliver', up ? answer.success(200) : answer.timeout());
        return scripted.deliver(request, context);
      },
      testConnection: (context) => {
        scripted.script(
          'testConnection',
          up ? answer.success({ healthy: true }) : answer.timeout(),
        );
        return scripted.testConnection(context);
      },
    };
    const [waiting] = await ta().rows<{ id: string }>(
      "SELECT id FROM ecosystem.webhook_deliveries WHERE state = 'PENDING'",
    );
    const before = scripted.calls.deliver;
    const controller = new AbortController();
    const running = Promise.all([lane().run(controller.signal), lane().run(controller.signal)]);
    try {
      // the delivery the deployed worker left waiting is the first one sent
      const first = waiting?.id ?? '';
      await until('acknowledged', async () => (await delivery(first))?.state === 'ACKNOWLEDGED');
      const second = await sendTest();
      await until('the second', async () => (await delivery(second))?.state === 'ACKNOWLEDGED');
      expect(await delivery(second)).toEqual({ state: 'ACKNOWLEDGED', attempts_made: 1 });
      expect(scripted.calls.deliver - before, 'one call for each delivery').toBe(2);
      expect(await items()).toEqual([]);

      up = false;
      const lost = await sendTest();
      await until('failed for good', async () => (await delivery(lost))?.state === 'FAILED_FINAL');
      expect(await delivery(lost)).toEqual({ state: 'FAILED_FINAL', attempts_made: 3 });
      await until('both items', async () => (await items()).length >= 2);
      // several more rounds of both lanes: nothing is sent again and nothing is raised twice
      const probes = scripted.calls.testConnection;
      await until('more rounds', () => Promise.resolve(scripted.calls.testConnection > probes + 3));
      expect(scripted.calls.deliver - before).toBe(2 + RETRY.maxAttempts);
      const raised = await items();
      expect(raised).toHaveLength(2);
      expect(raised).toContainEqual({ kind: 'DELIVERY_FAILED_FINAL', subject_id: lost });
      const [integration] = await ta().rows<{ state: string }>(
        'SELECT state FROM ecosystem.integrations WHERE id = $1',
        [integrationId],
      );
      expect(integration?.state).toBe('ACTIVE');
    } finally {
      controller.abort();
      await running;
    }
    expect(await leases()).toEqual([]);
  }, 60_000);

  test('3. the deployed worker with the switch on: answering, sent once and accepted by the receiver; down, nothing is sent and it is tried again', async () => {
    const accepted: string[] = [];
    let posts = 0;
    const keyring = createKeyring([
      { secret: new SecretValue(SECRETS[VARIABLE]), activeFrom: new Date(0) },
    ]);
    // only the network is replaced: the guard, the signature and the outcome are the real transport's
    const integrationTransport = createOutboundTransport({
      resolver: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      requester: ({ headers, body }) => {
        posts += 1;
        // the test receiver's two checks, in its order (apps/api routes/integrations-webhook.ts): the
        // signature, then the partner contract. This test found that the receiver read another body
        const id = verifySignature({
          header: (name) => headers[name],
          body,
          keyring,
          now: new Date(),
        });
        const sentBody: unknown = JSON.parse(Buffer.from(body).toString('utf8'));
        assertPartnerBody(sentBody);
        if (id !== undefined) accepted.push(id);
        return Promise.resolve({ status: id === undefined ? 401 : 202, bodyExceeded: false });
      },
    });
    const withPartner = async (mode: string, id: string, state: string) => {
      const sink = createMemorySink();
      const controller = new AbortController();
      const running = startWorker({
        source: { ...SOURCE(), ...SECRETS, INTEGRATION_SCRIPTED_PARTNER: mode },
        signal: controller.signal,
        sink,
        integrationTransport,
      });
      try {
        await until(`${mode}: ${state}`, async () => (await delivery(id))?.state === state, 45_000);
      } finally {
        controller.abort();
        await running;
      }
      expect(sink.records.filter((r) => r.message.includes('SCRIPTED PARTNER'))).toMatchObject([
        { level: 'warn', scripted_partner: mode },
      ]);
      expect(JSON.stringify(sink.records)).not.toContain(SECRETS[VARIABLE]);
    };

    const sent = await sendTest();
    await withPartner('answering', sent, 'ACKNOWLEDGED');
    expect(await delivery(sent)).toEqual({ state: 'ACKNOWLEDGED', attempts_made: 1 });
    expect([posts, accepted]).toEqual([1, [sent]]);

    const held = await sendTest();
    await withPartner('down', held, 'RETRYING');
    expect(await delivery(held)).toEqual({ state: 'RETRYING', attempts_made: 1 });
    expect(posts).toBe(1);
    expect(await leases()).toEqual([]);
  }, 120_000);
});
