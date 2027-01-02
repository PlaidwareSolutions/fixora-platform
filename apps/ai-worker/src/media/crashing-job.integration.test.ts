import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import type { EventEnvelope } from '@fixora/event-types';
import {
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '@fixora/domain-diagnosis-ai/application';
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
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import {
  type EventQueuePublisher,
  type QueueConnection,
  createBullmqEventPublisher,
  createQueueConnection,
  queuePrefix,
} from '@fixora/platform-queues';
import { type TestHostedProcess, createTestHostedProcess } from '@fixora/platform-queues/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type StubTools, createStubTools } from '../test-support/stub-ffmpeg.js';

/**
 * The stall limit of `docs/implementation/queue-stall-limit-plan.md` in the real `fixora-ai-worker`
 * with media processing on: a process of its built entry point, started again after each end as the
 * host does. A media job that ends the process each time is set aside while the process still has
 * restarts left: its record and its asset say so, and the other jobs of the queue are done. The
 * media tools are the stand-ins; no job here reaches a store or a provider.
 *
 * Needs `pnpm build` first, `DATABASE_URL` and `REDIS_URL`; fails closed without them.
 */
const ENTRY = fileURLToPath(new URL('../../dist/main.js', import.meta.url));
const LIMITS = {
  allowedContentTypes: ['video/mp4'],
  maxSizeBytes: 10_000,
  maxAssetsPerCase: 5,
  maxDurationSeconds: 60,
};

function required(name: 'DATABASE_URL' | 'REDIS_URL'): string {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new Error(`${name} must be set; the crashing media job suite fails closed without it`);
  }
  return raw;
}

function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error('expected a value');
  return value;
}

