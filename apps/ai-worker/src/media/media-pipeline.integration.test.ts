import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  MEDIA_UPLOADED_CONSUMER,
  type MediaLimits,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
  DIAGNOSIS_ERRORS,
  DIAGNOSIS_MEDIA_JOB_ERRORS,
  derivedAssetId,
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
import { AppError } from '@fixora/platform-errors';
import { findRepositoryRoot, loadEventContracts, systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createOutbox } from '@fixora/platform-outbox';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import { EVENT_CONSUMER_TIMEOUT, type EventJob } from '@fixora/platform-queues';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type FakeToolkit,
  type FakeTranscription,
  createFakeToolkit,
  createFakeTranscription,
  createFakeWriter,
} from '../test-support/media-fakes.js';
import { type MediaPipeline, createMediaPipeline } from './pipeline.js';
import { type MediaJobProcessor, createMediaJobProcessor } from './processor.js';

/**
 * FIX-DIAG-006 against PostgreSQL, on fakes only (no FFmpeg, no provider, no vendor): the admission
 * consumer and the four jobs. AC-03: invalid media never reaches a provider (every rejection test
 * holds a provider whose call count must stay at zero, and a positive control proves the count
 * moves). AC-04: a repeat, a duplicate delivery and a resume after a crash produce one result.
 * Limits are test-configured (OD-W2-02 stays a placeholder).
 */
function required(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error('DATABASE_URL must be set; the media pipeline suite fails closed without it');
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return raw;
}

const UPLOAD_LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4', 'image/jpeg', 'video/x-fixture'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 20,
  maxDurationSeconds: 60,
};
const PROCESSING_LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4', 'image/jpeg'],
  maxSizeBytes: 5_000,
  maxAssetsPerCase: 20,
  maxDurationSeconds: 60,
};
const NEEDLE_TEXT = 'needle-transcript-water-under-the-sink';
/** A healthy step never reaches this, however slow the machine: a step's commit is inside its bound. */
const STEP_TIMEOUT_MS = 30_000;
/** For the tests where a port hangs on purpose and the bound is what ends the wait. */
const HANG_STEP_TIMEOUT_MS = 150;

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}

