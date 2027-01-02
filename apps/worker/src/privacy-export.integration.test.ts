import { randomUUID } from 'node:crypto';

import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { createCustomerIdentityWorker } from '@fixora/domain-customer-identity/application';
import { createPrivacyExportConsumer as createDiagnosisExportConsumer } from '@fixora/domain-diagnosis-ai/application';
import { createPrivacyExportConsumer as createHomeExportConsumer } from '@fixora/domain-home-intelligence/application';
import { createEngagementWorker } from '@fixora/domain-engagement/application';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { AppError } from '@fixora/platform-errors';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { EVENT_CONSUMER_FOLLOW_UP_FAILED, defineEventConsumer } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { EVENT_CONSUMER_TIMEOUT, EVENT_DISPATCH_JOB, type EventJob } from '@fixora/platform-queues';
import { type PrivacyExportStorage, createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createBookingExportConsumers } from './bootstrap.js';
import { createConsumerRouter } from './consumers.js';
import { ENGAGEMENT_DELIVERY_SETTINGS } from './engagement-composition.js';

/**
 * FIX-ID-006 Part C end to end across the three domains (plan C2, C3, C10; founder round 15): a
 * request publishes `PRIVACY_EXPORT_REQUESTED`; each domain's section consumer (through the
 * worker's consumer router, the FIX-ID-004 runner) each write their own section as a private object
 * from their own tables; Identity's preparation job assembles the one zip. The bundle holds the
 * requester's records only and no other person's, and no media bytes or links.
 */

