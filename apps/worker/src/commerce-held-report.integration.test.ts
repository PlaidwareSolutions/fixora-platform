import { randomUUID } from 'node:crypto';

import {
  COMMERCE_HELD_REPORT_CONSUMER,
  commerceHeldReport,
  createCommerceHeldReportConsumer,
} from '@fixora/domain-commerce/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { consumeOnce, defineEventConsumer } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { EVENT_DISPATCH_JOB, type EventJob } from '@fixora/platform-queues';
import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createCommerceWorker } from './commerce-worker.js';
import { createConsumerRouter } from './consumers.js';

/**
 * G-COM-DEL-1 (reporting half; `docs/implementation/G-COM-DEL-1-plan.md`) through the worker's
 * consumer router on a real PostgreSQL (the FIX-COM-004 D-13 pattern: Commerce takes no idempotency
 * package, so its real-marker tests live here). `ACCOUNT_ERASURE_REQUESTED`, appended to the real
 * outbox as Customer & Identity appends it, is applied by `commerce.erasure-held-report` exactly as
 * the runner applies it: one `account-erasure.held` audit row in the shape shared with Service
 * Execution and Operations; a redelivery, or a new envelope for the same intent and generation,
 * writes nothing; a higher generation writes a second report; a failed audit write rolls back both
 * markers; the report's table set equals every table of the `commerce` schema; no `commerce` row
 * changes.
 */
