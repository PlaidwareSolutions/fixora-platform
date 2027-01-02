import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { EventEnvelope } from '@fixora/event-types';
import {
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '@fixora/domain-diagnosis-ai/application';
import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createOutbox } from '@fixora/platform-outbox';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import {
  type QueueConnection,
  createBullmqEventPublisher,
  createQueueConnection,
  redisSection,
} from '@fixora/platform-queues';
import { type TestQueueHarness, createTestQueueHarness } from '@fixora/platform-queues/testing';
import { createR2ObjectStore } from '@fixora/platform-storage';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startAiWorker } from '../bootstrap.js';
import { composeMediaFromConfiguration } from '../processing.js';
import {
  type LocalObjectStore,
  startLocalObjectStore,
} from '../test-support/local-object-store.js';
import { heifHeader } from '../test-support/photo-headers.js';
import { REAL_FFMPEG, TOOL_DIR, makeTestMedia } from '../test-support/test-media.js';

/**
 * FIX-DIAG-009 acceptance criterion 1 and 5, end to end in one process: the real bootstrap switched
 * on by configuration alone (`DIAGNOSIS_PROCESSING=on`, the composer `main.ts` passes), the real R2
 * adapter against a loopback bucket, the real FFmpeg, the real BullMQ publisher (which routes both
 * events to `ai-media`) and PostgreSQL. A case submitted while no safety policy is active, with one
 * synthetic H.264 video, reaches `REVIEW_REQUIRED` with its video `PROCESSED`, its frames and audio
 * in the private bucket, and no staff call. Skipped where FFmpeg is not on `PATH` (plan H-1).
 */
function required(name: 'DATABASE_URL' | 'REDIS_URL'): string {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new Error(`${name} must be set; the real-adapter suite fails closed without it`);
  }
  const outcome =
    name === 'DATABASE_URL'
      ? databaseSection.fields.DATABASE_URL.spec.parse(raw)
      : redisSection.fields.REDIS_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`${name} ${outcome.reason}`);
  return raw;
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}

