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
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { EVENT_DISPATCH_JOB, type EventJob } from '@fixora/platform-queues';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createConsumerRouter } from './consumers.js';
import { ENGAGEMENT_DELIVERY_SETTINGS } from './engagement-composition.js';

/**
 * FIX-ID-006 Part C end to end across the three domains (plan C2, C3, C10; founder round 15): a
 * request publishes `PRIVACY_EXPORT_REQUESTED`; the Home and Diagnosis consumers (through the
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
  const router = () =>
    createConsumerRouter({
      database: db(),
      contracts,
      consumers: [
        createHomeExportConsumer(section),
        createDiagnosisExportConsumer(section),
        // FIX-ENG-004 D-11: Engagement's section (Identity's expected-section list names it)
        createEngagementWorker({
          database: db(),
          logger,
          outbox,
          jobs: ENGAGEMENT_DELIVERY_SETTINGS.jobs,
          retry: ENGAGEMENT_DELIVERY_SETTINGS.retry,
        }).privacyExportConsumer(section),
      ],
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: 5_000,
    });
  const deliverRequested = async (): Promise<number> => {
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
    const r = router();
    for (const row of rows) {
      const job: EventJob = {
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
      };
      await r.process(job);
      // a second delivery is a no-op (the runner's duplicate check)
      await r.process({ ...job, attempt: 2 });
    }
    return rows.length;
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
    database = createDatabase({ config: { DATABASE_URL: new SecretValue(databaseUrl()) }, logger });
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
});
