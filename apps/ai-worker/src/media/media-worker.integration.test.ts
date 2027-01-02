import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import {
  type DiagnosisApplication,
  type MediaLimits,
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
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import {
  type QueueConnection,
  createBullmqEventPublisher,
  createQueueConnection,
  redisSection,
} from '@fixora/platform-queues';
import {
  type TestQueueHarness,
  createTestQueueHarness,
  createTestRedisProxy,
} from '@fixora/platform-queues/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startAiWorker } from '../bootstrap.js';
import { createFakeProvider } from '../test-support/analysis-fakes.js';
import { createFakeToolkit, createFakeWriter } from '../test-support/media-fakes.js';

/**
 * FIX-DIAG-006 through a real BullMQ queue and the real bootstrap (the AC-11 shape for the media
 * jobs): the AI worker starts with the media jobs composed, takes a dispatched `MEDIA_UPLOADED` job
 * off the queue, retries it with back-off after a toolkit failure, finishes the asset, and stops
 * cleanly on the signal. Fakes only: no FFmpeg, no provider. The queue is `ai-media` under a
 * run-specific prefix: since FIX-DIAG-009 (plan D-6) the publisher routes both Diagnosis events
 * there, which also proves the `ai-media` queue end to end (FIX-DIAG-006 "unproven until the route").
 */
function required(name: 'DATABASE_URL' | 'REDIS_URL'): string {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new Error(`${name} must be set; the media worker suite fails closed without it`);
  }
  if (name === 'DATABASE_URL') {
    const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
    if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  } else {
    const outcome = redisSection.fields.REDIS_URL.spec.parse(raw);
    if (!outcome.ok) throw new Error(`REDIS_URL ${outcome.reason}`);
  }
  return raw;
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}

async function until(check: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4'],
  maxSizeBytes: 10_000,
  maxAssetsPerCase: 5,
  maxDurationSeconds: 60,
};