async function until(check: () => Promise<boolean>, ms = 60_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const BUCKET = 'fixora-development-private';
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const TYPES = 'image/jpeg,image/png,image/heic,video/mp4,video/quicktime';

describe.skipIf(!REAL_FFMPEG)(
  'FIX-DIAG-009: a case reaches a person through the real adapters',
  () => {
    let database: Database | undefined;
    let admin: DatabaseTestAdmin | undefined;
    let connection: QueueConnection | undefined;
    let harness: TestQueueHarness | undefined;
    let bucket: LocalObjectStore | undefined;
    let workRoot = '';
    const identity = {
      service_name: 'fixora-ai-worker',
      service_version: 'test',
      environment: 'development',
    } as const;
    const logger = createLogger({ identity, sink: createMemorySink() });
    const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
    const contracts = loadEventContracts({
      repositoryRoot: must(findRepositoryRoot(process.cwd())),
    });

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
        run: `diag009-${randomUUID().slice(0, 8)}`,
      });
      bucket = await startLocalObjectStore(BUCKET);
      workRoot = await mkdtemp(join(tmpdir(), 'fixora-real-adapters-'));
    }, 120_000);

    afterAll(async () => {
      try {
        await harness?.close();
        await connection?.close();
        await bucket?.close();
        await rm(workRoot, { recursive: true, force: true });
      } finally {
        try {
          await admin?.tearDown();
        } finally {
          await database?.close();
        }
      }
    });

    test('switched on by configuration: the video is checked and prepared, and the case routes itself to review', async () => {
      const db = must(database);
      const local = must(bucket);
      const video = must(makeTestMedia()).video;
      // the API's side: the same private store over the same (loopback) bucket
      const store = createR2ObjectStore({
        settings: {
          accountId: ACCOUNT,
          bucket: BUCKET,
          accessKeyId: new SecretValue('test-access-key'),
          secretAccessKey: new SecretValue('test-secret-key'),
          signedUrlTtlSeconds: 900,
        },
        endpoint: local.endpoint,
      });
      const consent = createStaticMediaConsent();
      const safety = createStaticSafetyPolicy();
      const api = createDiagnosisApplication({
        database: db,
        logger,
        telemetry,
        outbox: createOutbox({ contracts }),
        governance: {
          settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
          mediaLimits: {
            allowedContentTypes: TYPES.split(','),
            maxSizeBytes: 524_288_000,
            maxAssetsPerCase: 13,
            maxDurationSeconds: 60,
          },
        },
        consent,
        safety,
        objectStore: store,
      });
      const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
        runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
          db.transaction(work),
        );

      // the homeowner: a case, one synthetic video uploaded to the private bucket, submitted while
      // no safety policy is active (Staging today: every case is held for a person)
      const userId = randomUUID();
      consent.grant(userId, { mediaCapture: true, audioNarration: true });
      const context = {
        propertyId: randomUUID(),
        householdId: randomUUID(),
        version: 1,
        scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
        archived: false,
        hasEquipment: () => Promise.resolve(true),
      };
      const actor = { type: 'user', userId } as const;
      safety.script({
        policyName: 'diagnosis.safety-check',
        policyVersion: 'v1',
        outcome: 'allow',
        reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
      });
      const created = await inTx((tx) =>
        api.commands.createDiagnosticCase(tx, { actor, body: {}, propertyContext: context }),
      );
      const caseId = created.data.diagnostic_case_id;
      const asked = await inTx((tx) =>
        api.commands.requestMediaUpload(tx, {
          propertyContext: context,
          actor,
          operationId: randomUUID(),
          caseId,
          body: {
            content_type: 'video/mp4',
            size_bytes: video.byteLength,
            purpose: 'diagnostic_original',
          },
        }),
      );
      const assetId = asked.data.asset_id;
      local.put(`diagnostics/${caseId}/original/${assetId}`, video, 'video/mp4');
      await inTx((tx) =>
        api.commands.confirmMediaUpload(tx, { actor, operationId: randomUUID(), caseId, assetId }),
      );
      // review M4: an iPhone photo, HEIC, kept as uploaded (its container signature, built byte-wise)
      const heic = Buffer.concat([heifHeader('heic', ['mif1', 'heic']), Buffer.alloc(2_000, 7)]);
      const photo = await inTx((tx) =>
        api.commands.requestMediaUpload(tx, {
          propertyContext: context,
          actor,
          operationId: randomUUID(),
          caseId,
          body: {
            content_type: 'image/heic',
            size_bytes: heic.byteLength,
            purpose: 'diagnostic_original',
          },
        }),
      );
      const photoId = photo.data.asset_id;
      // review m-G: the same HEIF body declared as a JPEG is refused, not kept as uploaded
      const posing = await inTx((tx) =>
        api.commands.requestMediaUpload(tx, {
          propertyContext: context,
          actor,
          operationId: randomUUID(),
          caseId,
          body: {
            content_type: 'image/jpeg',
            size_bytes: heic.byteLength,
            purpose: 'diagnostic_original',
          },
        }),
      );
      const posingId = posing.data.asset_id;
      local.put(`diagnostics/${caseId}/original/${posingId}`, heic, 'image/jpeg');
      await inTx((tx) =>
        api.commands.confirmMediaUpload(tx, {
          actor,
          operationId: randomUUID(),
          caseId,
          assetId: posingId,
        }),
      );
      local.put(`diagnostics/${caseId}/original/${photoId}`, heic, 'image/heic');
      await inTx((tx) =>
        api.commands.confirmMediaUpload(tx, {
          actor,
          operationId: randomUUID(),
          caseId,
          assetId: photoId,
        }),
      );
      safety.scriptNoActivePolicy();
      const version = must(
        (
          await db.transaction((tx) =>
            tx.query<{ version: number }>(
              'SELECT version FROM diagnosis.diagnostic_cases WHERE id = $1',
              [caseId],
            ),
          )
        ).rows[0],
      ).version;
      await inTx((tx) =>
        api.commands.submitDiagnosticCase(tx, {
          actor,
          operationId: randomUUID(),
          caseId,
          body: { expected_version: version },
          propertyContext: context,
        }),
      );

      // the AI worker, switched on by its variables only (as on Staging after the seal and the apply)
      const controller = new AbortController();
      const memory = createMemorySink();
      let started = false;
      const running = startAiWorker({
        source: {
          APP_ENV: 'development',
          NODE_ENV: 'test',
          SERVICE_NAME: 'fixora-ai-worker',
          SERVICE_VERSION: 'test',
          DATABASE_URL: required('DATABASE_URL'),
          REDIS_URL: required('REDIS_URL'),
          DIAGNOSIS_AI_PROVIDER: 'none',
          DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: TYPES,
          DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: '524288000',
          DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: '13',
          DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS: '60',
          R2_ACCOUNT_ID: ACCOUNT,
          R2_BUCKET: BUCKET,
          R2_ACCESS_KEY: 'test-access-key',
          R2_SECRET_KEY: 'test-secret-key',
          STORAGE_SIGNED_URL_TTL_SECONDS: '900',
          DIAGNOSIS_PROCESSING: 'on',
          DIAGNOSIS_PROCESSING_CONCURRENCY: '1',
          DIAGNOSIS_PROCESSING_MAX_ATTEMPTS: '30',
          DIAGNOSIS_PROCESSING_BACKOFF_BASE_MS: '200',
          DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS: '1000',
          DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS: '150000',
          DIAGNOSIS_PROCESSING_JOB_RETENTION_MS: '600000',
          DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS: '30000',
          DIAGNOSIS_PROCESSING_READ_LINK_SECONDS: '600',
          DIAGNOSIS_PROCESSING_FRAME_COUNT: '8',
          DIAGNOSIS_PROCESSING_FRAME_MAX_EDGE_PIXELS: '1280',
          DIAGNOSIS_PROCESSING_MAX_VIDEO_LONG_EDGE: '1920',
          DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE: '1080',
          DIAGNOSIS_PROCESSING_VIDEO_CODECS: 'h264,hevc',
          DIAGNOSIS_PROCESSING_AUDIO_CODECS: 'aac,opus',
          DIAGNOSIS_PROCESSING_MAX_IMAGE_PIXELS: '100000000',
          ...(TOOL_DIR === undefined ? {} : { DIAGNOSIS_PROCESSING_TOOL_DIR: TOOL_DIR }),
          DIAGNOSIS_PROCESSING_MAX_DERIVED_BYTES: '8388608',
        },
        signal: controller.signal,
        sink: memory,
        composeMedia: (processing, options) =>
          composeMediaFromConfiguration(processing, {
            logger: options.logger,
            endpoint: local.endpoint,
            workRoot,
            queuePrefix: must(harness).prefix,
          }),
        onStarted: () => {
          started = true;
        },
      });
      await until(() => Promise.resolve(started));

      // the outbox dispatcher's part: both events, through the real publisher and its routes
      const rows = await readOutboxEvents(db, { aggregateId: caseId });
      const envelope = (row: OutboxEventRow): EventEnvelope =>
        ({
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
        }) as unknown as EventEnvelope;
      const publisher = createBullmqEventPublisher({
        connection: must(connection),
        environment: 'development',
        logger,
        createQueue: must(harness).createQueue,
      });
      // the case event first: it must wait for the video, not route without it
      for (const type of ['diagnostic_case_submitted', 'media_uploaded']) {
        for (const row of rows.filter((r) => r.event_type.endsWith(type))) {
          await publisher.publish(envelope(row));
        }
      }

      const state = async () =>
        must(
          (
            await db.transaction((tx) =>
              tx.query<{ status: string; media: string }>(
                `SELECT c.status, a.processing_status AS media FROM diagnosis.diagnostic_cases c
               JOIN diagnosis.media_assets a ON a.id = $2 WHERE c.id = $1`,
                [caseId, assetId],
              ),
            )
          ).rows[0],
        );
      try {
        await until(async () => (await state()).status === 'REVIEW_REQUIRED', 90_000);
        expect(await state()).toEqual({ status: 'REVIEW_REQUIRED', media: 'PROCESSED' });
        // the derived objects are in the private bucket under the case prefix, recorded with their stored sizes
        const derived = (
          await db.transaction((tx) =>
            tx.query<{
              object_class: string;
              size_bytes: string;
              content_type: string;
              object_key: string;
            }>(
              "SELECT split_part(object_key, '/', 3) AS object_class, size_bytes, content_type, object_key FROM diagnosis.media_assets WHERE source_asset_id = $1 ORDER BY object_key",
              [assetId],
            ),
          )
        ).rows;
        const frames = derived.filter((d) => d.object_class === 'frames');
        expect(frames.length).toBeGreaterThanOrEqual(1);
        expect(frames.length).toBeLessThanOrEqual(8);
        expect(derived.filter((d) => d.object_class === 'audio')).toHaveLength(1);
        for (const row of derived) {
          expect(row.object_key.startsWith(`diagnostics/${caseId}/`)).toBe(true);
          const stored = must(local.get(row.object_key));
          expect(Number(row.size_bytes)).toBe(stored.bytes.byteLength);
          expect(stored.contentType).toBe(row.content_type);
        }
        const types = (await readOutboxEvents(db, { aggregateId: caseId })).map((r) =>
          r.event_type.replace('fixora.diagnosis_ai.', ''),
        );
        expect(types).toContain('media_processing_completed');
        expect(types.filter((t) => t === 'human_review_requested')).toHaveLength(1);
        expect(types).not.toContain('ai_analysis_started');
        // closed values only: no key, link or bucket in the logs; the route-only line says so
        const logs = JSON.stringify(memory.records);
        expect(logs).not.toContain('diagnostics/');
        expect(logs).not.toContain('X-Amz');
        expect(logs).not.toContain('test-secret-key');
        expect(memory.records.find((r) => r.message === 'fixora-ai-worker analysis')).toMatchObject(
          {
            ai_provider: 'none',
            analysis: 'route-only',
          },
        );
        expect((await must(harness).counts('ai-media')).completed).toBeGreaterThanOrEqual(4);
        const posingRow = must(
          (
            await db.transaction((tx) =>
              tx.query<{ processing_status: string; processing_failure_code: string | null }>(
                'SELECT processing_status, processing_failure_code FROM diagnosis.media_assets WHERE id = $1',
                [posingId],
              ),
            )
          ).rows[0],
        );
        expect(posingRow.processing_status).toBe('REJECTED');
        // M4: the HEIC photo is PROCESSED and usable evidence, with no derived object and a note
        const kept = must(
          (
            await db.transaction((tx) =>
              tx.query<{ processing_status: string; verified: boolean; derived: string }>(
                `SELECT processing_status, verified_at IS NOT NULL AS verified,
                   (SELECT count(*) FROM diagnosis.media_assets d WHERE d.source_asset_id = a.id) AS derived
                 FROM diagnosis.media_assets a WHERE a.id = $1`,
                [photoId],
              ),
            )
          ).rows[0],
        );
        expect(kept).toEqual({ processing_status: 'PROCESSED', verified: true, derived: '0' });
        expect(
          memory.records.some((r) => r.message === 'media job' && r.outcome === 'kept_as_uploaded'),
        ).toBe(true);
        expect(await readdir(workRoot)).toEqual([]);
      } finally {
        controller.abort();
        await running;
      }
    }, 180_000);
  },
);

test.runIf(!REAL_FFMPEG)(
  'the real-adapter suite is skipped: ffmpeg or ffprobe is not in /usr/bin, /usr/local/bin or DIAGNOSIS_PROCESSING_TOOL_DIR',
  () => {
    expect(REAL_FFMPEG).toBe(false);
  },
);