describe('FIX-DIAG-006 media jobs against PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const sink = createMemorySink();
  const identity = {
    service_name: 'fixora-ai-worker',
    service_version: 'test',
    environment: 'development',
  } as const;
  const logger = createLogger({ identity, sink, level: 'debug' });
  const exporter = createMemoryExporter();
  const telemetry = createTelemetry({ identity, exporter });
  const contracts = loadEventContracts({
    repositoryRoot: must(findRepositoryRoot(process.cwd())),
  });
  const db = (): Database => must(database);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  let diagnosis!: DiagnosisApplication;
  let uploader!: DiagnosisApplication;
  let modelVersionId = '';

  /** One toolkit, writer, provider and processor per test, so counters start at zero. */
  interface Rig {
    readonly toolkit: FakeToolkit;
    readonly provider: FakeTranscription;
    readonly pipeline: MediaPipeline;
    readonly processor: MediaJobProcessor;
    readonly writtenKeys: () => readonly string[];
  }
  function rig(
    options: {
      withProvider?: boolean;
      app?: DiagnosisApplication;
      stepTimeoutMs?: number;
      /** What the pipeline commits through (a test can make the process die after a commit). */
      database?: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
    } = {},
  ): Rig {
    const toolkit = createFakeToolkit();
    const provider = createFakeTranscription(modelVersionId);
    const writer = createFakeWriter(store);
    const app = options.app ?? diagnosis;
    const pipeline = createMediaPipeline({
      database: options.database ?? db(),
      diagnosis: app,
      store,
      toolkit,
      writer,
      ...(options.withProvider === false ? {} : { transcription: provider }),
      settings: { stepTimeoutMs: options.stepTimeoutMs ?? STEP_TIMEOUT_MS, readLinkSeconds: 60 },
      logger,
      telemetry,
    });
    const processor = createMediaJobProcessor({
      database: db(),
      contracts,
      diagnosis: app,
      pipeline,
      logger,
      telemetry,
      statementTimeoutMs: 5_000,
    });
    return { toolkit, provider, pipeline, processor, writtenKeys: writer.written };
  }

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(required()) },
      logger: createLogger({ identity, sink: createMemorySink() }),
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    const make = (limits: MediaLimits): DiagnosisApplication =>
      createDiagnosisApplication({
        database: db(),
        logger,
        telemetry,
        outbox: createOutbox({ contracts }),
        governance: {
          settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
          mediaLimits: limits,
        },
        consent,
        safety,
        objectStore: store,
      });
    uploader = make(UPLOAD_LIMITS);
    diagnosis = make(PROCESSING_LIMITS);
    const suffix = randomUUID().slice(0, 8);
    const row = await db().transaction((tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO diagnosis.model_versions (provider_key, model_key, version_label)
         VALUES ($1, $2, '1') RETURNING id`,
        [`fixture-provider-${suffix}`, `fixture-model-${suffix}`],
      ),
    );
    modelVersionId = must(row.rows[0]).id;
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  async function openCase() {
    const userId = randomUUID();
    consent.grant(userId, { mediaCapture: true, audioNarration: true });
    const created = await inTx((tx) =>
      uploader.commands.createDiagnosticCase(tx, {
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
    return { userId, caseId: created.data.diagnostic_case_id };
  }
  type Case = Awaited<ReturnType<typeof openCase>>;

  async function uploadAsset(
    c: Case,
    contentType: string,
    sizeBytes: number,
    purpose: 'diagnostic_original' | 'diagnostic_audio' = 'diagnostic_original',
  ): Promise<string> {
    const user = { type: 'user', userId: c.userId } as const;
    const asked = await inTx((tx) =>
      uploader.commands.requestMediaUpload(tx, {
        propertyContext: {
          propertyId: '00000000-0000-4000-8000-0000000000aa',
          householdId: null,
          version: 1,
          scope: { geography: {} },
          archived: false,
          hasEquipment: () => Promise.resolve(true),
        },
        actor: user,
        operationId: randomUUID(),
        caseId: c.caseId,
        body: { content_type: contentType, size_bytes: sizeBytes, purpose },
      }),
    );
    const cls = purpose === 'diagnostic_audio' ? 'audio' : 'original';
    store.put(`diagnostics/${c.caseId}/${cls}/${asked.data.asset_id}`, { contentType, sizeBytes });
    await inTx((tx) =>
      uploader.commands.confirmMediaUpload(tx, {
        actor: user,
        operationId: randomUUID(),
        caseId: c.caseId,
        assetId: asked.data.asset_id,
      }),
    );
    return asked.data.asset_id;
  }

  const keyOf = (c: Case, assetId: string, cls = 'original'): string =>
    `diagnostics/${c.caseId}/${cls}/${assetId}`;

  const rowsOf = async (caseId: string): Promise<readonly OutboxEventRow[]> =>
    readOutboxEvents(db(), { aggregateId: caseId });

  /** The dispatched job of the `MEDIA_UPLOADED` row of an asset, as the outbox dispatcher builds it. */
  async function jobFor(c: Case, assetId: string, attempt = 1, final = true): Promise<EventJob> {
    const row = must(
      (await rowsOf(c.caseId)).find(
        (r) =>
          r.event_type.endsWith('media_uploaded') &&
          (r.payload_json as { media_asset_id: string }).media_asset_id === assetId,
      ),
    );
    const envelope: EventEnvelope = {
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
    return { id: row.id, name: 'event.dispatch', data: envelope, attempt, final };
  }

  const assetRow = async (assetId: string) =>
    must(
      (
        await db().transaction((tx) =>
          tx.query<{
            processing_status: string;
            processing_failure_code: string | null;
            retention_policy: string;
          }>(
            'SELECT processing_status, processing_failure_code, retention_policy FROM diagnosis.media_assets WHERE id = $1',
            [assetId],
          ),
        )
      ).rows[0],
    );
  const count = async (sql: string, params: unknown[]): Promise<number> =>
    Number(
      must((await db().transaction((tx) => tx.query<{ n: string }>(sql, params as never))).rows[0])
        .n,
    );
  const derivedCount = (assetId: string): Promise<number> =>
    count('SELECT count(*) AS n FROM diagnosis.media_assets WHERE source_asset_id = $1', [assetId]);
  const transcriptCount = (caseId: string): Promise<number> =>
    count('SELECT count(*) AS n FROM diagnosis.transcripts WHERE diagnostic_case_id = $1', [
      caseId,
    ]);
  const completedEvents = async (caseId: string) =>
    (await rowsOf(caseId))
      .filter((r) => r.event_type.endsWith('media_processing_completed'))
      .map((r) => r.payload_json as Record<string, unknown>);
  const openFailures = async (assetId: string) =>
    (
      await db().transaction((tx) =>
        tx.query<{ job_type: string; code: string; status: string }>(
          "SELECT job_type, last_error_code AS code, status FROM platform.job_failures WHERE entity_id = $1 AND job_type LIKE 'ai-media:%' AND status = 'open'",
          [assetId],
        ),
      )
    ).rows;

  /** What the event-job worker does: attempts with the job's attempt number, then the exhaustion. */
  async function drive(
    processor: MediaJobProcessor,
    base: EventJob,
    maxAttempts: number,
  ): Promise<'ok' | 'exhausted'> {
    let last: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await processor.process({ ...base, attempt, final: attempt === maxAttempts });
        return 'ok';
      } catch (error) {
        last = error;
      }
    }
    await processor.onExhausted({ ...base, attempt: maxAttempts, final: true }, last);
    return 'exhausted';
  }

  const videoScript = {
    probe: { ok: true, kind: 'video', durationSeconds: 30 },
    frames: 2,
    audio: true,
  } as const;

  test('a video is validated, its frames and audio extracted and stored, the audio transcribed, and one event announces it', async () => {
    const r = rig();
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 1000);
    r.toolkit.script(keyOf(c, assetId), videoScript);
    r.provider.respondWith(NEEDLE_TEXT);
    const job = await jobFor(c, assetId);
    await r.processor.process(job);
    expect((await assetRow(assetId)).processing_status).toBe('PROCESSED');
    expect(await derivedCount(assetId)).toBe(3);
    expect(await transcriptCount(c.caseId)).toBe(1);
    const written = r.writtenKeys();
    expect(written.filter((k) => k.includes('/frames/'))).toHaveLength(2);
    expect(written.filter((k) => k.includes('/audio/'))).toHaveLength(1);
    expect(written).toContain(keyOf(c, derivedAssetId(assetId, 'frames', 0), 'frames'));
    expect(r.provider.calls()).toBe(1);
    expect(await completedEvents(c.caseId)).toEqual([
      expect.objectContaining({
        diagnostic_case_id: c.caseId,
        media_asset_id: assetId,
        object_class: 'original',
        processing_status: 'PROCESSED',
        failure_code: null,
      }),
    ]);
    // the redaction claim: no key, link or transcript text in any log line
    const logs = JSON.stringify(sink.records);
    expect(logs).not.toContain('diagnostics/');
    expect(logs).not.toContain('memory://');
    expect(logs).not.toContain(NEEDLE_TEXT);
    // nor in an event or a job failure row
    expect(JSON.stringify((await rowsOf(c.caseId)).map((x) => x.payload_json))).not.toContain(
      NEEDLE_TEXT,
    );
  });

  test('AC-04: a duplicate delivery, and a second run of the same job, produce the one result and call no port again', async () => {
    const r = rig();
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 1000);
    r.toolkit.script(keyOf(c, assetId), videoScript);
    const job = await jobFor(c, assetId);
    await r.processor.process(job);
    const after = {
      frames: r.toolkit.calls.extractFrames,
      audio: r.toolkit.calls.extractAudio,
      heard: r.provider.calls(),
      written: r.writtenKeys().length,
    };
    await r.processor.process(job);
    await r.processor.process({ ...job, attempt: 2 });
    expect(r.toolkit.calls.extractFrames).toBe(after.frames);
    expect(r.toolkit.calls.extractAudio).toBe(after.audio);
    expect(r.provider.calls()).toBe(after.heard);
    expect(r.writtenKeys()).toHaveLength(after.written);
    expect(await derivedCount(assetId)).toBe(3);
    expect(await transcriptCount(c.caseId)).toBe(1);
    expect(await completedEvents(c.caseId)).toHaveLength(1);
    // G-OPS-004-7: finished once; the repeats read nothing and ran nothing. With the marker gone (an
    // upload an older AI worker finished) the next delivery finds the work done and writes it again
    expect(await finished(job.id)).toBe(1);
    await db().transaction((tx) =>
      tx.query('DELETE FROM platform.idempotency_records WHERE operation = $1', [FINISHED]),
    );
    await r.processor.process(job);
    expect(await finished(job.id)).toBe(1);
    expect(r.toolkit.calls.extractFrames).toBe(after.frames);
    expect(r.provider.calls()).toBe(after.heard);
  });

  const FINISHED = 'event-consumer:diagnosis.ai-media-finished';
  /** G-OPS-004-7: the finished markers of one delivery. */
  const finished = async (eventId: string): Promise<number> =>
    (
      await db().transaction((tx) =>
        tx.query(
          'SELECT 1 FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2',
          [FINISHED, eventId],
        ),
      )
    ).rows.length;

  test('AC-04: a crash after the objects were written but before they were recorded resumes to the one result', async () => {
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 1000);
    let first = true;
    const flaky: DiagnosisApplication = {
      ...diagnosis,
      commands: {
        ...diagnosis.commands,
        recordMediaDerivatives: (tx, input) => {
          if (first && input.step === 'frames') {
            first = false;
            return Promise.reject(new Error('crash after the write'));
          }
          return diagnosis.commands.recordMediaDerivatives(tx, input);
        },
      },
    };
    const crashing = rig({ app: flaky });
    crashing.toolkit.script(keyOf(c, assetId), videoScript);
    const job = await jobFor(c, assetId);
    expect(await drive(crashing.processor, job, 3)).toBe('ok');
    expect(first).toBe(false);
    expect((await assetRow(assetId)).processing_status).toBe('PROCESSED');
    expect(await derivedCount(assetId)).toBe(3);
    expect(await transcriptCount(c.caseId)).toBe(1);
    expect(await completedEvents(c.caseId)).toHaveLength(1);
    // the frames were extracted twice (the first attempt's work was lost) but stored once
    expect(crashing.toolkit.calls.extractFrames).toBe(2);
    expect(crashing.writtenKeys().filter((k) => k.includes('/frames/'))).toHaveLength(2);
  });

  test('a photo is validated and kept with the home record; a silent video gets frames and no transcript; an audio upload is transcribed directly', async () => {
    const r = rig();
    const c = await openCase();
    const photo = await uploadAsset(c, 'image/jpeg', 100);
    r.toolkit.script(keyOf(c, photo), {
      probe: { ok: true, kind: 'image', durationSeconds: null },
      frames: 0,
      audio: false,
    });
    await r.processor.process(await jobFor(c, photo));
    expect(await assetRow(photo)).toMatchObject({
      processing_status: 'PROCESSED',
      retention_policy: 'DIAGNOSTIC_DERIVED',
    });
    expect(await derivedCount(photo)).toBe(0);
    expect(r.provider.calls()).toBe(0);

    const silent = await uploadAsset(c, 'video/mp4', 100);
    r.toolkit.script(keyOf(c, silent), { ...videoScript, audio: false });
    await r.processor.process(await jobFor(c, silent));
    expect(await derivedCount(silent)).toBe(2);
    expect(r.provider.calls()).toBe(0);

    const audio = await uploadAsset(c, 'audio/mp4', 100, 'diagnostic_audio');
    r.toolkit.script(keyOf(c, audio, 'audio'), {
      probe: { ok: true, kind: 'audio', durationSeconds: 10 },
      frames: 0,
      audio: false,
    });
    await r.processor.process(await jobFor(c, audio));
    expect((await assetRow(audio)).processing_status).toBe('PROCESSED');
    expect(r.provider.calls()).toBe(1);
    expect(await transcriptCount(c.caseId)).toBe(1);
    expect(r.toolkit.calls.extractFrames).toBe(1);
  });

  test('with no transcription provider composed, transcription is skipped and the asset is still processed', async () => {
    const r = rig({ withProvider: false });
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 1000);
    r.toolkit.script(keyOf(c, assetId), videoScript);
    await r.processor.process(await jobFor(c, assetId));
    expect((await assetRow(assetId)).processing_status).toBe('PROCESSED');
    expect(await transcriptCount(c.caseId)).toBe(0);
    expect(r.provider.calls()).toBe(0);
  });

  describe('AC-03: invalid media is rejected before any provider call', () => {
    const cases: readonly [
      string,
      string,
      number,
      ((key: string, r: Rig) => void) | undefined,
      string,
    ][] = [
      [
        'a type outside the allowed list',
        'video/x-fixture',
        1000,
        undefined,
        'MEDIA_TYPE_NOT_ALLOWED',
      ],
      ['a size over the limit', 'video/mp4', 9000, undefined, 'MEDIA_TOO_LARGE'],
      [
        'a corrupt object',
        'video/mp4',
        1000,
        (key, r) => {
          r.toolkit.script(key, {
            probe: { ok: false, reason: 'MEDIA_CORRUPT' },
            frames: 2,
            audio: true,
          });
        },
        'MEDIA_CORRUPT',
      ],
      [
        'an object that is not what its type says',
        'video/mp4',
        1000,
        (key, r) => {
          r.toolkit.script(key, {
            probe: { ok: true, kind: 'audio', durationSeconds: 5 },
            frames: 2,
            audio: true,
          });
        },
        'MEDIA_UNSUPPORTED',
      ],
      [
        'a video longer than the limit',
        'video/mp4',
        1000,
        (key, r) => {
          r.toolkit.script(key, {
            probe: { ok: true, kind: 'video', durationSeconds: 61 },
            frames: 2,
            audio: true,
          });
        },
        'MEDIA_TOO_LONG',
      ],
    ];
    test.each(cases)('%s', async (_name, type, size, script, code) => {
      const r = rig();
      const c = await openCase();
      const assetId = await uploadAsset(c, type, size);
      script?.(keyOf(c, assetId), r);
      const out = await drive(r.processor, await jobFor(c, assetId), 2);
      expect(out).toBe('ok');
      expect(await assetRow(assetId)).toMatchObject({
        processing_status: 'REJECTED',
        processing_failure_code: code,
      });
      expect(r.provider.calls()).toBe(0);
      expect(r.toolkit.calls.extractFrames).toBe(0);
      expect(r.toolkit.calls.extractAudio).toBe(0);
      expect(r.writtenKeys()).toEqual([]);
      expect(await derivedCount(assetId)).toBe(0);
      expect(await completedEvents(c.caseId)).toEqual([
        expect.objectContaining({ processing_status: 'REJECTED', failure_code: code }),
      ]);
      // a type or size rejection is decided from the stored row alone: the object is never read
      if (script === undefined) expect(r.toolkit.calls.probe).toBe(0);
    });

    test('an asset of another case is refused, nothing changes, no port is called', async () => {
      const r = rig();
      const mine = await openCase();
      const theirs = await openCase();
      const foreign = await uploadAsset(theirs, 'video/mp4', 1000);
      r.toolkit.script(keyOf(theirs, foreign), videoScript);
      const real = await jobFor(theirs, foreign);
      // an event that names my case and their asset: a forged pair the outbox does not hold
      const forged = {
        ...real,
        data: {
          ...(real.data as object),
          aggregate_id: mine.caseId,
          payload: {
            ...(real.data as { payload: object }).payload,
            diagnostic_case_id: mine.caseId,
          },
        },
      };
      await r.processor.process(forged);
      // not in the outbox: recorded as a contract violation and never applied
      expect((await assetRow(foreign)).processing_status).toBe('UPLOADED');
      expect(r.toolkit.calls).toEqual({ probe: 0, extractFrames: 0, extractAudio: 0 });
      expect(r.provider.calls()).toBe(0);
      const violation = await count(
        "SELECT count(*) AS n FROM platform.job_failures WHERE job_type = 'ai-media-router' AND job_id = $1",
        [real.id],
      );
      expect(violation).toBe(1);
      // and the command layer refuses the pair even if an event reached it
      await expect(
        inTx((tx) =>
          diagnosis.commands.beginMediaProcessing(tx, {
            actor: { type: 'system', id: systemActorId(MEDIA_UPLOADED_CONSUMER) },
            operationId: randomUUID(),
            caseId: mine.caseId,
            assetId: foreign,
          }),
        ),
      ).rejects.toMatchObject({ code: 'DIAGNOSIS_MEDIA_NOT_FOUND' });
      expect((await assetRow(foreign)).processing_status).toBe('UPLOADED');
    });

    test('positive control: valid media does reach the provider, so the zero counts above can fail', async () => {
      const r = rig();
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      r.toolkit.script(keyOf(c, assetId), videoScript);
      await r.processor.process(await jobFor(c, assetId));
      expect(r.provider.calls()).toBeGreaterThan(0);
      expect(r.toolkit.calls.extractFrames).toBeGreaterThan(0);
    });
  });

  describe('retry, timeout and terminal failure', () => {
    test('a provider that is unavailable retries, and a later success resolves the earlier failure', async () => {
      const r = rig();
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      r.toolkit.script(keyOf(c, assetId), videoScript);
      r.provider.failNext(2);
      const out = await drive(r.processor, await jobFor(c, assetId), 3);
      expect(out).toBe('ok');
      expect(r.provider.calls()).toBe(3);
      expect((await assetRow(assetId)).processing_status).toBe('PROCESSED');
      expect(await openFailures(assetId)).toEqual([]);
      // frames and audio were extracted once: the retries resumed at the transcription
      expect(r.toolkit.calls.extractFrames).toBe(1);
      expect(r.toolkit.calls.extractAudio).toBe(1);
    });

    test('a provider that never answers is timed out, the asset fails at the last attempt with a job failure record and one event', async () => {
      const r = rig({ stepTimeoutMs: HANG_STEP_TIMEOUT_MS });
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      r.toolkit.script(keyOf(c, assetId), videoScript);
      // every attempt hangs: a provider that always times out
      r.provider.hangAlways();
      const job = await jobFor(c, assetId);
      expect(await drive(r.processor, job, 2)).toBe('exhausted');
      expect(await assetRow(assetId)).toMatchObject({
        processing_status: 'FAILED',
        processing_failure_code: 'TRANSCRIPTION_FAILED',
      });
      expect(await openFailures(assetId)).toEqual([
        expect.objectContaining({
          job_type: 'ai-media:TranscribeMedia',
          code: 'AI_MEDIA_STEP_TIMEOUT',
          status: 'open',
        }),
      ]);
      expect(await completedEvents(c.caseId)).toEqual([
        expect.objectContaining({
          processing_status: 'FAILED',
          failure_code: 'TRANSCRIPTION_FAILED',
        }),
      ]);
      // no transcription is invented: the case has no transcript
      expect(await transcriptCount(c.caseId)).toBe(0);
      // a late redelivery of the same job changes nothing
      await r.processor.process(job);
      expect((await assetRow(assetId)).processing_status).toBe('FAILED');
      expect(await completedEvents(c.caseId)).toHaveLength(1);
    });

    test('a toolkit that hangs is aborted by the step timeout and fails the asset at the step that hung', async () => {
      const r = rig({ stepTimeoutMs: HANG_STEP_TIMEOUT_MS });
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      r.toolkit.script(keyOf(c, assetId), videoScript);
      r.toolkit.hangNext('extractFrames');
      const job = await jobFor(c, assetId);
      expect(await drive(r.processor, job, 1)).toBe('exhausted');
      expect(await assetRow(assetId)).toMatchObject({
        processing_status: 'FAILED',
        processing_failure_code: 'FRAME_EXTRACTION_FAILED',
      });
      expect(await openFailures(assetId)).toEqual([
        expect.objectContaining({
          job_type: 'ai-media:ExtractFrames',
          code: 'AI_MEDIA_STEP_TIMEOUT',
        }),
      ]);
      expect(r.provider.calls()).toBe(0);
    });

    test('FIX-DIAG-006 m3, fixed by FIX-DIAG-009 (D-1): an admission refused for configuration (no governed limits) leaves the asset retryable; a later delivery with the limits processes it and resolves the row', async () => {
      const noLimits = createDiagnosisApplication({
        database: db(),
        logger,
        telemetry,
        outbox: createOutbox({ contracts }),
        consent,
        safety,
        objectStore: store,
      });
      const r = rig({ app: noLimits });
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      const job = await jobFor(c, assetId);
      expect(await drive(r.processor, job, 2)).toBe('exhausted');
      // never admitted, never final: no terminal FAILED, no completion event
      expect(await assetRow(assetId)).toMatchObject({
        processing_status: 'UPLOADED',
        processing_failure_code: null,
      });
      expect(await completedEvents(c.caseId)).toEqual([]);
      expect(await openFailures(assetId)).toEqual([
        expect.objectContaining({
          job_type: 'ai-media:ValidateMedia',
          code: 'DIAGNOSIS_MEDIA_LIMITS_NOT_SET',
        }),
      ]);
      expect(r.toolkit.calls.probe).toBe(0);
      // the configuration is fixed: the same event, delivered again, admits and processes the asset
      const fixed = rig();
      fixed.toolkit.script(keyOf(c, assetId), videoScript);
      await fixed.processor.process({ ...job, attempt: 1, final: false });
      expect((await assetRow(assetId)).processing_status).toBe('PROCESSED');
      expect(await openFailures(assetId)).toEqual([]);
    });

    test('a job that is not a valid MEDIA_UPLOADED dispatch is recorded once and never applied', async () => {
      const r = rig();
      const id = randomUUID();
      await r.processor.process({
        id,
        name: 'event.dispatch',
        data: { event_id: id, event_type: 'fixora.diagnosis_ai.media_uploaded' },
        attempt: 1,
        final: true,
      });
      expect(
        await count(
          "SELECT count(*) AS n FROM platform.job_failures WHERE job_type = 'ai-media-router' AND job_id = $1",
          [id],
        ),
      ).toBe(1);
    });
  });

  describe('review of FIX-DIAG-006 (HIGH): M1, M2, M3, m1, m2 and the observability', () => {
    const cancel = (caseId: string) =>
      db().transaction((tx) =>
        tx.query("UPDATE diagnosis.diagnostic_cases SET status = 'CANCELLED' WHERE id = $1", [
          caseId,
        ]),
      );
    /** The command runs, then its transaction fails: the process dies before the record is kept. */
    const crashAfter = (
      method: 'recordMediaDerivatives',
      match: (input: never) => boolean = () => true,
    ): { app: DiagnosisApplication; crashed: () => boolean } => {
      let crashed = false;
      const real = diagnosis.commands[method] as (
        tx: Transaction,
        input: never,
      ) => Promise<unknown>;
      return {
        crashed: () => crashed,
        app: {
          ...diagnosis,
          commands: {
            ...diagnosis.commands,
            [method]: async (tx: Transaction, input: never) => {
              const done = await real(tx, input);
              if (!crashed && match(input)) {
                crashed = true;
                throw new Error('crash before the record is kept');
              }
              return done;
            },
          },
        } as DiagnosisApplication,
      };
    };

    /** The command runs and its transaction COMMITS, then the process "dies" before it can go on. */
    const dieAfterCommit = (
      method: 'recordMediaDerivatives' | 'recordTranscript' | 'completeMediaProcessing',
      match: (input: never) => boolean = () => true,
    ) => {
      let pending = false;
      let died = false;
      const real = diagnosis.commands[method] as (
        tx: Transaction,
        input: never,
      ) => Promise<unknown>;
      return {
        died: () => died,
        app: {
          ...diagnosis,
          commands: {
            ...diagnosis.commands,
            [method]: async (tx: Transaction, input: never) => {
              const done = await real(tx, input);
              if (!died && match(input)) pending = true;
              return done;
            },
          },
        } as DiagnosisApplication,
        database: {
          transaction: async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
            const out = await db().transaction(work);
            if (pending) {
              pending = false;
              died = true;
              throw new Error('the process died after the commit');
            }
            return out;
          },
        },
      };
    };

    test('M1: a case cancelled before the job runs runs nothing, fails nothing and opens no Ops failure', async () => {
      const r = rig();
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      r.toolkit.script(keyOf(c, assetId), videoScript);
      const job = await jobFor(c, assetId);
      await cancel(c.caseId);
      // the whole delivery as the worker drives it: it ends in success, never in exhaustion
      expect(await drive(r.processor, job, 3)).toBe('ok');
      expect(r.toolkit.calls).toEqual({ probe: 0, extractFrames: 0, extractAudio: 0 });
      expect(r.provider.calls()).toBe(0);
      expect((await assetRow(assetId)).processing_status).toBe('UPLOADED');
      expect(await openFailures(assetId)).toEqual([]);
      expect(await completedEvents(c.caseId)).toHaveLength(0);
      expect(await finished(job.id)).toBe(1); // nothing is owed for it any more
    });

    test('M1: a case cancelled mid-run stops before the transcription provider, and an exhaustion afterwards opens no Ops failure', async () => {
      const r = rig();
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      r.toolkit.script(keyOf(c, assetId), videoScript);
      // the case is cancelled while the audio is being extracted
      r.toolkit.afterNext('extractAudio', async () => {
        await cancel(c.caseId);
      });
      const job = await jobFor(c, assetId);
      await r.processor.process(job);
      expect(r.toolkit.calls.extractAudio).toBe(1);
      expect(r.provider.calls()).toBe(0);
      expect(await transcriptCount(c.caseId)).toBe(0);
      expect((await assetRow(assetId)).processing_status).toBe('PROCESSING');
      expect(await completedEvents(c.caseId)).toHaveLength(0);
      // and if the delivery were ever exhausted for a case nobody wants, no failure is opened
      await r.processor.onExhausted({ ...job, final: true }, new Error('late'));
      expect(await openFailures(assetId)).toEqual([]);
      expect((await assetRow(assetId)).processing_status).toBe('PROCESSING');
    });

    test('M2: with a duration limit, a video or audio whose length cannot be told is rejected; an image may have none', async () => {
      const r = rig();
      const c = await openCase();
      const video = await uploadAsset(c, 'video/mp4', 1000);
      r.toolkit.script(keyOf(c, video), {
        ...videoScript,
        probe: { ok: true, kind: 'video', durationSeconds: null },
      });
      await r.processor.process(await jobFor(c, video));
      expect(await assetRow(video)).toMatchObject({
        processing_status: 'REJECTED',
        processing_failure_code: 'MEDIA_UNSUPPORTED',
      });
      const audio = await uploadAsset(c, 'audio/mp4', 100, 'diagnostic_audio');
      r.toolkit.script(keyOf(c, audio, 'audio'), {
        probe: { ok: true, kind: 'audio', durationSeconds: null },
        frames: 0,
        audio: false,
      });
      await r.processor.process(await jobFor(c, audio));
      expect((await assetRow(audio)).processing_status).toBe('REJECTED');
      // nothing was extracted or sent for either, and the image (no duration by nature) passes
      expect(r.toolkit.calls.extractFrames + r.toolkit.calls.extractAudio).toBe(0);
      expect(r.provider.calls()).toBe(0);
      const photo = await uploadAsset(c, 'image/jpeg', 100);
      r.toolkit.script(keyOf(c, photo), {
        probe: { ok: true, kind: 'image', durationSeconds: null },
        frames: 0,
        audio: false,
      });
      await r.processor.process(await jobFor(c, photo));
      expect((await assetRow(photo)).processing_status).toBe('PROCESSED');
    });

    const storedSize = async (assetId: string, step: 'frames' | 'audio', index: number) =>
      (
        await db().transaction((tx) =>
          tx.query<{ size_bytes: string }>(
            'SELECT size_bytes FROM diagnosis.media_assets WHERE id = $1',
            [derivedAssetId(assetId, step, index)],
          ),
        )
      ).rows[0]?.size_bytes;

    test("M3: an encoder that is not deterministic does not strand the asset; the size recorded is the stored object's", async () => {
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      const crash = crashAfter(
        'recordMediaDerivatives',
        (i: { step: string }) => i.step === 'frames',
      );
      const r = rig({ app: crash.app });
      r.toolkit.varyBytes();
      r.toolkit.script(keyOf(c, assetId), videoScript);
      expect(await drive(r.processor, await jobFor(c, assetId), 3)).toBe('ok');
      expect(crash.crashed()).toBe(true);
      expect((await assetRow(assetId)).processing_status).toBe('PROCESSED');
      expect(await derivedCount(assetId)).toBe(3);
      // the first run wrote 10 + 100 and 11 + 100 bytes; the second run's bytes (10 + 200) were
      // never stored, and the row says what is in the store
      expect(await storedSize(assetId, 'frames', 0)).toBe('110');
      expect(await storedSize(assetId, 'frames', 1)).toBe('111');
      expect(await openFailures(assetId)).toEqual([]);
    });

    test('M3: a re-run that finds fewer or more frames than the crashed run records its own count; the extra stored ones stay unrecorded', async () => {
      const c = await openCase();
      const fewer = await uploadAsset(c, 'video/mp4', 1000);
      const more = await uploadAsset(c, 'video/mp4', 1000);
      const crash = crashAfter(
        'recordMediaDerivatives',
        (i: { step: string }) => i.step === 'frames',
      );
      const r = rig({ app: crash.app });
      r.toolkit.script(keyOf(c, fewer), { ...videoScript, frames: 3 });
      const jobFewer = await jobFor(c, fewer);
      await expect(r.processor.process(jobFewer)).rejects.toThrow();
      // the toolkit now finds two frames: it records two, the third object stays stored, unrecorded
      r.toolkit.script(keyOf(c, fewer), { ...videoScript, frames: 2 });
      await r.processor.process({ ...jobFewer, attempt: 2 });
      expect((await assetRow(fewer)).processing_status).toBe('PROCESSED');
      expect(await derivedCount(fewer)).toBe(3); // 2 frames + the audio
      expect(r.writtenKeys()).toContain(keyOf(c, derivedAssetId(fewer, 'frames', 2), 'frames'));
      // the other way: a second crash, then more frames
      const crash2 = crashAfter(
        'recordMediaDerivatives',
        (i: { step: string }) => i.step === 'frames',
      );
      const r2 = rig({ app: crash2.app });
      r2.toolkit.script(keyOf(c, more), { ...videoScript, frames: 1 });
      const jobMore = await jobFor(c, more);
      await expect(r2.processor.process(jobMore)).rejects.toThrow();
      r2.toolkit.script(keyOf(c, more), { ...videoScript, frames: 3 });
      await r2.processor.process({ ...jobMore, attempt: 2 });
      expect(await derivedCount(more)).toBe(4);
      expect((await assetRow(more)).processing_status).toBe('PROCESSED');
    });

    test.each([
      [
        'after the audio was recorded, before the transcription',
        'recordMediaDerivatives',
        (i: { step: string }) => i.step === 'audio',
      ],
      ['after the transcript was recorded, before the completion', 'recordTranscript', () => true],
      [
        'after the completion committed, before the job ended',
        'completeMediaProcessing',
        () => true,
      ],
    ] as const)(
      'M3 and AC-04: a crash %s resumes to the one result',
      async (_name, method, match) => {
        const c = await openCase();
        const assetId = await uploadAsset(c, 'video/mp4', 1000);
        const crash = dieAfterCommit(method, match);
        const r = rig({ app: crash.app, database: crash.database });
        r.toolkit.varyBytes();
        r.toolkit.script(keyOf(c, assetId), videoScript);
        expect(await drive(r.processor, await jobFor(c, assetId), 3)).toBe('ok');
        expect(crash.died()).toBe(true);
        expect((await assetRow(assetId)).processing_status).toBe('PROCESSED');
        expect(await derivedCount(assetId)).toBe(3);
        expect(await transcriptCount(c.caseId)).toBe(1);
        expect(await completedEvents(c.caseId)).toHaveLength(1);
        expect(await openFailures(assetId)).toEqual([]);
        // the transcription ran once, whichever side of the crash it fell on
        expect(r.provider.calls()).toBe(1);
      },
    );

    test('m1: when the case or asset is gone, or the command refuses for good, the failure row is still written and exhaustion does not throw', async () => {
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      const caseGone = DIAGNOSIS_ERRORS.find((e) => e.code === 'DIAGNOSIS_CASE_NOT_FOUND');
      const refuses = DIAGNOSIS_MEDIA_JOB_ERRORS.find(
        (e) => e.code === 'DIAGNOSIS_MEDIA_NOT_PROCESSING',
      );
      if (caseGone === undefined || refuses === undefined)
        throw new Error('error definitions moved');
      // the command refuses permanently
      const refusing = {
        ...diagnosis,
        commands: {
          ...diagnosis.commands,
          completeMediaProcessing: () => Promise.reject(new AppError(refuses)),
        },
      } as DiagnosisApplication;
      const r = rig({ app: refusing });
      r.toolkit.script(keyOf(c, assetId), videoScript);
      r.toolkit.failNext('probe', 5);
      expect(await drive(r.processor, await jobFor(c, assetId), 2)).toBe('exhausted');
      expect(await openFailures(assetId)).toEqual([
        expect.objectContaining({ job_type: 'ai-media:ValidateMedia' }),
      ]);
      // the case is gone: the plan read and the command both say not found
      const d = await openCase();
      const gone = await uploadAsset(d, 'video/mp4', 1000);
      const missing = {
        ...diagnosis,
        queries: {
          ...diagnosis.queries,
          getMediaProcessingPlan: () => Promise.reject(new AppError(caseGone)),
        },
        commands: {
          ...diagnosis.commands,
          completeMediaProcessing: () => Promise.reject(new AppError(caseGone)),
        },
      } as DiagnosisApplication;
      const r2 = rig({ app: missing });
      await expect(
        r2.processor.onExhausted({ ...(await jobFor(d, gone)), final: true }, new Error('x')),
      ).resolves.toBeUndefined();
      expect(await openFailures(gone)).toHaveLength(1);
    });

    test('m1: no failure row is written for an asset that is already final', async () => {
      const r = rig();
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      r.toolkit.script(keyOf(c, assetId), videoScript);
      const job = await jobFor(c, assetId);
      await r.processor.process(job);
      await r.processor.onExhausted({ ...job, final: true }, new Error('a late exhaustion'));
      expect(await openFailures(assetId)).toEqual([]);
      expect((await assetRow(assetId)).processing_status).toBe('PROCESSED');
      expect(await completedEvents(c.caseId)).toHaveLength(1);
    });

    test('m2: a job-level timeout names the step the run was in, and a run that ends late cannot close the failure row', async () => {
      // the step bound is long here: it is the job bound (simulated) that gives up first
      const r = rig({ stepTimeoutMs: 30_000 });
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      // a video with no audio track: once released, the abandoned run can end in a success
      r.toolkit.script(keyOf(c, assetId), { ...videoScript, audio: false });
      const hang = r.toolkit.hangNext('extractAudio');
      const job = await jobFor(c, assetId);
      const running = r.processor.process(job);
      await hang.entered;
      // the event-job worker's timeout: no step, no cause of ours
      await r.processor.onExhausted({ ...job, final: true }, new AppError(EVENT_CONSUMER_TIMEOUT));
      expect(await assetRow(assetId)).toMatchObject({
        processing_status: 'FAILED',
        processing_failure_code: 'AUDIO_EXTRACTION_FAILED',
      });
      expect(await openFailures(assetId)).toEqual([
        expect.objectContaining({
          job_type: 'ai-media:ExtractAudio',
          code: 'EVENT_CONSUMER_TIMEOUT',
        }),
      ]);
      // the abandoned run now ends in success: it must not close the row it did not open
      hang.release('continue');
      await running;
      expect(await openFailures(assetId)).toEqual([
        expect.objectContaining({ job_type: 'ai-media:ExtractAudio' }),
      ]);
      expect((await assetRow(assetId)).processing_status).toBe('FAILED');
      expect(await completedEvents(c.caseId)).toHaveLength(1);
    });

    test('observability: a terminal failure is counted by step and the queue wait is recorded; neither carries an id', async () => {
      exporter.clear();
      const r = rig({ stepTimeoutMs: HANG_STEP_TIMEOUT_MS });
      const c = await openCase();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      r.toolkit.script(keyOf(c, assetId), videoScript);
      r.provider.hangAlways();
      await drive(r.processor, await jobFor(c, assetId), 2);
      const metrics = exporter.records.filter((x) => x.kind === 'metric');
      expect(
        metrics.filter((m) => m.name === 'diagnosis.media_jobs_exhausted').map((m) => m.labels),
      ).toEqual([{ step: 'TranscribeMedia' }]);
      const waits = metrics.filter((m) => m.name === 'diagnosis.media_job_wait');
      expect(waits).toHaveLength(1);
      expect(waits[0]?.labels).toEqual({});
      expect(JSON.stringify(metrics)).not.toContain(assetId);
    });
  });

  test('the registered actors exist for the consumer and the worker', () => {
    expect(systemActorId(MEDIA_UPLOADED_CONSUMER)).toMatch(/^[0-9a-f-]{36}$/);
    expect(systemActorId(AI_WORKER_KEY)).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('FIX-PROD-005: a tool and a transcription that fail with the transcript, the file and a link in their error', async () => {
    const c = await openCase();
    const failed: string[] = [];
    for (const failing of ['tool', 'transcription'] as const) {
      const r = rig();
      const assetId = await uploadAsset(c, 'video/mp4', 1000);
      const key = keyOf(c, assetId);
      r.toolkit.script(key, videoScript);
      const words = `"${NEEDLE_TEXT}" in ${key}, memory://${key}?signature=1`;
      const error = new Error(`cannot read ${words}`, { cause: new Error(`because of ${words}`) });
      if (failing === 'tool') r.toolkit.failNext('extractFrames', 1, error);
      else r.provider.failNext(1, error);
      const job = await jobFor(c, assetId);
      expect(await drive(r.processor, job, 1)).toBe('exhausted');
      failed.push(job.id);
    }
    const lines = sink.records.filter(
      (record) =>
        record.message === 'media job failed' && failed.some((id) => id === record.event_id),
    );
    expect(lines.map((record) => record.step)).toEqual(['ExtractFrames', 'TranscribeMedia']);
  });

  test('FIX-PROD-005: no line of this whole suite, failures included, holds a transcript, a file name or a link', () => {
    const logs = JSON.stringify(sink.records);
    expect(sink.records.length).toBeGreaterThan(100);
    for (const secret of [NEEDLE_TEXT, 'diagnostics/', 'memory://']) {
      expect(logs).not.toContain(secret);
    }
  });
});