async function until(what: string, check: () => Promise<boolean>, ms = 120_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const logger = createLogger({
  identity: {
    service_name: 'fixora-ai-worker',
    service_version: 'test',
    environment: 'development',
  },
  sink: createMemorySink(),
});

describe('a media job that ends its process, in the real AI worker', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let connection: QueueConnection | undefined;
  let publisher: EventQueuePublisher | undefined;
  let tools: StubTools | undefined;
  let worker: TestHostedProcess | undefined;

  beforeAll(async () => {
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
      lockWaitMs: 'none',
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
    publisher = createBullmqEventPublisher({ connection, environment: 'development', logger });
    tools = createStubTools();
    worker = createTestHostedProcess({
      entry: ENTRY,
      env: {
        PATH: process.env.PATH,
        APP_ENV: 'development',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-ai-worker',
        SERVICE_VERSION: 'crashing',
        DATABASE_URL: required('DATABASE_URL'),
        REDIS_URL: required('REDIS_URL'),
        DIAGNOSIS_AI_PROVIDER: 'none',
        DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: LIMITS.allowedContentTypes.join(','),
        DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: String(LIMITS.maxSizeBytes),
        DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: String(LIMITS.maxAssetsPerCase),
        DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS: String(LIMITS.maxDurationSeconds),
        R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
        R2_BUCKET: 'fixora-development-private',
        R2_ACCESS_KEY: 'test-access-key',
        R2_SECRET_KEY: 'test-secret-key',
        STORAGE_SIGNED_URL_TTL_SECONDS: '900',
        DIAGNOSIS_PROCESSING: 'on',
        DIAGNOSIS_PROCESSING_CONCURRENCY: '1',
        DIAGNOSIS_PROCESSING_MAX_ATTEMPTS: '10',
        DIAGNOSIS_PROCESSING_BACKOFF_BASE_MS: '200',
        DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS: '1000',
        // the shortest allowed: the lock lasts ten seconds, twice the time limit
        DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS: '5000',
        DIAGNOSIS_PROCESSING_JOB_RETENTION_MS: '600000',
        DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS: '1000',
        DIAGNOSIS_PROCESSING_READ_LINK_SECONDS: '600',
        DIAGNOSIS_PROCESSING_FRAME_COUNT: '8',
        DIAGNOSIS_PROCESSING_FRAME_MAX_EDGE_PIXELS: '1280',
        DIAGNOSIS_PROCESSING_MAX_VIDEO_LONG_EDGE: '1920',
        DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE: '1080',
        DIAGNOSIS_PROCESSING_VIDEO_CODECS: 'h264,hevc',
        DIAGNOSIS_PROCESSING_AUDIO_CODECS: 'aac,opus',
        DIAGNOSIS_PROCESSING_MAX_IMAGE_PIXELS: '100000000',
        DIAGNOSIS_PROCESSING_MAX_DERIVED_BYTES: '8388608',
        DIAGNOSIS_PROCESSING_TOOL_DIR: tools.dir,
      },
      running: 'fixora-ai-worker started (media processing)',
      stalledIntervalMs: 300,
      // At start the worker runs its media tools about ten times within ONE step's time, which is a
      // second here and three minutes in an environment. On a busy computer a second is too short:
      // the worker refuses to start, and that end has nothing to do with a job.
      change: {
        file: '/apps/ai-worker/dist/processing.js',
        places: [
          ['timeoutMs: processing.pipeline.stepTimeoutMs', 'timeoutMs: 60_000'],
          ['AbortSignal.timeout(processing.pipeline.stepTimeoutMs)', 'AbortSignal.timeout(60_000)'],
        ],
      },
    });
  }, 180_000);

  afterAll(async () => {
    try {
      await worker?.close();
      tools?.remove();
      await publisher?.close();
      await connection?.close();
    } finally {
      try {
        await admin?.tearDown();
      } finally {
        await database?.close();
      }
    }
  });

  const db = (): Database => must(database);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );

  /** A case with one confirmed video, or a submitted case without media; its event goes to the queue. */
  async function dispatch(kind: 'video' | 'case') {
    const store = createMemoryObjectStore({ ttlSeconds: 900 });
    const consent = createStaticMediaConsent();
    const diagnosis = createDiagnosisApplication({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({
        contracts: loadEventContracts({ repositoryRoot: must(findRepositoryRoot(process.cwd())) }),
      }),
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: LIMITS,
      },
      consent,
      safety: createStaticSafetyPolicy(),
      objectStore: store,
    });
    const userId = randomUUID();
    const actor = { type: 'user', userId } as const;
    consent.grant(userId, { mediaCapture: true, audioNarration: true });
    const propertyContext = {
      propertyId: randomUUID(),
      householdId: randomUUID(),
      version: 1,
      scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
      archived: false,
      hasEquipment: () => Promise.resolve(true),
    };
    const created = await inTx((tx) =>
      diagnosis.commands.createDiagnosticCase(tx, { actor, body: {}, propertyContext }),
    );
    const caseId = created.data.diagnostic_case_id;
    let assetId = '';
    if (kind === 'video') {
      const asked = await inTx((tx) =>
        diagnosis.commands.requestMediaUpload(tx, {
          actor,
          operationId: randomUUID(),
          caseId,
          body: { content_type: 'video/mp4', size_bytes: 1000, purpose: 'diagnostic_original' },
          propertyContext,
        }),
      );
      assetId = asked.data.asset_id;
      store.put(`diagnostics/${caseId}/original/${assetId}`, {
        contentType: 'video/mp4',
        sizeBytes: 1000,
      });
      await inTx((tx) =>
        diagnosis.commands.confirmMediaUpload(tx, {
          actor,
          operationId: randomUUID(),
          caseId,
          assetId,
        }),
      );
    } else {
      await inTx((tx) =>
        diagnosis.commands.submitDiagnosticCase(tx, {
          actor,
          operationId: randomUUID(),
          caseId,
          body: { expected_version: created.data.version },
          propertyContext,
        }),
      );
    }
    const type = kind === 'video' ? 'media_uploaded' : 'diagnostic_case_submitted';
    const row = must(
      (await readOutboxEvents(db(), { aggregateId: caseId })).find((r) =>
        r.event_type.endsWith(type),
      ),
    );
    await must(publisher).publish({
      event_id: row.id,
      event_type: row.event_type,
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
    } as unknown as EventEnvelope);
    return { eventId: row.id, caseId, assetId };
  }

  const one = async <T>(sql: string, id: string): Promise<T | undefined> =>
    (await db().transaction((tx) => tx.query(sql, [id]))).rows[0] as T | undefined;
  const failure = (eventId: string) =>
    one<{ job_type: string; status: string; last_error_code: string }>(
      'SELECT job_type, status, last_error_code FROM platform.job_failures WHERE job_id = $1',
      eventId,
    );
  const assetStatus = async (assetId: string) =>
    (
      await one<{ processing_status: string }>(
        'SELECT processing_status FROM diagnosis.media_assets WHERE id = $1',
        assetId,
      )
    )?.processing_status;
  const reviewed = (caseId: string) => async (): Promise<boolean> =>
    (
      await one<{ status: string }>(
        'SELECT status FROM diagnosis.diagnostic_cases WHERE id = $1',
        caseId,
      )
    )?.status === 'REVIEW_REQUIRED';
  const stalls = async (eventId: string): Promise<number> =>
    Number(
      (await must(connection).client.hget(
        `${queuePrefix('development')}:ai-media:${eventId}`,
        'stc',
      )) ?? 0,
    );

  test('it is recorded after four ends, its asset is failed, and the other jobs go on, a slow one too', async () => {
    const host = must(worker);
    const crashing = await dispatch('video');
    host.plant({ crash: [crashing.eventId] });
    await host.start();
    await until('the first end', () => Promise.resolve(host.ends === 1));
    const slow = await dispatch('case');
    const other = await dispatch('case');
    // four of the five seconds a job may take
    host.plant({ crash: [crashing.eventId], hold: { [slow.eventId]: 4_000 } });
    await until('the slow job', reviewed(slow.caseId));
    await until('the other job', reviewed(other.caseId));
    // they did not wait for the crashing one to be given up
    expect(await failure(crashing.eventId)).toBeUndefined();

    await until('the record', async () => (await failure(crashing.eventId)) !== undefined);
    expect(host.ends).toBe(4);
    expect(host.givenUp).toBe(false);
    expect(await failure(crashing.eventId)).toMatchObject({
      job_type: 'ai-media:ValidateMedia',
      status: 'open',
      last_error_code: 'EVENT_JOB_STALLED',
    });
    await until('the asset', async () => (await assetStatus(crashing.assetId)) === 'FAILED');

    const later = await dispatch('case');
    await until('a later job', reviewed(later.caseId));
    for (const { eventId } of [slow, other, later]) {
      expect(await stalls(eventId)).toBe(0);
      expect(await failure(eventId)).toBeUndefined();
    }
    expect(await host.stop()).toBe(0);
    expect(host.ends).toBe(4);
  }, 240_000);

  test('a process that ends while the record is being written loses neither the record nor the end of the asset', async () => {
    const host = must(worker);
    const crashing = await dispatch('video');
    host.plant({ crash: [crashing.eventId], record: { [crashing.eventId]: 60_000 } });
    await host.start();
    await until('the fourth stall', async () => (await stalls(crashing.eventId)) === 4);
    await host.kill();
    expect(await failure(crashing.eventId)).toBeUndefined();

    host.plant({ crash: [crashing.eventId] });
    const before = host.ends;
    await host.start();
    await until('the record', async () => (await failure(crashing.eventId)) !== undefined);
    expect(await failure(crashing.eventId)).toMatchObject({
      job_type: 'ai-media:ValidateMedia',
      status: 'open',
      last_error_code: 'EVENT_JOB_STALLED',
    });
    await until('the asset', async () => (await assetStatus(crashing.assetId)) === 'FAILED');
    expect(host.ends).toBe(before);
    expect(await host.stop()).toBe(0);
  }, 240_000);
});