const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const ACTOR = SYSTEM_ACTORS.entries.find((e) => e.key === COMMERCE_HELD_REPORT_CONSUMER);
/** The registered producer actor of `ACCOUNT_ERASURE_REQUESTED` (its registered example). */
const ERASURE_PRODUCER_ACTOR = 'aaa3c48e-8396-4335-9f22-e62dd12af235';

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('G-COM-DEL-1: the Commerce held report in fixora-worker', () => {
  const logger = createLogger({ identity: IDENTITY, sink: createMemorySink(), level: 'debug' });
  const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
  const outbox = createOutbox({ contracts });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('not initialised');
    return admin;
  };
  const worker = () =>
    createCommerceWorker({ database: db(), logger, telemetry: NOOP_TELEMETRY, outbox });
  const router = (consumers = worker().consumers) =>
    createConsumerRouter({
      database: db(),
      contracts,
      consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: 5_000,
    });

  /** An event appended to the real outbox; returns it as a dispatched job. */
  async function appended(input: {
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    actorType: 'system' | 'user';
    actorId: string;
    payload: Record<string, unknown>;
  }) {
    const correlation = randomUUID();
    const envelope = await runWithContext({ correlation_id: correlation }, () =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: input.eventType,
          event_version: 1,
          producer: input.eventType.split('.')[1]?.replaceAll('_', '-') ?? '',
          aggregate_type: input.aggregateType,
          aggregate_id: input.aggregateId,
          occurred_at: new Date(),
          actor_type: input.actorType,
          actor_id: input.actorId,
          market_id: null,
          causation_id: null,
          payload: input.payload,
        }),
      ),
    );
    return {
      correlation,
      job: (attempt = 1): EventJob => ({
        id: envelope.event_id,
        name: EVENT_DISPATCH_JOB,
        data: envelope,
        attempt,
        final: false,
      }),
    };
  }

  const erasureRequested = (intentId: string, userId: string, generation = 1) =>
    appended({
      eventType: 'fixora.customer_identity.account_erasure_requested',
      aggregateType: 'ErasureIntent',
      aggregateId: intentId,
      actorType: 'system',
      actorId: ERASURE_PRODUCER_ACTOR,
      payload: {
        intent_id: intentId,
        generation,
        user_id: userId,
        trigger: 'ACCOUNT_DELETION',
        requested_at: '2026-11-29T12:00:00Z',
      },
    });

  const reportsFor = (userId: string) =>
    ta().rows<{
      actor_type: string;
      actor_id: string;
      action: string;
      resource_type: string;
      before_summary: unknown;
      after_summary: { generation: number } & Record<string, unknown>;
      reason: string | null;
      correlation_id: string;
    }>(
      "SELECT actor_type, actor_id, action, resource_type, before_summary, after_summary, reason, correlation_id FROM platform.audit_events WHERE action = 'account-erasure.held' AND resource_type = 'user' AND resource_id = $1 ORDER BY occurred_at",
      [userId],
    );

  const commerceTables = async (): Promise<string[]> =>
    (
      await ta().rows<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'commerce' AND table_type = 'BASE TABLE' ORDER BY table_name",
      )
    ).map((r) => r.table_name);
  const counts = async (): Promise<Record<string, number>> => {
    const result: Record<string, number> = {};
    for (const table of await commerceTables()) {
      const [row] = await ta().rows<{ n: string }>(
        `SELECT count(*)::text AS n FROM commerce.${table}`,
      );
      result[table] = Number(row?.n ?? Number.NaN);
    }
    return result;
  };

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(databaseUrl()) },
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
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('the worker routes ACCOUNT_ERASURE_REQUESTED to commerce.erasure-held-report, a registered consumer actor', () => {
    expect(router().routes['fixora.customer_identity.account_erasure_requested']).toEqual([
      'commerce.erasure-held-report',
    ]);
    expect(ACTOR?.kind).toBe('consumer');
  });

  test('one delivery writes one audit row in the shared shape, and no commerce row changes', async () => {
    // a commerce row that names the person's work order: a payout claim hold, placed by its consumer
    const hold = await appended({
      eventType: 'fixora.trust_risk.claim_opened',
      aggregateType: 'Claim',
      aggregateId: randomUUID(),
      actorType: 'user',
      actorId: randomUUID(),
      payload: {
        claim_id: randomUUID(),
        work_order_id: randomUUID(),
        service_request_id: randomUUID(),
        incident_id: null,
        status: 'OPEN',
      },
    });
    const r = router();
    await r.process(hold.job());
    const before = await counts();
    expect(before.payout_claim_holds).toBeGreaterThan(0);
    const userId = randomUUID();
    const intentId = randomUUID();
    const request = await erasureRequested(intentId, userId);
    await r.process(request.job());
    const rows = await reportsFor(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_type: 'system',
      actor_id: ACTOR?.actor_id,
      action: 'account-erasure.held',
      resource_type: 'user',
      before_summary: null,
      reason: null,
      correlation_id: request.correlation,
    });
    expect(rows[0]?.after_summary).toEqual(
      JSON.parse(
        JSON.stringify(commerceHeldReport(RETENTION_CLASSES, { intentId, generation: 1 })),
      ),
    );
    expect(await counts()).toEqual(before);
  });

  test('a redelivery and a new envelope for the same intent and generation write nothing; a higher generation writes a second report', async () => {
    const userId = randomUUID();
    const intentId = randomUUID();
    const r = router();
    const first = await erasureRequested(intentId, userId);
    await r.process(first.job());
    await r.process(first.job(2));
    // the same intent and generation published again under a new event id
    await r.process((await erasureRequested(intentId, userId)).job());
    expect(await reportsFor(userId)).toHaveLength(1);
    // a re-opened intent is a new generation: a new report
    await r.process((await erasureRequested(intentId, userId, 2)).job());
    expect((await reportsFor(userId)).map((row) => row.after_summary.generation)).toEqual([1, 2]);
  });

  test('a failed audit write rolls back both markers, so the retry writes the report', async () => {
    const userId = randomUUID();
    const request = await erasureRequested(randomUUID(), userId);
    const failing = createCommerceHeldReportConsumer({
      audit: () => Promise.reject(new Error('audit write failed')),
      retention: RETENTION_CLASSES,
      claimOnce: async (tx, claim, work) =>
        (
          await consumeOnce(
            tx,
            { consumer: claim.consumer, event: { event_id: claim.eventId } },
            work,
          )
        ).outcome === 'applied'
          ? 'applied'
          : 'duplicate',
    });
    const failingRouter = router([
      defineEventConsumer({
        name: failing.name,
        eventType: failing.eventType,
        versions: failing.versions,
        handle: (tx, event) => failing.handle(tx, event),
      }),
    ]);
    await expect(failingRouter.process(request.job())).rejects.toThrow('audit write failed');
    expect(await reportsFor(userId)).toEqual([]);
    await router().process(request.job(2));
    expect(await reportsFor(userId)).toHaveLength(1);
  });

  test("the report's table set equals every table of the commerce schema (the registry covers them all)", async () => {
    const schema = (await commerceTables()).map((table) => `commerce.${table}`).sort();
    const report = commerceHeldReport(RETENTION_CLASSES, { intentId: randomUUID(), generation: 1 });
    expect(report.tables.map((t) => t.table).sort()).toEqual(schema);
    expect(schema).toHaveLength(57); // G-COM-006-1: the looks at the card holds that are not charged yet; FIX-COM-005 box 4: the lists of payouts that are due and what they showed, and how two people ended an alert about money, and who confirmed a request; G-COM-005-41: Fixora's fee as the provider showed it; G-COM-005-42: the refunds nobody asked Fixora for, who recorded them, what each look at the list showed of them and who took such a record back; G-COM-005-15: the holds that a read of a request showed; G-COM-005-40: money of a refund given back another way, and its confirmation; G-COM-006-3: the provider's events nobody could read; G-COM-002-7: the provider's answers about a company's account and the company of an item about one; OD-COM-002-06: who set up a company's account; G-COM-005-37: a refund's record that two people took back; G-COM-005-17: what two people settled about a refund; FIX-COM-005 box 2: the reads and confirmations of a request that took nothing; G-COM-005-16: what a check of disputes showed as given back; box 4: the checks of a payout whose reports contradict each other, the decisions about a kept hold and the reviews of a false report; G-COM-002-31: the failures in a row of a check; G-COM-005-5: the staff checks of a payment's disputes; G-COM-005-9: the repeats of a release; G-COM-005-2: the sweep's failed attempts; FIX-COM-004 Part 3: the sweep records and the read attempts; FIX-COM-002 Part 3: the payee references and the release intents; G-COM-002-1: the customer-reference asks; FIX-COM-002 Part 11: the payee onboarding asks
  });
});
