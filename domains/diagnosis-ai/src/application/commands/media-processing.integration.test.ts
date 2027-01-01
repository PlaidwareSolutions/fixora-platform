import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { consumeOnce } from '@fixora/platform-idempotency';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import type { Outbox } from '@fixora/platform-outbox';
import { type OutboxEventRow, readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  MEDIA_UPLOADED_CONSUMER,
  type MediaLimits,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
  derivedAssetId,
  transcriptId,
} from '../../contracts/application.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  newId,
  openTestDatabase,
  registerVersions,
  rejection,
  testOutbox,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { confirmed } from './safety-answers.test-support.js';

/**
 * FIX-DIAG-006 on a real PostgreSQL: the admission consumer, the four media commands and their
 * events (plan D-2 to D-7, D-12). Limits are test-configured (OD-W2-02 stays a placeholder).
 */
const UPLOAD_LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4', 'image/jpeg', 'video/x-fixture'],
  maxSizeBytes: 1_000_000,
  maxAssetsPerCase: 2,
  maxDurationSeconds: 60,
};
/** What the worker enforces afterwards: narrower than what the upload accepted (a limit tightened). */
const PROCESSING_LIMITS: MediaLimits = {
  allowedContentTypes: ['video/mp4', 'audio/mp4', 'image/jpeg'],
  maxSizeBytes: 2_000,
  maxPhotoSizeBytes: 1_500,
  maxAssetsPerCase: 2,
  maxDurationSeconds: 60,
};
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
const consumer = { type: 'system', id: systemActorId(MEDIA_UPLOADED_CONSUMER) } as const;
const NEEDLE_TEXT = 'needle-transcript-the-boiler-is-banging';

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}

