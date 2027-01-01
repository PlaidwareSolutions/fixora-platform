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
  const runtimeOptions = {
    storage,
    storageTimeoutMs: 5_000,
    downloadLinkSeconds: 300,
    failAfterMs: 24 * HOUR,
    readyWindowMs: 7 * 24 * HOUR,
  };
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const worker = (failAfterMs?: number, storageOverride?: typeof storage) =>
    createCustomerIdentityWorker({
      database: db(),
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
      accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
      clock: () => now,
      privacyExport: {
        ...runtimeOptions,
        ...(failAfterMs === undefined ? {} : { failAfterMs }),
        ...(storageOverride === undefined ? {} : { storage: storageOverride }),
      },
      privacyExportJob: { intervalMs: 3_600_000, runBoundMs: 60_000 },
    });
  const unit = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID() }, work);
  const runJob = (failAfterMs?: number, storageOverride?: typeof storage) => {
    const job = worker(failAfterMs, storageOverride).privacyExportPreparationJob;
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
  /** FIX-PROD-005 plan section 17: what the person booked. */
  const writeBookingSections = async (exportId: string): Promise<void> => {
    for (const section of ['marketplace-fulfillment', 'service-execution']) {
      await writeSection(exportId, section, { section });
    }
  };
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
      voiceInputWordingVersion: 'voice-input-test-1',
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
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantConsent(tx, {
          actor: as(user.userId),
          consentType: 'voice_input',
          body: { policy_or_terms_version: 'voice-input-test-1' },
        }),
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
    await writeSection(id, 'engagement', { section: 'engagement' });
    await writeBookingSections(id);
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
      'engagement.json',
      'marketplace-fulfillment.json',
      'service-execution.json',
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
    // the requester's own account records (HIGH review): profile, preferences and provider references
    const own = JSON.parse(new TextDecoder().decode(files[1]?.bytes)) as {
      profile: { created_at: string } | null;
      communication_preferences: unknown[];
      auth_identity_references: { provider: string; subject: string }[];
    };
    expect(own.profile).not.toBeNull();
    expect(Array.isArray(own.communication_preferences)).toBe(true);
    expect(own.auth_identity_references).toHaveLength(1);
    expect(own.auth_identity_references[0]?.provider).toBe('test-provider');
    expect(identitySection.consents.map((c) => c.consent_type)).toEqual([
      'marketing',
      // FIX-ID-010: the copy holds the voice input consent like any other
      'voice_input',
    ]);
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
    // inside the failure setting it only waits
    now = new Date(T0.getTime() + 2 * HOUR);
    await runJob();
    expect(await states(user.userId)).toEqual(['PREPARING']);
    now = new Date(T0.getTime() + 100 * HOUR);
    await runJob();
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
    await writeSection(id, 'engagement', { section: 'engagement' });
    await writeBookingSections(id);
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
    // the overdue reading is the time the oldest request became due (its ready_at plus the window),
    // not its ready_at: a window one day shorter moves the answer one day earlier
    const late = new Date(T0.getTime() + 8 * 24 * HOUR);
    const dueAt = (days: number) =>
      unit(() =>
        db().transaction((tx) =>
          PRIVACY_EXPORT_RETENTION.oldestOverdue(tx, {
            asOf: late,
            cutoff: new Date(late.getTime() - days * 24 * HOUR),
          }),
        ),
      );
    const [dueSeven, dueSix] = [await dueAt(7), await dueAt(6)];
    if (dueSeven === null || dueSix === null) throw new Error('an overdue export was expected');
    expect(dueSeven.getTime() - dueSix.getTime()).toBe(24 * HOUR);
    expect(dueSeven.getTime()).toBeLessThanOrEqual(T0.getTime() + 7 * 24 * HOUR);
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

  test('security review: the export runtime needs an explicit download-link lifetime (at most 600 seconds) and failure setting, never a store-cap fallback', () => {
    const make = (privacyExport: Record<string, unknown>) =>
      createCustomerIdentityWorker({
        database: db(),
        logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
        telemetry: NOOP_TELEMETRY,
        outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
        accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
        privacyExport: privacyExport as never,
      });
    expect(() => make({ storage, storageTimeoutMs: 5_000, failAfterMs: HOUR })).toThrow(TypeError);
    expect(() => make({ storage, storageTimeoutMs: 5_000, downloadLinkSeconds: 300 })).toThrow(
      TypeError,
    );
    expect(() => make({ ...runtimeOptions, downloadLinkSeconds: 601 })).toThrow(TypeError);
    expect(() => make({ ...runtimeOptions, downloadLinkSeconds: 0 })).toThrow(TypeError);
    expect(() => make({ ...runtimeOptions, failAfterMs: 0 })).toThrow(TypeError);
    expect(() => make({ ...runtimeOptions, downloadLinkSeconds: 600 })).not.toThrow();
  });

  const erase = async (userId: string) => {
    // the erasure operation of the hard-delete path
    const { eraseUserPersonalData } = await import('./erase-user.js');
    const { createCommandRuntime } = await import('./command-support.js');
    const { IDENTITY_STORE } = await import('./store.js');
    const runtime = createCommandRuntime({
      store: IDENTITY_STORE,
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
      clock: () => now,
    });
    return unit(() =>
      db().transaction((tx) =>
        eraseUserPersonalData(runtime, tx, {
          actor: {
            type: 'system',
            id: systemActorId('customer-identity.hard-delete', SYSTEM_ACTORS),
          },
          userId,
        }),
      ),
    );
  };
  const cleanup = () =>
    unit(() =>
      worker().runExportObjectCleanupPass({
        actor: {
          type: 'system',
          id: systemActorId('customer-identity.export-cleanup', SYSTEM_ACTORS),
        },
        batchSize: 50,
      }),
    );

  test('security review, layer (b): erasing the user marks every open export FAILED in the erase transaction; the cleanup pass removes what was written and the job never builds it', async () => {
    now = T0;
    const user = await userAt(h(), 'CLOSED');
    const id = valueOf(await request(user.userId)).data.export_id;
    await writeSection(id, 'home-intelligence', { section: 'home-intelligence' });
    await erase(user.userId);
    expect(await states(user.userId)).toEqual(['FAILED']);
    await writeSection(id, 'diagnosis-ai', { section: 'diagnosis-ai' });
    await writeSection(id, 'engagement', { section: 'engagement' });
    await writeBookingSections(id);
    await runJob();
    expect(await storage.exists(id, 'bundle.zip', CONTEXT)).toBe(false);
    expect((await cleanup()).deleted).toBeGreaterThanOrEqual(1);
    expect(await storage.exists(id, 'home-intelligence.json', CONTEXT)).toBe(false);
    expect(await storage.exists(id, 'diagnosis-ai.json', CONTEXT)).toBe(false);
  });

  test('security review, layer (a): the job itself refuses to assemble for an erased user (open request, erasure outside the command), deletes what exists and publishes nothing', async () => {
    now = T0;
    const user = await userAt(h(), 'CLOSED');
    const id = valueOf(await request(user.userId)).data.export_id;
    await writeSection(id, 'home-intelligence', { section: 'home-intelligence' });
    await writeSection(id, 'diagnosis-ai', { section: 'diagnosis-ai' });
    await writeSection(id, 'engagement', { section: 'engagement' });
    await writeBookingSections(id);
    // erased without the command's layer (b): the repository erase leaves the request open
    await db().transaction(async (tx) => {
      const { userAccountRepository } =
        await import('../../infrastructure/repositories/user-account-repository.js');
      await userAccountRepository.erasePersonalData(tx, user.userId);
    });
    expect(await states(user.userId)).toEqual(['REQUESTED']);
    await runJob();
    expect(await states(user.userId)).toEqual(['FAILED']);
    expect(await storage.exists(id, 'bundle.zip', CONTEXT)).toBe(false);
    expect(await storage.exists(id, 'home-intelligence.json', CONTEXT)).toBe(false);
    const events = await readOutboxEvents(db(), { aggregateId: id });
    expect(events.map((e) => e.event_type)).toEqual([
      'fixora.customer_identity.privacy_export_requested',
    ]);
  });

  test('security review, layer (c): a READY export of an erased user has its objects deleted by the cleanup pass, and the link is gone', async () => {
    now = T0;
    const user = await userAt(h(), 'CLOSED');
    const id = valueOf(await request(user.userId)).data.export_id;
    await writeSection(id, 'home-intelligence', { section: 'home-intelligence' });
    await writeSection(id, 'diagnosis-ai', { section: 'diagnosis-ai' });
    await writeSection(id, 'engagement', { section: 'engagement' });
    await writeBookingSections(id);
    await runJob();
    expect(await states(user.userId)).toEqual(['READY']);
    expect(await storage.exists(id, 'bundle.zip', CONTEXT)).toBe(true);
    await erase(user.userId);
    expect(await states(user.userId)).toEqual(['READY']); // not terminal-failed: only the objects go
    expect((await cleanup()).deleted).toBeGreaterThanOrEqual(1);
    expect(await storage.exists(id, 'bundle.zip', CONTEXT)).toBe(false);
    expect(await storage.exists(id, 'customer-identity.json', CONTEXT)).toBe(false);
    await expect(h().app.queries.issueExportDownloadLink(user.userId)).rejects.toMatchObject({
      code: 'IDENTITY_EXPORT_NOT_FOUND',
    });
  });

  test('HIGH review: a store that always throws, or a section that vanishes between the check and the read, cannot keep a request open past the failure setting', async () => {
    now = T0;
    const throwing: typeof storage = {
      ...storage,
      write: () => Promise.reject(new Error('store down')),
    };
    const vanishing: typeof storage = {
      ...storage,
      exists: () => Promise.resolve(true),
      read: () => Promise.resolve(undefined),
    };
    for (const [broken, inside] of [
      [throwing, 'PREPARING'],
      [vanishing, 'PREPARING'],
    ] as const) {
      const user = await userAt(h(), 'ACTIVE');
      valueOf(await request(user.userId));
      now = new Date(T0.getTime() + HOUR);
      await runJob(undefined, broken);
      expect(await states(user.userId)).toEqual([inside]); // inside the setting it only retries
      now = new Date(T0.getTime() + 100 * HOUR);
      await runJob(undefined, broken);
      expect(await states(user.userId)).toEqual(['FAILED']);
      now = T0;
    }
  });

  test('HIGH review: the bundle size is that of the STORED object, and the READY window is enforced at download whatever the retention job has done', async () => {
    now = T0;
    const user = await userAt(h(), 'ACTIVE');
    const id = valueOf(await request(user.userId)).data.export_id;
    // an object already stored under the key (a retried writer): its size is the truth
    await storage.write(
      id,
      'bundle.zip',
      { bytes: new Uint8Array([1, 2, 3, 4, 5]), contentType: 'application/zip' },
      CONTEXT,
    );
    await writeSection(id, 'home-intelligence', { section: 'home-intelligence' });
    await writeSection(id, 'diagnosis-ai', { section: 'diagnosis-ai' });
    await writeSection(id, 'engagement', { section: 'engagement' });
    await writeBookingSections(id);
    await runJob();
    const [row] = (
      await db().transaction((tx) =>
        tx.query<{ bundle_bytes: string }>(
          'SELECT bundle_bytes FROM identity.export_requests WHERE id = $1',
          [id],
        ),
      )
    ).rows;
    expect(Number(row?.bundle_bytes)).toBe(5);
    expect((await unit(() => h().app.queries.issueExportDownloadLink(user.userId))).export_id).toBe(
      id,
    );
    now = new Date(T0.getTime() + 7 * 24 * HOUR + 1000);
    await expect(h().app.queries.issueExportDownloadLink(user.userId)).rejects.toMatchObject({
      code: 'IDENTITY_EXPORT_NOT_FOUND',
    });
    now = T0;
  });

  test('HIGH review: the cleanup pass re-sweeps within its window, so a section written after the cleanup is removed; the migration freezes ready_at and bundle_bytes', async () => {
    now = T0;
    const user = await userAt(h(), 'CLOSED');
    const id = valueOf(await request(user.userId)).data.export_id;
    await erase(user.userId);
    expect((await cleanup()).deleted).toBeGreaterThanOrEqual(1);
    // a consumer redelivered after the cleanup writes its section late
    await writeSection(id, 'home-intelligence', { section: 'home-intelligence' });
    expect(await storage.exists(id, 'home-intelligence.json', CONTEXT)).toBe(true);
    await cleanup();
    expect(await storage.exists(id, 'home-intelligence.json', CONTEXT)).toBe(false);
    // past the window it is no longer visited (the lifecycle rule is the backstop)
    now = new Date(T0.getTime() + 31 * 24 * HOUR);
    await writeSection(id, 'diagnosis-ai', { section: 'diagnosis-ai' });
    await writeSection(id, 'engagement', { section: 'engagement' });
    await writeBookingSections(id);
    await cleanup();
    expect(await storage.exists(id, 'diagnosis-ai.json', CONTEXT)).toBe(true);
    now = T0;
    // the frozen instants
    const ready = await userAt(h(), 'ACTIVE');
    const readyId = valueOf(await request(ready.userId)).data.export_id;
    await writeSection(readyId, 'home-intelligence', { section: 'home-intelligence' });
    await writeSection(readyId, 'diagnosis-ai', { section: 'diagnosis-ai' });
    await writeSection(readyId, 'engagement', { section: 'engagement' });
    await writeBookingSections(readyId);
    await runJob();
    const attempt = (text: string) =>
      db()
        .transaction((tx) => tx.query(text, [readyId]))
        .then(
          () => 'accepted',
          () => 'refused',
        );
    expect(
      await attempt(
        "UPDATE identity.export_requests SET ready_at = now() - interval '9 days' WHERE id = $1",
      ),
    ).toBe('refused');
    expect(
      await attempt('UPDATE identity.export_requests SET bundle_bytes = 99 WHERE id = $1'),
    ).toBe('refused');
  });

  test('review of the activation: a batch full of already cleaned requests never keeps a new one waiting', async () => {
    now = T0;
    const pass = (batchSize: number) =>
      unit(() =>
        worker().runExportObjectCleanupPass({
          actor: {
            type: 'system',
            id: systemActorId('customer-identity.export-cleanup', SYSTEM_ACTORS),
          },
          batchSize,
        }),
      );
    // three erased users' requests, cleaned: for 30 days each is re-visited by every pass
    for (let index = 0; index < 3; index += 1) {
      const cleaned = await userAt(h(), 'CLOSED');
      await request(cleaned.userId);
      await erase(cleaned.userId);
    }
    await pass(500);
    // a newer request of another erased user, with a section already written
    const late = await userAt(h(), 'CLOSED');
    const lateId = valueOf(await request(late.userId)).data.export_id;
    await writeSection(lateId, 'home-intelligence', { section: 'home-intelligence' });
    await erase(late.userId);
    expect(await storage.exists(lateId, 'home-intelligence.json', CONTEXT)).toBe(true);
    // a batch smaller than the number of re-visited requests still reaches it first
    const summary = await pass(3);
    expect(summary.examined).toBe(3);
    expect(await storage.exists(lateId, 'home-intelligence.json', CONTEXT)).toBe(false);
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