describe('FIX-DIAG-006 the AI worker takes a media job off the queue', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let connection: QueueConnection | undefined;
  let harness: TestQueueHarness | undefined;
  const identity = {
    service_name: 'fixora-ai-worker',
    service_version: 'test',
    environment: 'development',
  } as const;
  const logger = createLogger({ identity, sink: createMemorySink() });
  const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
  const contracts = loadEventContracts({ repositoryRoot: must(findRepositoryRoot(process.cwd())) });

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
      run: `diag006-${randomUUID().slice(0, 8)}`,
    });
  });

  afterAll(async () => {
    try {
      await harness?.close();
      await connection?.close();
    } finally {
      try {
        await admin?.tearDown();
      } finally {
        await database?.close();
      }
    }
  });

  test('starts, retries a failed attempt with back-off, finishes the asset and stops on the signal', async () => {
    const db = must(database);
    const store = createMemoryObjectStore({ ttlSeconds: 900 });
    const consent = createStaticMediaConsent();
    const diagnosis: DiagnosisApplication = createDiagnosisApplication({
      database: db,
      logger,
      telemetry,
      outbox: createOutbox({ contracts }),
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: LIMITS,
      },
      consent,
      safety: createStaticSafetyPolicy(),
      objectStore: store,
    });
    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        db.transaction(work),
      );
    const userId = randomUUID();
    consent.grant(userId, { mediaCapture: true, audioNarration: true });
    const created = await inTx((tx) =>
      diagnosis.commands.createDiagnosticCase(tx, {
        actor: { type: 'user', userId },
        body: {},
        propertyContext: {
          propertyId: randomUUID(),
          householdId: randomUUID(),
          version: 1,
          scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
          archived: false,
          hasEquipment: () => Promise.resolve(true),
        },
      }),
    );
    const caseId = created.data.diagnostic_case_id;
    const actor = { type: 'user', userId } as const;
    const asked = await inTx((tx) =>
      diagnosis.commands.requestMediaUpload(tx, {
        propertyContext: {
          propertyId: '00000000-0000-4000-8000-0000000000aa',
          householdId: null,
          version: 1,
          scope: { geography: {} },
          archived: false,
          hasEquipment: () => Promise.resolve(true),
        },
        actor,
        operationId: randomUUID(),
        caseId,
        body: { content_type: 'video/mp4', size_bytes: 1000, purpose: 'diagnostic_original' },
      }),
    );
    const assetId = asked.data.asset_id;
    const key = `diagnostics/${caseId}/original/${assetId}`;
    store.put(key, { contentType: 'video/mp4', sizeBytes: 1000 });
    await inTx((tx) =>
      diagnosis.commands.confirmMediaUpload(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        assetId,
      }),
    );

    const toolkit = createFakeToolkit();
    toolkit.script(key, {
      probe: { ok: true, kind: 'video', durationSeconds: 20 },
      frames: 1,
      audio: false,
    });
    toolkit.failNext('extractFrames', 1);

    // the dispatched job, as the outbox dispatcher builds it from the stored row
    const row = must(
      (await readOutboxEvents(db, { aggregateId: caseId })).find((r) =>
        r.event_type.endsWith('media_uploaded'),
      ),
    );
    const envelope = {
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
    } as unknown as EventEnvelope;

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
      },
      signal: controller.signal,
      sink: memory,
      onStarted: () => {
        started = true;
      },
      media: {
        store,
        toolkit,
        writer: createFakeWriter(store),
        governance: {
          settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
          mediaLimits: LIMITS,
        },
        pipeline: { stepTimeoutMs: 1_000, readLinkSeconds: 60 },
        worker: {
          concurrency: 1,
          maxAttempts: 3,
          backoffBaseMs: 50,
          backoffMaxMs: 100,
          jobTimeoutMs: 5_000,
          jobRetentionMs: 60_000,
        },
        queue: 'ai-media',
        queuePrefix: must(harness).prefix,
      },
    });
    await until(() => started);
    const publisher = createBullmqEventPublisher({
      connection: must(connection),
      environment: 'development',
      logger,
      createQueue: must(harness).createQueue,
    });
    await publisher.publish(envelope);
    await until(async () => {
      const result = await db.transaction((tx) =>
        tx.query<{ processing_status: string }>(
          'SELECT processing_status FROM diagnosis.media_assets WHERE id = $1',
          [assetId],
        ),
      );
      return result.rows[0]?.processing_status === 'PROCESSED';
    });
    // the first attempt failed at the frames, the retry resumed and finished
    expect(toolkit.calls.extractFrames).toBe(2);
    controller.abort();
    await running;
    const messages = memory.records.map((r) => r.message);
    expect(messages).toContain('fixora-ai-worker started (media processing)');
    expect(messages.at(-1)).toBe('fixora-ai-worker stopped');
    expect(messages).not.toContain(
      'fixora-ai-worker started (placeholder: no AI or media processing)',
    );
    const logs = JSON.stringify(memory.records);
    expect(logs).not.toContain('diagnostics/');
    expect(logs).not.toContain('redis://');
    const completed = (await readOutboxEvents(db, { aggregateId: caseId })).filter((r) =>
      r.event_type.endsWith('media_processing_completed'),
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]?.payload_json).toMatchObject({
      media_asset_id: assetId,
      processing_status: 'PROCESSED',
    });
    expect((await must(harness).counts('ai-media')).completed).toBe(1);
  }, 60_000);

  /** A case submitted with no active safety policy (the fake answers as the real system does) and its dispatched job. */
  async function submittedNoPolicyCase() {
    const db = must(database);
    const diagnosis: DiagnosisApplication = createDiagnosisApplication({
      database: db,
      logger,
      telemetry,
      outbox: createOutbox({ contracts }),
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: LIMITS,
      },
      consent: createStaticMediaConsent(),
      safety: createStaticSafetyPolicy(),
      objectStore: createMemoryObjectStore({ ttlSeconds: 900 }),
    });
    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        db.transaction(work),
      );
    const actor = { type: 'user', userId: randomUUID() } as const;
    const context = {
      propertyId: randomUUID(),
      householdId: randomUUID(),
      version: 1,
      scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
      archived: false,
      hasEquipment: () => Promise.resolve(true),
    };
    const created = await inTx((tx) =>
      diagnosis.commands.createDiagnosticCase(tx, { actor, body: {}, propertyContext: context }),
    );
    const caseId = created.data.diagnostic_case_id;
    await inTx((tx) =>
      diagnosis.commands.submitDiagnosticCase(tx, {
        actor,
        operationId: randomUUID(),
        caseId,
        body: { expected_version: created.data.version },
        propertyContext: context,
      }),
    );
    const row = must(
      (await readOutboxEvents(db, { aggregateId: caseId })).find((r) =>
        r.event_type.endsWith('diagnostic_case_submitted'),
      ),
    );
    const envelope = {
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
    } as unknown as EventEnvelope;
    return { caseId, envelope };
  }

  async function startWorker(withAnalysis: boolean) {
    const store = createMemoryObjectStore({ ttlSeconds: 900 });
    const controller = new AbortController();
    let started = false;
    const provider = createFakeProvider({ kind: 'throw' });
    const running = startAiWorker({
      source: {
        APP_ENV: 'development',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-ai-worker',
        SERVICE_VERSION: 'test',
        DATABASE_URL: required('DATABASE_URL'),
        REDIS_URL: required('REDIS_URL'),
      },
      signal: controller.signal,
      sink: createMemorySink(),
      onStarted: () => {
        started = true;
      },
      media: {
        store,
        toolkit: createFakeToolkit(),
        writer: createFakeWriter(store),
        governance: {
          settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
          mediaLimits: LIMITS,
        },
        pipeline: { stepTimeoutMs: 1_000, readLinkSeconds: 60 },
        ...(withAnalysis
          ? {
              analysis: {
                provider,
                settings: {
                  callTimeoutMs: 1_000,
                  providerAttempts: 1,
                  backoffMs: 0,
                  readLinkSeconds: 60,
                },
              },
            }
          : {}),
        worker: {
          concurrency: 1,
          maxAttempts: 2,
          backoffBaseMs: 50,
          backoffMaxMs: 100,
          jobTimeoutMs: 5_000,
          jobRetentionMs: 60_000,
        },
        queue: 'ai-media',
        queuePrefix: must(harness).prefix,
      },
    });
    await until(() => started);
    return {
      provider,
      stop: async () => {
        controller.abort();
        await running;
      },
    };
  }

  const publishEnvelope = async (envelope: EventEnvelope): Promise<void> => {
    const publisher = createBullmqEventPublisher({
      connection: must(connection),
      environment: 'development',
      logger,
      createQueue: must(harness).createQueue,
    });
    await publisher.publish(envelope);
  };

  const statusOf = async (caseId: string): Promise<string | undefined> =>
    (
      await must(database).transaction((tx) =>
        tx.query<{ status: string }>(
          'SELECT status FROM diagnosis.diagnostic_cases WHERE id = $1',
          [caseId],
        ),
      )
    ).rows[0]?.status;

  test.each(['down', 'silent', 'back'] as const)(
    'G-PROD-004-6: with the media jobs on, a stop ends the process when Redis is gone (%s)',
    async (mode) => {
      const proxy = await createTestRedisProxy(required('REDIS_URL'));
      const controller = new AbortController();
      const store = createMemoryObjectStore({ ttlSeconds: 900 });
      let started = false;
      try {
        const running = startAiWorker({
          source: {
            APP_ENV: 'development',
            NODE_ENV: 'test',
            SERVICE_NAME: 'fixora-ai-worker',
            SERVICE_VERSION: 'test',
            DATABASE_URL: required('DATABASE_URL'),
            REDIS_URL: proxy.url,
          },
          signal: controller.signal,
          sink: createMemorySink(),
          onStarted: () => {
            started = true;
          },
          media: {
            store,
            toolkit: createFakeToolkit(),
            writer: createFakeWriter(store),
            governance: {
              settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
              mediaLimits: LIMITS,
            },
            pipeline: { stepTimeoutMs: 1_000, readLinkSeconds: 60 },
            worker: {
              concurrency: 1,
              maxAttempts: 3,
              backoffBaseMs: 50,
              backoffMaxMs: 100,
              jobTimeoutMs: 5_000,
              jobRetentionMs: 60_000,
            },
            queue: 'ai-media',
            queuePrefix: must(harness).prefix,
          },
        }).then(() => 'stopped');
        await until(() => started);
        await new Promise((resolve) => setTimeout(resolve, 500));
        await proxy.become(mode === 'silent' ? 'silent' : 'down');
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        controller.abort();
        if (mode === 'back') {
          await new Promise((resolve) => setTimeout(resolve, 700));
          await proxy.become('up');
        }
        // the limit only tells "stops" from "never stops"; it is not a measurement
        const late = new Promise((resolve) => setTimeout(resolve, 15_000, 'still running'));
        expect(await Promise.race([running, late])).toBe('stopped');
      } finally {
        await proxy.close();
      }
    },
    30_000,
  );

  test('FIX-DIAG-007: with the orchestrator composed, a dispatched DIAGNOSTIC_CASE_SUBMITTED reaches a reviewer through the real queue; the provider is not called', async () => {
    const c = await submittedNoPolicyCase();
    const worker = await startWorker(true);
    await publishEnvelope(c.envelope);
    await until(async () => (await statusOf(c.caseId)) === 'REVIEW_REQUIRED');
    expect(worker.provider.calls()).toBe(0);
    await worker.stop();
  }, 60_000);

  test('FIX-DIAG-007: without the orchestrator the same job is refused by the media reader as before and the case is untouched', async () => {
    const c = await submittedNoPolicyCase();
    const worker = await startWorker(false);
    await publishEnvelope(c.envelope);
    const db = must(database);
    await until(async () => {
      const rows = await db.transaction((tx) =>
        tx.query(
          "SELECT 1 FROM platform.job_failures WHERE job_type = 'ai-media-router' AND job_id = $1",
          [c.envelope.event_id],
        ),
      );
      return rows.rows.length > 0;
    });
    expect(await statusOf(c.caseId)).toBe('SUBMITTED');
    await worker.stop();
  }, 60_000);
});
