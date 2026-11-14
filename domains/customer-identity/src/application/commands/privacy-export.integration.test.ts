import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { IDENTITY } from './application.test-support.js';
import {
  EVENT_CONTRACTS,
  type Harness,
  codeOf,
  createHarness,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import { createCustomerIdentityWorker } from '../../contracts/application.js';
import { readZip } from '../../domain/value-objects/zip-archive.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-006 Part C against a real PostgreSQL and the memory bytes store (plan section 11; founder
 * round 15): the request, the preparation job's assembly, FAILED-never-partial, the download link,
 * expiry and object cleanup. The Home and Diagnosis sections are written here as those domains'
 * consumers do (the three domains together are proved in the worker suite).
 */

const HOUR = 3_600_000;
const T0 = new Date('2027-02-01T12:00:00.000Z');
const CONTEXT = { correlationId: randomUUID(), cancellation: NEVER_CANCELLED };

describe('FIX-ID-006 Part C privacy export', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let harness: Harness | undefined;
  let now = T0;
  const store = createMemoryObjectBytesStore();
  const storage = createPrivacyExportStorage(store);
  const runtimeOptions = { storage, storageTimeoutMs: 5_000 };
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const worker = (failAfterMs?: number) =>
    createCustomerIdentityWorker({
      database: db(),
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
      clock: () => now,
      privacyExport: runtimeOptions,
      privacyExportJob: {
        intervalMs: 3_600_000,
        runBoundMs: 60_000,
        ...(failAfterMs === undefined ? {} : { failAfterMs }),
      },
    });
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID() }, work);
  const runJob = (failAfterMs?: number) => {
    const job = worker(failAfterMs).privacyExportPreparationJob;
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
  const request = (userId: string) =>
    h().run((tx) => h().app.commands.requestDataExport(tx, { actor: as(userId) }));
  const writeSection = (exportId: string, domain: string, content: unknown) =>
    storage.write(
      exportId,
      `${domain}.json`,
      { bytes: new TextEncoder().encode(JSON.stringify(content)), contentType: 'application/json' },
      CONTEXT,
    );
  const states = async (userId: string) =>
    (
      await db().transaction((tx) =>
        tx.query<{ state: string }>(
          'SELECT state FROM identity.export_requests WHERE user_id = $1 ORDER BY requested_at, id',
          [userId],
        ),
      )
    ).rows.map((row) => row.state);

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    harness = createHarness(recordTransactionWrites(database), {
      privacyExport: runtimeOptions,
      clock: () => now,
    });
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('FAIL CLOSED: with no export storage composed the request is refused and writes nothing', async () => {
    const bare = createHarness(recordTransactionWrites(db()));
    const user = await userAt(bare, 'ACTIVE');
    const refused = await bare.run((tx) =>
      bare.app.commands.requestDataExport(tx, { actor: as(user.userId) }),
    );
    expect(codeOf(refused)).toBe('IDENTITY_EXPORT_UNAVAILABLE');
    expect(await states(user.userId)).toEqual([]);
    await expect(bare.app.queries.issueExportDownloadLink(user.userId)).rejects.toMatchObject({
      code: 'IDENTITY_EXPORT_UNAVAILABLE',
    });
  });

  test('a request records one row, one audit row and one event with ids only; a repeat returns the open one', async () => {
    now = T0;
    const user = await userAt(h(), 'ACTIVE');
    const first = valueOf(await request(user.userId));
    expect(first.outcome).toBe('created');
    expect(first.data.state).toBe('REQUESTED');
    const again = valueOf(await request(user.userId));
    expect(again.outcome).toBe('unchanged');
    expect(again.data.export_id).toBe(first.data.export_id);
    expect(await states(user.userId)).toEqual(['REQUESTED']);
    const events = await readOutboxEvents(db(), { aggregateId: first.data.export_id });
    expect(events.map((e) => e.event_type)).toEqual([
      'fixora.customer_identity.privacy_export_requested',
    ]);
    expect(JSON.stringify(events[0]?.payload_json)).not.toMatch(/exports\/|http|bundle|\.zip/);
    const audit = (await readAuditEvents(db(), { actorId: user.userId })).filter((row) =>
      row.action.startsWith('identity.export'),
    );
    expect(audit.map((row) => row.action)).toEqual(['identity.export.request']);
    expect(await h().app.queries.getPrivacyExportStatus(user.userId)).toMatchObject({
      request: { state: 'REQUESTED' },
    });
  });

  test("AC-04: with every section present the job assembles ONE zip (index plus per-domain JSON), marks READY and publishes the ready event; the link is short-lived and the requester's only", async () => {
    now = T0;
    const user = await userAt(h(), 'ACTIVE');
    const other = await userAt(h(), 'ACTIVE');
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, { actor: as(user.userId), consentType: 'marketing' }),
      ),
    );
    const made = valueOf(await request(user.userId));
    const id = made.data.export_id;
    // before the other sections exist: waiting, never partial
    expect(await runJob()).toMatchObject({ outcome: 'succeeded' });
    expect(await states(user.userId)).toEqual(['PREPARING']);
    expect(await storage.exists(id, 'bundle.zip', CONTEXT)).toBe(false);
    await writeSection(id, 'home-intelligence', {
      section: 'home-intelligence',
      waitlist_entries: [],
    });
    await writeSection(id, 'diagnosis-ai', { section: 'diagnosis-ai', cases: [], media: [] });
    now = new Date(T0.getTime() + HOUR);
    await runJob();
    expect(await states(user.userId)).toEqual(['READY']);
    const bundle = await storage.read(id, 'bundle.zip', CONTEXT);
    const files = readZip(bundle ?? new Uint8Array());
    expect(files.map((f) => f.name)).toEqual([
      'index.json',
      'customer-identity.json',
      'home-intelligence.json',
      'diagnosis-ai.json',
    ]);
    const index = JSON.parse(new TextDecoder().decode(files[0]?.bytes)) as {
      format: string;
      files: { name: string; bytes: number }[];
    };
    expect(index.format).toBe('fixora-privacy-export');
    expect(index.files.map((f) => f.name)).toEqual(files.slice(1).map((f) => f.name));
    const identitySection = JSON.parse(new TextDecoder().decode(files[1]?.bytes)) as {
      user: { user_id: string };
      consents: { consent_type: string }[];
      households: unknown[];
    };
    expect(identitySection.user.user_id).toBe(user.userId);
    expect(identitySection.consents.map((c) => c.consent_type)).toEqual(['marketing']);
    // the ready event carries ids and an instant only
    const events = await readOutboxEvents(db(), { aggregateId: id });
    expect(events.map((e) => e.event_type).sort()).toEqual([
      'fixora.customer_identity.privacy_export_ready',
      'fixora.customer_identity.privacy_export_requested',
    ]);
    // AC-05 and AC-08: a short-lived read for the requester only; another user gets the same 404
    const link = await unit(() => h().app.queries.issueExportDownloadLink(user.userId));
    expect(link.export_id).toBe(id);
    expect(link.download_url).toContain('memory://');
    expect(store.issued().at(-1)).toMatchObject({ method: 'GET' });
    await expect(h().app.queries.issueExportDownloadLink(other.userId)).rejects.toMatchObject({
      code: 'IDENTITY_EXPORT_NOT_FOUND',
    });
    expect((await h().app.queries.getPrivacyExportStatus(other.userId)).request).toBeNull();
    // AC-09: audit rows exist and hold no link
    const audit = (await readAuditEvents(db(), { actorId: user.userId })).filter((row) =>
      row.action.startsWith('identity.export'),
    );
    expect(audit.map((row) => row.action)).toEqual([
      'identity.export.request',
      'identity.export.download_link',
    ]);
    expect(JSON.stringify(audit)).not.toContain('memory://');
    const jobAudit = await readAuditEvents(db(), {
      actorId: systemActorId('customer-identity.privacy-export-assembly', SYSTEM_ACTORS),
    });
    expect(jobAudit.some((row) => row.action === 'identity.export.ready')).toBe(true);
  });

  test('FAILED, never partial: a request still missing a section past the failure setting becomes FAILED, nothing is downloadable, and the cleanup pass removes what was written', async () => {
    now = T0;
    const user = await userAt(h(), 'ACTIVE');
    const made = valueOf(await request(user.userId));
    const id = made.data.export_id;
    await writeSection(id, 'home-intelligence', { section: 'home-intelligence' });
    // no failAfterMs: nothing is failed by age
    now = new Date(T0.getTime() + 100 * HOUR);
    await runJob();
    expect(await states(user.userId)).toEqual(['PREPARING']);
    await runJob(24 * HOUR);
    expect(await states(user.userId)).toEqual(['FAILED']);
    expect(await storage.exists(id, 'bundle.zip', CONTEXT)).toBe(false);
    await expect(h().app.queries.issueExportDownloadLink(user.userId)).rejects.toMatchObject({
      code: 'IDENTITY_EXPORT_NOT_FOUND',
    });
    // the person may ask again
    expect(valueOf(await request(user.userId)).outcome).toBe('created');
    const cleanup = await unit(() =>
      worker().runExportObjectCleanupPass({
        actor: {
          type: 'system',
          id: systemActorId('customer-identity.export-cleanup', SYSTEM_ACTORS),
        },
        batchSize: 50,
      }),
    );
    expect(cleanup.deleted).toBeGreaterThanOrEqual(1);
    expect(await storage.exists(id, 'home-intelligence.json', CONTEXT)).toBe(false);
    expect(await storage.exists(id, 'customer-identity.json', CONTEXT)).toBe(false);
  });

  test('AC-06: the retention class expires a READY export 7 days after it is ready, then the cleanup pass deletes its objects; the download link is gone', async () => {
    now = T0;
    const user = await userAt(h(), 'ACTIVE');
    const id = valueOf(await request(user.userId)).data.export_id;
    await writeSection(id, 'home-intelligence', { section: 'home-intelligence' });
    await writeSection(id, 'diagnosis-ai', { section: 'diagnosis-ai' });
    await runJob();
    expect(await states(user.userId)).toEqual(['READY']);
    const { PRIVACY_EXPORT_RETENTION } = await import('../../contracts/application.js');
    const actor = { type: 'system' as const, id: systemActorId('retention-expiry', SYSTEM_ACTORS) };
    const expire = (asOf: Date) =>
      unit(() =>
        db().transaction((tx) =>
          PRIVACY_EXPORT_RETENTION.expire(tx, {
            actor,
            asOf,
            cutoff: new Date(asOf.getTime() - 7 * 24 * HOUR),
            batchSize: 100,
          }),
        ),
      );
    expect((await expire(new Date(T0.getTime() + 6 * 24 * HOUR))).deleted).toBe(0);
    expect((await expire(new Date(T0.getTime() + 8 * 24 * HOUR))).deleted).toBeGreaterThanOrEqual(
      1,
    );
    expect(await states(user.userId)).toEqual(['EXPIRED']);
    await expect(
      unit(() =>
        db().transaction((tx) =>
          PRIVACY_EXPORT_RETENTION.expire(tx, {
            actor: { type: 'user', id: user.userId },
            asOf: now,
            cutoff: now,
            batchSize: 1,
          }),
        ),
      ),
    ).rejects.toThrow(TypeError);
    const cleanup = await unit(() =>
      worker().runExportObjectCleanupPass({
        actor: {
          type: 'system',
          id: systemActorId('customer-identity.export-cleanup', SYSTEM_ACTORS),
        },
        batchSize: 50,
      }),
    );
    expect(cleanup.deleted).toBeGreaterThanOrEqual(1);
    expect(await storage.exists(id, 'bundle.zip', CONTEXT)).toBe(false);
    await expect(h().app.queries.issueExportDownloadLink(user.userId)).rejects.toMatchObject({
      code: 'IDENTITY_EXPORT_NOT_FOUND',
    });
  });

  test('a closed account holder can still ask for a copy; the database guard refuses a forbidden move and a delete', async () => {
    now = T0;
    const closed = await userAt(h(), 'CLOSED');
    const made = valueOf(await request(closed.userId));
    const attempt = (text: string) =>
      db()
        .transaction((tx) => tx.query(text, [made.data.export_id]))
        .then(
          () => 'accepted',
          () => 'refused',
        );
    expect(
      await attempt(
        "UPDATE identity.export_requests SET state = 'READY', ready_at = now(), bundle_bytes = 5 WHERE id = $1",
      ),
    ).toBe('refused');
    expect(await attempt('DELETE FROM identity.export_requests WHERE id = $1')).toBe('refused');
    expect(
      await attempt(
        'UPDATE identity.export_requests SET user_id = gen_random_uuid() WHERE id = $1',
      ),
    ).toBe('refused');
  });
});