describe('FIX-DIAG-006 media processing commands', () => {
  let handle: TestHandle | undefined;
  const consent = createStaticMediaConsent();
  const safety = createStaticSafetyPolicy();
  const store = createMemoryObjectStore();
  const identity = {
    service_name: 'fixora-ai-worker',
    service_version: 'test',
    environment: 'development',
  } as const;
  const sink = createMemorySink();
  const audited: unknown[] = [];
  const logger = createLogger({ identity, sink, level: 'debug' });
  const telemetry = createTelemetry({ identity, exporter: createMemoryExporter() });
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const make = (limits: MediaLimits | null, outbox: Outbox = testOutbox()): DiagnosisApplication =>
    createDiagnosisApplication({
      database: db(),
      logger,
      telemetry,
      outbox,
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null },
        mediaLimits: limits,
      },
      consent,
      safety,
      objectStore: store,
      audit: (tx, input) => {
        audited.push(input);
        return recordAuditEvent(tx, input);
      },
    });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  let upload!: DiagnosisApplication;
  let process!: DiagnosisApplication;

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    upload = make(UPLOAD_LIMITS);
    process = make(PROCESSING_LIMITS);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  async function openCase() {
    const userId = newId();
    consent.grant(userId, { mediaCapture: true, audioNarration: true });
    const created = await inTx((tx) =>
      upload.commands
        .createDiagnosticCase(tx, {
          actor: { type: 'user', userId },
          body: {},
          propertyContext: {
            propertyId: newId(),
            householdId: newId(),
            version: 1,
            scope: { geography: { country: 'US', state: 'TX', market: 'houston' } },
            archived: false,
            hasEquipment: () => Promise.resolve(true),
          },
        })
        .then(confirmed(tx)),
    );
    return { userId, caseId: created.data.diagnostic_case_id };
  }

  /** A verified upload of the given type and size: the request, the object, the confirmation. */
  async function uploadAsset(
    c: { userId: string; caseId: string },
    contentType: string,
    sizeBytes: number,
    purpose: 'diagnostic_original' | 'diagnostic_audio' = 'diagnostic_original',
  ): Promise<string> {
    const user = { type: 'user', userId: c.userId } as const;
    const asked = await inTx((tx) =>
      upload.commands.requestMediaUpload(tx, {
        propertyContext: {
          propertyId: '00000000-0000-4000-8000-0000000000aa',
          householdId: null,
          version: 1,
          scope: { geography: {} },
          archived: false,
          hasEquipment: () => Promise.resolve(true),
        },
        actor: user,
        operationId: newId(),
        caseId: c.caseId,
        body: { content_type: contentType, size_bytes: sizeBytes, purpose },
      }),
    );
    const cls = purpose === 'diagnostic_audio' ? 'audio' : 'original';
    store.put(`diagnostics/${c.caseId}/${cls}/${asked.data.asset_id}`, { contentType, sizeBytes });
    await inTx((tx) =>
      upload.commands.confirmMediaUpload(tx, {
        actor: user,
        operationId: newId(),
        caseId: c.caseId,
        assetId: asked.data.asset_id,
      }),
    );
    return asked.data.asset_id;
  }

  const begin = (
    app: DiagnosisApplication,
    c: { caseId: string },
    assetId: string,
    actor: typeof consumer | typeof worker = consumer,
  ) =>
    inTx((tx) =>
      app.commands.beginMediaProcessing(tx, {
        actor,
        operationId: newId(),
        caseId: c.caseId,
        assetId,
      }),
    );
  const complete = (
    app: DiagnosisApplication,
    c: { caseId: string },
    assetId: string,
    result: Parameters<DiagnosisApplication['commands']['completeMediaProcessing']>[1]['result'],
  ) =>
    inTx((tx) =>
      app.commands.completeMediaProcessing(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        assetId,
        result,
      }),
    );
  const events = async (caseId: string, type: string): Promise<readonly OutboxEventRow[]> =>
    (await readOutboxEvents(db(), { aggregateId: caseId })).filter((r) =>
      r.event_type.endsWith(type),
    );
  const rowOf = async (assetId: string) =>
    must(
      (
        await db().transaction((tx) =>
          tx.query<{
            processing_status: string;
            processing_failure_code: string | null;
            retention_policy: string;
            source_asset_id: string | null;
          }>(
            'SELECT processing_status, processing_failure_code, retention_policy, source_asset_id FROM diagnosis.media_assets WHERE id = $1',
            [assetId],
          ),
        )
      ).rows[0],
    );
  const versionOf = async (caseId: string): Promise<number> =>
    must(
      (
        await db().transaction((tx) =>
          tx.query<{ version: number }>(
            'SELECT version FROM diagnosis.diagnostic_cases WHERE id = $1',
            [caseId],
          ),
        )
      ).rows[0],
    ).version;

  test('the admission moves an uploaded video to PROCESSING, appends no event, and a resumed call changes nothing', async () => {
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 1000);
    const before = await events(c.caseId, 'media_processing_completed');
    const first = await begin(process, c, assetId);
    expect(first.data).toMatchObject({ decision: 'process', status: 'PROCESSING', code: null });
    expect(first.outcome).toBe('changed');
    const version = await versionOf(c.caseId);
    const again = await begin(process, c, assetId);
    expect(again.data.decision).toBe('process');
    expect(again.outcome).toBe('unchanged');
    expect(await versionOf(c.caseId)).toBe(version);
    expect(await events(c.caseId, 'media_processing_completed')).toEqual(before);
    expect((await rowOf(assetId)).processing_status).toBe('PROCESSING');
  });

  test('B-17: a photo accepted before the limit of a photo is still processed: nobody could replace it', async () => {
    const c = await openCase();
    // over the limit of a photo, and within the general one
    const assetId = await uploadAsset(c, 'image/jpeg', 1_501);
    expect((await begin(process, c, assetId)).data).toMatchObject({ decision: 'process' });
  });

  test.each([
    ['a type outside the allowed list', 'video/x-fixture', 1000, 'MEDIA_TYPE_NOT_ALLOWED'],
    ['a size over the limit', 'video/mp4', 5000, 'MEDIA_TOO_LARGE'],
    ['a photo over the general limit', 'image/jpeg', 2001, 'MEDIA_TOO_LARGE'],
  ])(
    'AC-03: %s is REJECTED with a closed code and the event, by the stored row alone',
    async (_n, type, size, code) => {
      const c = await openCase();
      const assetId = await uploadAsset(c, type, size);
      const done = await begin(process, c, assetId);
      expect(done.data).toMatchObject({ decision: 'rejected', status: 'REJECTED', code });
      expect(await rowOf(assetId)).toMatchObject({
        processing_status: 'REJECTED',
        processing_failure_code: code,
      });
      const rows = await events(c.caseId, 'media_processing_completed');
      expect(rows).toHaveLength(1);
      expect(must(rows[0]).payload_json).toMatchObject({
        media_asset_id: assetId,
        object_class: 'original',
        processing_status: 'REJECTED',
        failure_code: code,
      });
      expect(must(rows[0]).actor_id).toBe(consumer.id);
      // a rejected asset stays rejected: a repeat writes nothing and appends nothing
      const repeat = await begin(process, c, assetId);
      expect(repeat.data.decision).toBe('final');
      expect(await events(c.caseId, 'media_processing_completed')).toHaveLength(1);
    },
  );

  test('AC-03: an asset of another case is refused and nothing of either case changes', async () => {
    const mine = await openCase();
    const theirs = await openCase();
    const foreign = await uploadAsset(theirs, 'video/mp4', 1000);
    const mineVersion = await versionOf(mine.caseId);
    const theirVersion = await versionOf(theirs.caseId);
    const error = await appRejection(begin(process, mine, foreign));
    expect(error.code).toBe('DIAGNOSIS_MEDIA_NOT_FOUND');
    expect(await versionOf(mine.caseId)).toBe(mineVersion);
    expect(await versionOf(theirs.caseId)).toBe(theirVersion);
    expect((await rowOf(foreign)).processing_status).toBe('UPLOADED');
    expect(await events(mine.caseId, 'media_processing_completed')).toHaveLength(0);
    expect(await events(theirs.caseId, 'media_processing_completed')).toHaveLength(0);
  });

  test('with no governed limit the admission refuses and nothing changes (OD-W2-02 placeholder)', async () => {
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 1000);
    const error = await appRejection(begin(make(null), c, assetId));
    expect(error.code).toBe('DIAGNOSIS_MEDIA_LIMITS_NOT_SET');
    expect((await rowOf(assetId)).processing_status).toBe('UPLOADED');
  });

  test('only the registered actors run each command', async () => {
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 1000);
    await expect(begin(process, c, assetId, worker)).rejects.toThrow(/diagnosis\.media-uploaded/);
    await expect(
      inTx((tx) =>
        process.commands.completeMediaProcessing(tx, {
          actor: consumer,
          operationId: newId(),
          caseId: c.caseId,
          assetId,
          result: { kind: 'processed' },
        }),
      ),
    ).rejects.toThrow(/diagnosis\.ai-worker/);
    await expect(
      inTx((tx) =>
        process.commands.beginMediaProcessing(tx, {
          actor: { type: 'system', id: newId() },
          operationId: newId(),
          caseId: c.caseId,
          assetId,
        }),
      ),
    ).rejects.toThrow(TypeError);
  });

  test('AC-04: derivatives are recorded once; a repeat names the same rows; different content is refused; they stay out of the homeowner view and the limits', async () => {
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 1000);
    await begin(process, c, assetId);
    const frames = {
      actor: worker,
      operationId: newId(),
      caseId: c.caseId,
      assetId,
      step: 'frames' as const,
      outputs: [
        { index: 0, contentType: 'image/jpeg', sizeBytes: 10 },
        { index: 1, contentType: 'image/jpeg', sizeBytes: 11 },
      ],
    };
    const first = await inTx((tx) => process.commands.recordMediaDerivatives(tx, frames));
    expect(first.outcome).toBe('changed');
    expect(first.data.derived_asset_ids).toEqual([
      derivedAssetId(assetId, 'frames', 0),
      derivedAssetId(assetId, 'frames', 1),
    ]);
    const version = await versionOf(c.caseId);
    const repeat = await inTx((tx) => process.commands.recordMediaDerivatives(tx, frames));
    expect(repeat.outcome).toBe('unchanged');
    expect(repeat.data.derived_asset_ids).toEqual(first.data.derived_asset_ids);
    expect(await versionOf(c.caseId)).toBe(version);
    const changed = await rejection(
      inTx((tx) =>
        process.commands.recordMediaDerivatives(tx, {
          ...frames,
          outputs: [{ index: 0, contentType: 'image/jpeg', sizeBytes: 99 }],
        }),
      ),
    );
    expect(isAppError(changed) && changed.code).toBe('DIAGNOSIS_MEDIA_OUTPUT_MISMATCH');
    const audio = await inTx((tx) =>
      process.commands.recordMediaDerivatives(tx, {
        ...frames,
        step: 'audio',
        outputs: [{ index: 0, contentType: 'audio/mp4', sizeBytes: 20 }],
      }),
    );
    const frameRow = await rowOf(derivedAssetId(assetId, 'frames', 0));
    expect(frameRow).toMatchObject({
      processing_status: 'PROCESSED',
      retention_policy: 'DIAGNOSTIC_DERIVED',
      source_asset_id: assetId,
    });
    // the extracted audio is raw media by the default reading of OD-DIAG-001-02
    expect(await rowOf(must(audio.data.derived_asset_ids[0]))).toMatchObject({
      retention_policy: 'DIAGNOSTIC_RAW_MEDIA',
      source_asset_id: assetId,
    });
    const view = await upload.queries.getDiagnosticCase(c.caseId);
    expect(view.media.map((m) => m.asset_id)).toEqual([assetId]);
    // two derived objects and a video: the case still has room under maxAssetsPerCase = 2
    await uploadAsset(c, 'video/mp4', 1000);
  });

  test('derivatives need a video that is being processed', async () => {
    const c = await openCase();
    const photo = await uploadAsset(c, 'image/jpeg', 100);
    await begin(process, c, photo);
    const bad = await appRejection(
      inTx((tx) =>
        process.commands.recordMediaDerivatives(tx, {
          actor: worker,
          operationId: newId(),
          caseId: c.caseId,
          assetId: photo,
          step: 'frames',
          outputs: [{ index: 0, contentType: 'image/jpeg', sizeBytes: 5 }],
        }),
      ),
    );
    expect(bad.code).toBe('DIAGNOSIS_MEDIA_NOT_PROCESSING');
    const notAdmitted = await uploadAsset(c, 'video/mp4', 100);
    const early = await appRejection(
      inTx((tx) =>
        process.commands.recordMediaDerivatives(tx, {
          actor: worker,
          operationId: newId(),
          caseId: c.caseId,
          assetId: notAdmitted,
          step: 'frames',
          outputs: [{ index: 0, contentType: 'image/jpeg', sizeBytes: 5 }],
        }),
      ),
    );
    expect(early.code).toBe('DIAGNOSIS_MEDIA_NOT_PROCESSING');
  });

  test('AC-04: a transcript is stored once with its model version, and its text reaches no event, audit row or log', async () => {
    const c = await openCase();
    const audioId = await uploadAsset(c, 'audio/mp4', 500, 'diagnostic_audio');
    await begin(process, c, audioId);
    const versions = await inTx((tx) => registerVersions(tx));
    const input = {
      actor: worker,
      operationId: newId(),
      caseId: c.caseId,
      assetId: audioId,
      audioAssetId: audioId,
      modelVersionId: versions.modelVersionId,
      text: NEEDLE_TEXT,
      confidence: 0.5,
    };
    const first = await inTx((tx) => process.commands.recordTranscript(tx, input));
    expect(first.outcome).toBe('created');
    expect(first.data.transcript_id).toBe(transcriptId(audioId));
    const second = await inTx((tx) => process.commands.recordTranscript(tx, input));
    expect(second.outcome).toBe('unchanged');
    const stored = await db().transaction((tx) =>
      tx.query<{ n: string }>(
        'SELECT count(*) AS n FROM diagnosis.transcripts WHERE media_asset_id = $1',
        [audioId],
      ),
    );
    expect(must(stored.rows[0]).n).toBe('1');
    // a stored transcript is never replaced: a repeat with other text is the same one, unchanged
    const other = await inTx((tx) =>
      process.commands.recordTranscript(tx, { ...input, text: 'a different text' }),
    );
    expect(other.outcome).toBe('unchanged');
    const text = await db().transaction((tx) =>
      tx.query<{ transcript_text: string }>(
        'SELECT transcript_text FROM diagnosis.transcripts WHERE media_asset_id = $1',
        [audioId],
      ),
    );
    expect(must(text.rows[0]).transcript_text).toBe(NEEDLE_TEXT);
    const all = JSON.stringify([
      (await readOutboxEvents(db(), { aggregateId: c.caseId })).map((r) => r.payload_json),
      audited,
      sink.records,
    ]);
    expect(all).not.toContain(NEEDLE_TEXT);
  });

  test('m5: no invented cap on the transcript length, and the plan names the case status for the jobs', async () => {
    const c = await openCase();
    const audioId = await uploadAsset(c, 'audio/mp4', 500, 'diagnostic_audio');
    await begin(process, c, audioId);
    const versions = await inTx((tx) => registerVersions(tx));
    const long = 'x'.repeat(250_000);
    const done = await inTx((tx) =>
      process.commands.recordTranscript(tx, {
        actor: worker,
        operationId: newId(),
        caseId: c.caseId,
        assetId: audioId,
        audioAssetId: audioId,
        modelVersionId: versions.modelVersionId,
        text: long,
        confidence: null,
      }),
    );
    expect(done.outcome).toBe('created');
    const empty = await appRejection(
      inTx((tx) =>
        process.commands.recordTranscript(tx, {
          actor: worker,
          operationId: newId(),
          caseId: c.caseId,
          assetId: audioId,
          audioAssetId: audioId,
          modelVersionId: versions.modelVersionId,
          text: '',
          confidence: null,
        }),
      ),
    );
    expect(empty.code).toBe('DIAGNOSIS_REQUEST_INVALID');
    const plan = await process.queries.getMediaProcessingPlan({
      actor: worker,
      caseId: c.caseId,
      assetId: audioId,
    });
    expect(plan.case_status).toBe('DRAFT');
  });

  test('a transcript needs a registered model version and an audio asset of the processed upload', async () => {
    const c = await openCase();
    const audioId = await uploadAsset(c, 'audio/mp4', 500, 'diagnostic_audio');
    const video = await uploadAsset(c, 'video/mp4', 500);
    await begin(process, c, audioId);
    await begin(process, c, video);
    const base = {
      actor: worker,
      operationId: newId(),
      caseId: c.caseId,
      assetId: audioId,
      audioAssetId: audioId,
      text: 'hello',
      confidence: null,
    };
    const noModel = await appRejection(
      inTx((tx) => process.commands.recordTranscript(tx, { ...base, modelVersionId: newId() })),
    );
    expect(noModel.code).toBe('DIAGNOSIS_MODEL_VERSION_NOT_FOUND');
    const versions = await inTx((tx) => registerVersions(tx));
    const foreignAudio = await appRejection(
      inTx((tx) =>
        process.commands.recordTranscript(tx, {
          ...base,
          assetId: video,
          modelVersionId: versions.modelVersionId,
        }),
      ),
    );
    expect(foreignAudio.code).toBe('DIAGNOSIS_MEDIA_NOT_FOUND');
  });

  test('AC-04: completion appends one event; a repeat and a different final status change nothing', async () => {
    const c = await openCase();
    const photo = await uploadAsset(c, 'image/jpeg', 100);
    expect((await rowOf(photo)).retention_policy).toBe('DIAGNOSTIC_RAW_MEDIA');
    await begin(process, c, photo);
    const done = await complete(process, c, photo, { kind: 'processed' });
    expect(done.data).toMatchObject({ decision: 'final', status: 'PROCESSED', code: null });
    // a photo is kept with the home record, not as raw media
    expect(await rowOf(photo)).toMatchObject({
      processing_status: 'PROCESSED',
      retention_policy: 'DIAGNOSTIC_DERIVED',
    });
    const rows = await events(c.caseId, 'media_processing_completed');
    expect(rows).toHaveLength(1);
    expect(must(rows[0]).actor_id).toBe(worker.id);
    const repeat = await complete(process, c, photo, { kind: 'processed' });
    expect(repeat.outcome).toBe('unchanged');
    const other = await complete(process, c, photo, { kind: 'failed', step: 'TranscribeMedia' });
    expect(other.outcome).toBe('unchanged');
    expect((await rowOf(photo)).processing_status).toBe('PROCESSED');
    expect(await events(c.caseId, 'media_processing_completed')).toHaveLength(1);
  });

  test('rejection by the object, and the terminal failure of each step, store their closed codes', async () => {
    const c = await openCase();
    const corrupt = await uploadAsset(c, 'video/mp4', 100);
    await begin(process, c, corrupt);
    await complete(process, c, corrupt, { kind: 'rejected', code: 'MEDIA_CORRUPT' });
    expect(await rowOf(corrupt)).toMatchObject({
      processing_status: 'REJECTED',
      processing_failure_code: 'MEDIA_CORRUPT',
    });
    const failing = await uploadAsset(c, 'video/mp4', 100);
    await begin(process, c, failing);
    await complete(process, c, failing, { kind: 'failed', step: 'TranscribeMedia' });
    expect(await rowOf(failing)).toMatchObject({
      processing_status: 'FAILED',
      processing_failure_code: 'TRANSCRIPTION_FAILED',
    });
    const payloads = (await events(c.caseId, 'media_processing_completed')).map(
      (r) => r.payload_json,
    );
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ processing_status: 'REJECTED', failure_code: 'MEDIA_CORRUPT' }),
        expect.objectContaining({
          processing_status: 'FAILED',
          failure_code: 'TRANSCRIPTION_FAILED',
        }),
      ]),
    );
    const unknownCode = await appRejection(
      complete(process, c, failing, { kind: 'rejected', code: 'NOT_A_CODE' as never }),
    );
    expect(unknownCode.code).toBe('DIAGNOSIS_REQUEST_INVALID');
  });

  test('a terminal failure may land on an asset that was never admitted', async () => {
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 100);
    const done = await complete(process, c, assetId, { kind: 'failed', step: 'ValidateMedia' });
    expect(done.data).toMatchObject({ status: 'FAILED', code: 'MEDIA_VALIDATION_FAILED' });
    expect(
      (await events(c.caseId, 'media_processing_completed')).at(-1)?.payload_json,
    ).toMatchObject({
      media_asset_id: assetId,
      processing_status: 'FAILED',
    });
  });

  test('atomicity: a failing event append rolls the status change back (no event, no status)', async () => {
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 100);
    await begin(process, c, assetId);
    const failing: Outbox = {
      ...testOutbox(),
      append: () => Promise.reject(new Error('outbox down')),
    };
    const broken = make(PROCESSING_LIMITS, failing);
    await expect(complete(broken, c, assetId, { kind: 'processed' })).rejects.toThrow(
      /outbox down/,
    );
    expect((await rowOf(assetId)).processing_status).toBe('PROCESSING');
    expect(await events(c.caseId, 'media_processing_completed')).toHaveLength(0);
  });

  test('AC-04: the consumer admits a delivered MEDIA_UPLOADED once; a duplicate delivery does nothing', async () => {
    const c = await openCase();
    const assetId = await uploadAsset(c, 'video/mp4', 1000);
    const uploaded = must((await events(c.caseId, 'media_uploaded'))[0]);
    const envelope = {
      event_id: uploaded.id,
      event_type: 'fixora.diagnosis_ai.media_uploaded',
      event_version: 1,
      payload: uploaded.payload_json,
    };
    const handler = must(process.consumers.find((x) => x.name === MEDIA_UPLOADED_CONSUMER));
    expect(handler.eventType).toBe('fixora.diagnosis_ai.media_uploaded');
    const run = () =>
      inTx((tx) =>
        consumeOnce(tx, { consumer: handler.name, event: envelope }, (handlerTx) =>
          handler.handle(handlerTx, envelope as never),
        ),
      );
    expect(await run()).toMatchObject({ outcome: 'applied', result: 'applied' });
    expect((await rowOf(assetId)).processing_status).toBe('PROCESSING');
    const version = await versionOf(c.caseId);
    expect(await run()).toMatchObject({ outcome: 'duplicate' });
    expect(await versionOf(c.caseId)).toBe(version);
    // a different delivery of an asset already admitted does nothing and is skipped, not failed
    const redelivery = { ...envelope, event_id: randomUUID() };
    const skipped = await inTx((tx) => handler.handle(tx, redelivery as never));
    expect(skipped).toBe('skipped');
  });

  test('the registered consumer actor exists in the mirror at version 8 or later', () => {
    expect(SYSTEM_ACTORS.version).toBeGreaterThanOrEqual(8);
    expect(SYSTEM_ACTORS.entries.find((e) => e.key === MEDIA_UPLOADED_CONSUMER)?.kind).toBe(
      'consumer',
    );
  });
});