const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
const CONTEXT = { correlationId: randomUUID(), cancellation: NEVER_CANCELLED };
const REQUESTED = 'fixora.customer_identity.privacy_export_requested';

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('FIX-ID-006 Part C privacy export, three domains end to end', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
  const outbox = createOutbox({ contracts });
  const store = createMemoryObjectBytesStore();
  const storage = createPrivacyExportStorage(store);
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
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const section = { storage, storageTimeoutMs: 5_000 };
  const exportRuntime = {
    ...section,
    downloadLinkSeconds: 300,
    failAfterMs: 24 * 3_600_000,
    readyWindowMs: 7 * 24 * 3_600_000,
  };
  const identityWorker = () =>
    createCustomerIdentityWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
      privacyExport: exportRuntime,
      privacyExportJob: { intervalMs: 3_600_000, runBoundMs: 60_000 },
    });
  /** The worker's database, counting the transactions it has open. */
  let open = 0;
  const counted: Pick<Database, 'transaction'> = {
    async transaction(work) {
      open += 1;
      try {
        return await db().transaction(work);
      } finally {
        open -= 1;
      }
    },
  };
  const sectionDeps = () => ({ ...section, exportState: identityWorker().exportSectionState });
  const router = (exportStorage: PrivacyExportStorage = storage, statementTimeoutMs = 5_000) => {
    const deps = { ...sectionDeps(), storage: exportStorage };
    return createConsumerRouter({
      database: counted,
      contracts,
      consumers: [
        createHomeExportConsumer(deps),
        createDiagnosisExportConsumer(deps),
        // FIX-ENG-004 D-11: Engagement's section (Identity's expected-section list names it)
        createEngagementWorker({
          database: db(),
          logger,
          outbox,
          jobs: ENGAGEMENT_DELIVERY_SETTINGS.jobs,
          retry: ENGAGEMENT_DELIVERY_SETTINGS.retry,
        }).privacyExportConsumer(deps),
        // FIX-PROD-005 plan section 17; what they write: privacy-export-bookings.integration.test.ts
        ...createBookingExportConsumers(deps, identityWorker().openHomes),
      ],
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs,
    });
  };
  const jobOf = async (exportId?: string): Promise<EventJob[]> => {
    const rows = await ta().rows<{
      id: string;
      event_version: number;
      aggregate_type: string;
      aggregate_id: string;
      payload_json: Record<string, unknown>;
      metadata_json: { producer: string; schema: string };
      occurred_at: Date;
      recorded_at: Date;
      actor_type: 'user' | 'system' | 'anonymous';
      actor_id: string;
      market_id: string | null;
      correlation_id: string;
      causation_id: string | null;
    }>(
      'SELECT id, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, actor_type, actor_id, market_id, correlation_id, causation_id FROM platform.outbox_events WHERE event_type = $1 ORDER BY recorded_at, id',
      [REQUESTED],
    );
    return rows
      .filter((row) => exportId === undefined || row.aggregate_id === exportId)
      .map((row) => ({
        id: row.id,
        name: EVENT_DISPATCH_JOB,
        data: {
          event_id: row.id,
          event_type: REQUESTED,
          event_version: row.event_version,
          aggregate_type: row.aggregate_type,
          aggregate_id: row.aggregate_id,
          occurred_at: row.occurred_at.toISOString(),
          recorded_at: row.recorded_at.toISOString(),
          actor_type: row.actor_type,
          actor_id: row.actor_id,
          market_id: row.market_id,
          correlation_id: row.correlation_id,
          causation_id: row.causation_id,
          payload: row.payload_json,
          metadata: row.metadata_json,
        },
        attempt: 1,
        final: false,
      }));
  };
  const deliverRequested = async (): Promise<number> => {
    const jobs = await jobOf();
    const r = router();
    for (const job of jobs) {
      await r.process(job);
      // a second delivery is a no-op (the runner's duplicate check)
      await r.process({ ...job, attempt: 2 });
    }
    return jobs.length;
  };
  const runJob = () => {
    const job = identityWorker().privacyExportPreparationJob;
    if (job === undefined) throw new Error('no job');
    return unit(() =>
      job.run({
        signal: new AbortController().signal,
        correlationId: randomUUID(),
        runBoundMs: 60_000,
        boundReached: () => false,
      }),
    );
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

  test("AC-04: the bundle carries Identity, Home, Diagnosis and (FIX-ENG-004) Engagement sections of the requester only, with a media list and no other person's record", async () => {
    const me = randomUUID();
    const other = randomUUID();
    for (const id of [me, other]) {
      await ta().rows(
        "INSERT INTO identity.users (id, status) VALUES ($1, 'PENDING_VERIFICATION')",
        [id],
      );
      await ta().rows("UPDATE identity.users SET status = 'ACTIVE' WHERE id = $1", [id]);
      await ta().rows('INSERT INTO identity.user_profiles (user_id) VALUES ($1)', [id]);
      await ta().rows(
        'INSERT INTO home.waitlist_entries (id, user_id, postal_code) VALUES ($1, $2, $3)',
        [randomUUID(), id, id === me ? '77406' : '77407'],
      );
      const caseId = randomUUID();
      await ta().rows(
        "INSERT INTO diagnosis.diagnostic_cases (id, user_id, property_id, status) VALUES ($1, $2, $3, 'DRAFT')",
        [caseId, id, randomUUID()],
      );
      const assetId = randomUUID();
      await ta().rows(
        `INSERT INTO diagnosis.media_assets
           (id, owner_entity_id, bucket, object_key, content_type, size_bytes, retention_policy,
            uploaded_by, uploaded_at, verified_at, processing_status)
         VALUES ($1, $2, 'test-bucket', $3, 'video/mp4', 500, 'DIAGNOSTIC_RAW_MEDIA', $4, now(), now(), 'PROCESSED')`,
        [assetId, caseId, `diagnostics/${caseId}/original/${assetId}`, id],
      );
      // FIX-ENG-004 D-11: one engagement record each
      await ta().rows(
        `INSERT INTO engagement.preference_projections (user_id, channel, topic, enabled, source_occurred_at)
         VALUES ($1, 'IN_APP', 'service_updates', true, now())`,
        [id],
      );
    }
    const exportId = randomUUID();
    await ta().rows(
      'INSERT INTO identity.export_requests (id, user_id, requested_at) VALUES ($1, $2, now())',
      [exportId, me],
    );
    // the request event as RequestDataExport publishes it (the command itself is proved in the identity suite)
    await unit(() =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: REQUESTED,
          event_version: 1,
          producer: 'customer-identity',
          aggregate_type: 'ExportRequest',
          aggregate_id: exportId,
          occurred_at: new Date(),
          actor_type: 'user',
          actor_id: me,
          market_id: null,
          causation_id: null,
          payload: { export_id: exportId, user_id: me, requested_at: new Date().toISOString() },
        }),
      ),
    );
    // Identity alone cannot finish: the sections of the other domains are owed
    expect(await runJob()).toMatchObject({ outcome: 'succeeded' });
    expect(await storage.exists(exportId, 'bundle.zip', CONTEXT)).toBe(false);
    expect(await deliverRequested()).toBe(1);
    expect(await storage.exists(exportId, 'home-intelligence.json', CONTEXT)).toBe(true);
    expect(await storage.exists(exportId, 'diagnosis-ai.json', CONTEXT)).toBe(true);
    expect(await storage.exists(exportId, 'engagement.json', CONTEXT)).toBe(true);
    expect(await storage.exists(exportId, 'marketplace-fulfillment.json', CONTEXT)).toBe(true);
    expect(await storage.exists(exportId, 'service-execution.json', CONTEXT)).toBe(true);
    await runJob();
    const [row] = await ta().rows<{ state: string }>(
      'SELECT state FROM identity.export_requests WHERE id = $1',
      [exportId],
    );
    expect(row?.state).toBe('READY');
    const bundle = await storage.read(exportId, 'bundle.zip', CONTEXT);
    expect(bundle).toBeDefined();
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bundle);
    // stored (uncompressed) entries: the JSON is readable inside the archive
    expect(text).toContain('"section": "home-intelligence"');
    expect(text).toContain('77406');
    // another user's waitlist entry, as a value of its own: a random UUID can hold these digits
    expect(text).not.toMatch(/(?<![0-9a-f-])77407(?![0-9a-f-])/i);
    expect(text).toContain('"section": "diagnosis-ai"');
    expect(text).toContain('video/mp4');
    expect(text).toContain('"section": "engagement"');
    expect(text).toContain('"topic": "service_updates"');
    expect(text).toContain(`"user_id": "${me}"`);
    expect(text).not.toContain(other);
    // no object key, no bucket, no link in any section
    expect(text).not.toMatch(/diagnostics\/|test-bucket|memory:\/\//);
  });

  describe('G-PROD-004-1: the section writers hold nothing while the file store works', () => {
    /** A user with an open export request and its event. */
    const requested = async (): Promise<{ user: string; id: string }> => {
      const user = randomUUID();
      const id = randomUUID();
      await ta().rows(
        "INSERT INTO identity.users (id, status) VALUES ($1, 'PENDING_VERIFICATION')",
        [user],
      );
      await ta().rows(
        'INSERT INTO identity.export_requests (id, user_id, requested_at) VALUES ($1, $2, now())',
        [id, user],
      );
      await unit(() =>
        db().transaction((tx) =>
          outbox.append(tx, {
            event_type: REQUESTED,
            event_version: 1,
            producer: 'customer-identity',
            aggregate_type: 'ExportRequest',
            aggregate_id: id,
            occurred_at: new Date(),
            actor_type: 'user',
            actor_id: user,
            market_id: null,
            causation_id: null,
            payload: { export_id: id, user_id: user, requested_at: new Date().toISOString() },
          }),
        ),
      );
      return { user, id };
    };
    /** What an erasure leaves (the command itself is proved in the identity suite). */
    const erase = (user: string) =>
      db().transaction(async (tx) => {
        await tx.query(
          "UPDATE identity.export_requests SET state = 'FAILED', failed_at = now(), version = version + 1, updated_at = now() WHERE user_id = $1 AND state IN ('REQUESTED', 'PREPARING')",
          [user],
        );
        await tx.query(
          'UPDATE identity.users SET erased_at = now(), updated_at = now(), version = version + 1 WHERE id = $1',
          [user],
        );
      });
    const process = async (id: string, exportStorage?: PrivacyExportStorage): Promise<void> => {
      const [job] = await jobOf(id);
      if (job === undefined) throw new Error('no job');
      await router(exportStorage).process(job);
    };
    const written = async (id: string): Promise<number> =>
      (
        await ta().rows(
          "SELECT 1 FROM platform.audit_events WHERE resource_id = $1 AND action LIKE '%.privacy_export.section_written'",
          [id],
        )
      ).length;
    const outcomes = (from: number): unknown[] =>
      sink.records
        .slice(from)
        .filter((r) => r.message === 'event consumer')
        .map((r) => r.outcome);
    const filesOf = async (id: string): Promise<string[]> => {
      const found: string[] = [];
      for (const name of WRITERS) if (await storage.exists(id, name, CONTEXT)) found.push(name);
      return found;
    };
    const WRITERS = [
      'home-intelligence.json',
      'diagnosis-ai.json',
      'engagement.json',
      'marketplace-fulfillment.json',
      'service-execution.json',
    ];

    test('a consumer without the step runs as before: one transaction with the time limits, the marker and its effect', async () => {
      const { id } = await requested();
      const [job] = await jobOf(id);
      if (job === undefined) throw new Error('no job');
      const transactions: string[][] = [];
      const recording: Pick<Database, 'transaction'> = {
        transaction: (work) =>
          db().transaction((tx) => {
            const statements: string[] = [];
            transactions.push(statements);
            return work({
              ...tx,
              query: (sql: string, params?: Parameters<typeof tx.query>[1]) => {
                statements.push(sql);
                return tx.query(sql, params);
              },
            });
          }),
      };
      const plain = defineEventConsumer({
        name: 'customer-identity.fixture-plain',
        eventType: REQUESTED,
        versions: [1],
        async handle(tx) {
          await tx.query('SELECT 42');
          return 'applied';
        },
      });
      await createConsumerRouter({
        database: recording,
        contracts,
        consumers: [plain],
        logger,
        telemetry: NOOP_TELEMETRY,
        statementTimeoutMs: 5_000,
      }).process(job);
      // the outbox check, the consumer's one transaction, the resolution of its failure record
      expect(transactions).toHaveLength(3);
      expect(transactions[1]).toEqual([
        "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)",
        expect.stringMatching(/^INSERT INTO platform\.idempotency_records/),
        'SELECT 42',
      ]);
    });

    test('no write finds a transaction open or the request held; a duplicate calls the store not at all', async () => {
      const { id } = await requested();
      const calls: string[] = [];
      const watched: PrivacyExportStorage = {
        ...storage,
        async write(exportId, name, object, context) {
          calls.push(name);
          expect(open).toBe(0);
          await db().transaction((tx) =>
            tx.query('SELECT 1 FROM identity.export_requests WHERE id = $1 FOR UPDATE NOWAIT', [
              id,
            ]),
          );
          return storage.write(exportId, name, object, context);
        },
      };
      await process(id, watched);
      expect(calls).toEqual(WRITERS);
      await process(id, watched);
      expect(calls).toEqual(WRITERS);
      expect(await written(id)).toBe(WRITERS.length);
    });

    test.each([
      ['between read and write', 'before'],
      ['between write and mark', 'after'],
    ] as const)(
      'an erasure %s leaves no file and no section row; the delivery is skipped',
      async (_when, side) => {
        for (const [index, target] of WRITERS.entries()) {
          const { id, user } = await requested();
          const from = sink.records.length;
          let landed = false;
          await process(id, {
            ...storage,
            async write(exportId, name, object, context) {
              if (name === target && side === 'before') await erase(user);
              await storage.write(exportId, name, object, context);
              if (name !== target) return;
              landed = await storage.exists(exportId, name, CONTEXT);
              if (side === 'after') await erase(user);
            },
          });
          expect(landed, target).toBe(true); // the file was there: the check removed it
          // the writers before it had finished: their files are the cleanup's, as the request is FAILED
          expect(await filesOf(id), target).toEqual(WRITERS.slice(0, index));
          expect(await written(id), target).toBe(index);
          expect(outcomes(from), target).toEqual(
            WRITERS.map((_, i) => (i < index ? 'applied' : 'skipped')),
          );
        }
      },
    );

    test('a stop between write and mark: the next delivery meets the file and records it once', async () => {
      const { id } = await requested();
      await expect(
        process(id, {
          ...storage,
          async write(exportId, name, object, context) {
            await storage.write(exportId, name, object, context);
            throw new Error('fixture: the worker stops here');
          },
        }),
      ).rejects.toThrow('the worker stops here');
      expect(await filesOf(id)).toEqual(WRITERS);
      expect(await written(id)).toBe(0);
      await process(id);
      expect(await written(id)).toBe(WRITERS.length);
    });

    test('a stop between write and mark, then the bundle, then the delivery again: the row is recorded and the files stay', async () => {
      const { id } = await requested();
      await expect(
        process(id, {
          ...storage,
          async write(exportId, name, object, context) {
            await storage.write(exportId, name, object, context);
            throw new Error('fixture: the worker stops here');
          },
        }),
      ).rejects.toThrow('the worker stops here');
      await runJob();
      const [ready] = await ta().rows<{ state: string }>(
        'SELECT state FROM identity.export_requests WHERE id = $1',
        [id],
      );
      expect(ready?.state).toBe('READY');
      await process(id);
      expect(await written(id)).toBe(WRITERS.length);
      expect(await filesOf(id)).toEqual(WRITERS);
    });

    test('a removal that fails is a failed attempt; the next one removes the file', async () => {
      const { id, user } = await requested();
      await expect(
        process(id, {
          ...storage,
          async write(exportId, name, object, context) {
            await storage.write(exportId, name, object, context);
            await erase(user);
          },
          remove: () => Promise.reject(new Error('fixture: not removed')),
        }),
      ).rejects.toThrow(EVENT_CONSUMER_FOLLOW_UP_FAILED.message);
      expect(await filesOf(id)).toEqual(['home-intelligence.json']);
      await process(id);
      expect(await filesOf(id)).toEqual([]);
      expect(await written(id)).toBe(0);
    });

    test('a removal that fails on the last attempt too stays an open failure record, and an operator’s redelivery removes the file and closes it', async () => {
      const { id, user } = await requested();
      const [first] = await jobOf(id);
      if (first === undefined) throw new Error('no job');
      const last = { ...first, final: true };
      const failing = router({
        ...storage,
        async write(exportId, name, object, context) {
          await storage.write(exportId, name, object, context);
          await erase(user);
        },
        remove: () => Promise.reject(new Error('fixture: not removed')),
      });
      const error: unknown = await failing.process(last).catch((e: unknown) => e);
      await failing.onExhausted(last, error);
      const records = () =>
        ta().rows<{ job_type: string; status: string; last_error_code: string }>(
          'SELECT job_type, status, last_error_code FROM platform.job_failures WHERE job_id = $1 ORDER BY job_type',
          [last.id],
        );
      // every writer has to remove its file, written or not, so each has a record
      const consumers = WRITERS.map((name) => name.replace('.json', '.privacy-export')).sort();
      const all = (status: string) =>
        consumers.map((name) => ({
          job_type: `event-consumer:${name}`,
          status,
          last_error_code: EVENT_CONSUMER_FOLLOW_UP_FAILED.code,
        }));
      expect(await records()).toEqual(all('open'));
      expect(await filesOf(id)).toEqual(['home-intelligence.json']);
      const event = last.data as Parameters<ReturnType<typeof router>['redeliver']>[0];
      for (const consumer of consumers) {
        // the store is still down: the record stays open
        expect(await failing.redeliver(event, consumer)).toEqual({
          status: 'FAILED',
          code: EVENT_CONSUMER_FOLLOW_UP_FAILED.code,
        });
      }
      expect(await records()).toEqual(all('open'));
      for (const consumer of consumers) {
        expect(await router().redeliver(event, consumer)).toEqual({ status: 'ALREADY_APPLIED' });
      }
      expect(await records()).toEqual(all('resolved'));
      expect(await filesOf(id)).toEqual([]);
    });

    test('the record of a failed removal survives later failures of any kind, and closes only when a delivery ends well', async () => {
      const { id, user } = await requested();
      const [first] = await jobOf(id);
      if (first === undefined) throw new Error('no job');
      const last = { ...first, final: true };
      const consumer = 'home-intelligence.privacy-export';
      const erasing: PrivacyExportStorage['write'] = async (exportId, name, object, context) => {
        await storage.write(exportId, name, object, context);
        await erase(user);
      };
      const failing = router({
        ...storage,
        write: erasing,
        remove: () => Promise.reject(new Error('fixture: not removed')),
      });
      const error: unknown = await failing.process(last).catch((e: unknown) => e);
      await failing.onExhausted(last, error);
      const record = async () => {
        const [row] = await ta().rows<{ status: string; last_error_code: string }>(
          'SELECT status, last_error_code FROM platform.job_failures WHERE job_id = $1 AND job_type = $2',
          [last.id, `event-consumer:${consumer}`],
        );
        return row;
      };
      const kept = { status: 'open', last_error_code: EVENT_CONSUMER_FOLLOW_UP_FAILED.code };
      expect(await record()).toEqual(kept);
      const event = last.data as Parameters<ReturnType<typeof router>['redeliver']>[0];

      // a removal slower than the job limit, twice: the second failure meets the code the first kept
      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slow = router(
        {
          ...storage,
          async remove() {
            await released;
            throw new Error('fixture: not removed');
          },
        },
        500,
      );
      for (let turn = 0; turn < 2; turn += 1) {
        expect(await slow.redeliver(event, consumer)).toEqual({
          status: 'FAILED',
          code: EVENT_CONSUMER_TIMEOUT.code,
        });
        expect(await record()).toEqual(kept);
      }
      release();

      // the same on a queue's last attempt, by the time limit and by an ordinary error
      await slow.onExhausted(last, new AppError(EVENT_CONSUMER_TIMEOUT));
      expect(await record()).toEqual(kept);
      const broken = router({
        ...storage,
        exists: () => Promise.reject(new Error('fixture: store away')),
        read: () => Promise.reject(new Error('fixture: store away')),
        write: () => Promise.reject(new Error('fixture: store away')),
        remove: () => Promise.reject(new Error('fixture: not removed')),
      });
      const again: unknown = await broken.process(last).catch((e: unknown) => e);
      await broken.onExhausted(last, again);
      expect(await record()).toEqual(kept);
      expect(await filesOf(id)).toEqual(['home-intelligence.json']);

      expect(await router().redeliver(event, consumer)).toEqual({ status: 'ALREADY_APPLIED' });
      expect((await record())?.status).toBe('resolved');
      expect(await filesOf(id)).toEqual([]);
    });

    test('a failed removal followed by a last attempt that runs out of time leaves an open record', async () => {
      const { id, user } = await requested();
      const [first] = await jobOf(id);
      if (first === undefined) throw new Error('no job');
      const failing = router({
        ...storage,
        async write(exportId, name, object, context) {
          await storage.write(exportId, name, object, context);
          await erase(user);
        },
        remove: () => Promise.reject(new Error('fixture: not removed')),
      });
      await failing.process(first).catch(() => undefined);
      await failing.onExhausted({ ...first, final: true }, new AppError(EVENT_CONSUMER_TIMEOUT));
      const rows = await ta().rows<{ status: string; last_error_code: string }>(
        'SELECT status, last_error_code FROM platform.job_failures WHERE job_id = $1',
        [first.id],
      );
      expect(rows).toEqual(
        WRITERS.map(() => ({
          status: 'open',
          last_error_code: EVENT_CONSUMER_FOLLOW_UP_FAILED.code,
        })),
      );
    });
  });
});
