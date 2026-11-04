import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { Transcript } from '../../domain/aggregates/model.js';
import { diagnosticCaseRepository as repository } from './case-repository.js';
import {
  SHA,
  appRejection,
  constraintOf,
  createCase,
  newId,
  rejection,
  registerVersions,
  type TestHandle,
  closeTestDatabase,
  openTestDatabase,
} from './diagnosis.test-support.js';

/**
 * AC-7 for the DiagnosticCase aggregate against a real PostgreSQL (FIX-DIAG-001 D-3, D-4, D-12,
 * D-14): create, load, the children round trip, compare-and-set conflict, the operation key and the
 * media identity guard. Fresh uuids per test; assertions only over the rows each test created.
 */
describe('FIX-DIAG-001 AC-7: the DiagnosticCase repository', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);
  const newMedia = (fields: Record<string, unknown> = {}) => ({
    id: newId(),
    objectClass: 'original' as const,
    bucket: 'fixture-bucket',
    contentType: 'video/mp4',
    sizeBytes: 1234,
    retentionPolicy: 'DIAGNOSTIC_RAW_MEDIA' as const,
    uploadedBy: newId(),
    ...fields,
  });

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('create: a DRAFT case at version 1 with no children, and load returns the same aggregate', async () => {
    const created = await inTx((tx) => createCase(tx));
    expect(created.case).toMatchObject({ status: 'DRAFT', version: 1 });
    expect([created.intakeAnswers, created.mediaAssets, created.transcripts]).toEqual([[], [], []]);
    expect(await inTx((tx) => repository.loadCase(tx, created.case.id))).toEqual(created);
    expect(await inTx((tx) => repository.loadCase(tx, newId()))).toBeUndefined();
  });

  test('save: the status, answers, media metadata and a transcript round trip; the version moves by one', async () => {
    const created = await inTx((tx) => createCase(tx));
    const media = newMedia();
    const versions = await inTx(registerVersions);
    const transcriptId = newId();
    const answeredAt = new Date(Date.now() - 5000);
    const saved = await inTx((tx) =>
      repository.saveCase(tx, {
        case: { id: created.case.id, status: 'SUBMITTED', version: 1 },
        intakeAnswers: [
          { questionKey: 'q.symptom', answer: { text: 'noise at night', n: 2 }, answeredAt },
          { questionKey: 'q.age', answer: 12, answeredAt },
        ],
        mediaAssets: [{ kind: 'new', asset: media }],
        transcripts: [
          {
            id: transcriptId,
            mediaAssetId: media.id,
            revision: 1,
            text: 'a short transcript',
            sourceType: 'AI_INFERRED',
            modelVersionId: versions.modelVersionId,
            confidence: 0.87345,
            recordedAt: answeredAt,
          },
        ],
      }),
    );
    expect(saved.case).toMatchObject({ status: 'SUBMITTED', version: 2 });
    expect(saved.intakeAnswers.map((a) => a.questionKey)).toEqual(['q.age', 'q.symptom']);
    expect(saved.intakeAnswers[1]?.answer).toEqual({ text: 'noise at night', n: 2 });
    expect(saved.mediaAssets[0]).toMatchObject({
      id: media.id,
      ownerDomain: 'diagnosis-ai',
      ownerEntityType: 'DiagnosticCase',
      ownerEntityId: created.case.id,
      objectKey: `diagnostics/${created.case.id}/original/${media.id}`,
      classification: 'RESTRICTED',
      deletionStatus: 'ACTIVE',
      processingStatus: 'PENDING_UPLOAD',
      uploadedAt: null,
      verifiedAt: null,
      sizeBytes: 1234,
    });
    expect(saved.transcripts[0]).toMatchObject({
      id: transcriptId,
      text: 'a short transcript',
      confidence: 0.87345,
    });
    expect(await inTx((tx) => repository.loadCase(tx, created.case.id))).toEqual(saved);
  });

  test('save: an answer is replaced in place, a media asset updated, and unnamed rows are kept', async () => {
    const created = await inTx((tx) => createCase(tx));
    const media = newMedia();
    const t0 = new Date(Date.now() - 9000);
    const first = await inTx((tx) =>
      repository.saveCase(tx, {
        case: { id: created.case.id, status: 'DRAFT', version: 1 },
        intakeAnswers: [{ questionKey: 'q.one', answer: 'a', answeredAt: t0 }],
        mediaAssets: [{ kind: 'new', asset: media }],
      }),
    );
    const uploadedAt = new Date(Date.now() - 3000);
    const second = await inTx((tx) =>
      repository.saveCase(tx, {
        case: { id: created.case.id, status: 'DRAFT', version: first.case.version },
        intakeAnswers: [{ questionKey: 'q.one', answer: 'b', answeredAt: t0 }],
        mediaAssets: [
          {
            kind: 'update',
            id: media.id,
            changes: {
              uploadedAt,
              verifiedAt: uploadedAt,
              processingStatus: 'UPLOADED',
              checksum: SHA,
            },
          },
        ],
      }),
    );
    expect(second.intakeAnswers).toHaveLength(1);
    expect(second.intakeAnswers[0]?.answer).toBe('b');
    expect(second.mediaAssets[0]).toMatchObject({
      processingStatus: 'UPLOADED',
      checksum: SHA,
      uploadedAt,
      verifiedAt: uploadedAt,
    });
    expect(second.case.version).toBe(3);
    // an update naming an asset of no case here is the caller's TypeError and rolls the save back
    const stray = await rejection(
      inTx((tx) =>
        repository.saveCase(tx, {
          case: { id: created.case.id, status: 'DRAFT', version: 3 },
          mediaAssets: [{ kind: 'update', id: newId(), changes: { processingStatus: 'FAILED' } }],
        }),
      ),
    );
    expect(stray).toBeInstanceOf(TypeError);
    expect((await inTx((tx) => repository.loadCase(tx, created.case.id)))?.case.version).toBe(3);
  });

  test('compare-and-set: a stale version is VERSION_CONFLICT with the current version and writes nothing', async () => {
    const created = await inTx((tx) => createCase(tx));
    await inTx((tx) =>
      repository.saveCase(tx, { case: { id: created.case.id, status: 'SUBMITTED', version: 1 } }),
    );
    const media = newMedia();
    const error = await appRejection(
      inTx((tx) =>
        repository.saveCase(tx, {
          case: { id: created.case.id, status: 'CANCELLED', version: 1 },
          intakeAnswers: [{ questionKey: 'q.late', answer: 'x', answeredAt: new Date() }],
          mediaAssets: [{ kind: 'new', asset: media }],
        }),
      ),
    );
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details).toEqual({ current_version: 2 });
    const after = await inTx((tx) => repository.loadCase(tx, created.case.id));
    expect(after?.case).toMatchObject({ status: 'SUBMITTED', version: 2 });
    expect([after?.intakeAnswers, after?.mediaAssets]).toEqual([[], []]);
  });

  test('two concurrent saves at one version: exactly one commits, the other is VERSION_CONFLICT', async () => {
    const created = await inTx((tx) => createCase(tx));
    const attempt = (status: 'SUBMITTED' | 'CANCELLED') =>
      inTx((tx) =>
        repository.saveCase(tx, { case: { id: created.case.id, status, version: 1 } }),
      ).then(
        () => 'committed',
        (error: unknown) => (error as { code?: string }).code,
      );
    const outcomes = (await Promise.all([attempt('SUBMITTED'), attempt('CANCELLED')])).sort();
    expect(outcomes).toEqual(['VERSION_CONFLICT', 'committed']);
    expect((await inTx((tx) => repository.loadCase(tx, created.case.id)))?.case.version).toBe(2);
  });

  test('a save of a missing case is DIAGNOSIS_CASE_NOT_FOUND; a malformed state is a TypeError before any statement', async () => {
    const missing = await appRejection(
      inTx((tx) => repository.saveCase(tx, { case: { id: newId(), status: 'DRAFT', version: 1 } })),
    );
    expect(missing.code).toBe('DIAGNOSIS_CASE_NOT_FOUND');
    for (const bad of [
      { case: { id: 'x', status: 'DRAFT', version: 1 } },
      { case: { id: newId(), status: 'SERVICE_REQUESTED', version: 1 } },
      { case: { id: newId(), status: 'DRAFT', version: 0 } },
    ]) {
      const error = await rejection(inTx((tx) => repository.saveCase(tx, bad as never)));
      expect(error).toBeInstanceOf(TypeError);
    }
  });

  test('a call outside a transaction is a TypeError: the repository opens none', async () => {
    const error = await rejection(
      Promise.resolve().then(() => repository.loadCase(db() as never, newId())),
    );
    expect(error).toBeInstanceOf(TypeError);
  });

  test('the operation key: the first record wins, a replay reports recorded false', async () => {
    const created = await inTx((tx) => createCase(tx));
    const operationId = newId();
    expect(
      await inTx((tx) =>
        repository.recordOperation(tx, created.case.id, operationId, 'SubmitDiagnosticCase'),
      ),
    ).toEqual({ recorded: true });
    expect(
      await inTx((tx) =>
        repository.recordOperation(tx, created.case.id, operationId, 'SubmitDiagnosticCase'),
      ),
    ).toEqual({ recorded: false });
    expect(
      await inTx((tx) =>
        repository.recordOperation(tx, created.case.id, newId(), 'SubmitDiagnosticCase'),
      ),
    ).toEqual({ recorded: true });
    const unknownCase = await appRejection(
      inTx((tx) => repository.recordOperation(tx, newId(), newId(), 'SubmitDiagnosticCase')),
    );
    expect(unknownCase.code).toBe('DIAGNOSIS_WRITE_REJECTED');
  });

  test('media: the object key is unique, a verification needs an upload, and the identity columns are fixed', async () => {
    const created = await inTx((tx) => createCase(tx));
    const media = newMedia();
    await inTx((tx) =>
      repository.saveCase(tx, {
        case: { id: created.case.id, status: 'DRAFT', version: 1 },
        mediaAssets: [{ kind: 'new', asset: media }],
      }),
    );
    const duplicate = await appRejection(
      inTx((tx) =>
        repository.saveCase(tx, {
          case: { id: created.case.id, status: 'DRAFT', version: 2 },
          mediaAssets: [{ kind: 'new', asset: media }],
        }),
      ),
    );
    expect(duplicate.code).toBe('DIAGNOSIS_WRITE_REJECTED');
    const early = await appRejection(
      inTx((tx) =>
        repository.saveCase(tx, {
          case: { id: created.case.id, status: 'DRAFT', version: 2 },
          mediaAssets: [{ kind: 'update', id: media.id, changes: { verifiedAt: new Date() } }],
        }),
      ),
    );
    expect(constraintOf(early)).toBe('media_assets_verified_after_upload_check');
    for (const column of ['bucket', 'object_key', 'content_type', 'owner_entity_id']) {
      const error = await rejection(
        inTx((tx) =>
          tx.query(
            `UPDATE diagnosis.media_assets SET ${column} = ${column === 'owner_entity_id' ? '$2::uuid' : `'x-' || ${column}`} WHERE id = $1`,
            column === 'owner_entity_id' ? [media.id, newId()] : [media.id],
          ),
        ),
      );
      expect(constraintOf(error), column).toBe('media_assets_identity_fixed');
    }
    const badInput = [
      newMedia({ objectClass: 'secret' }),
      newMedia({ sizeBytes: 0 }),
      newMedia({ bucket: 'UPPER' }),
      newMedia({ retentionPolicy: 'FOREVER' }),
    ];
    for (const asset of badInput) {
      const error = await rejection(
        inTx((tx) =>
          repository.saveCase(tx, {
            case: { id: created.case.id, status: 'DRAFT', version: 2 },
            mediaAssets: [{ kind: 'new', asset: asset }],
          }),
        ),
      );
      expect(error).toBeInstanceOf(TypeError);
    }
  });

  test('a transcript needs its media asset in the same case, and an AI transcript needs its model version', async () => {
    const one = await inTx((tx) => createCase(tx));
    const other = await inTx((tx) => createCase(tx));
    const media = newMedia();
    await inTx((tx) =>
      repository.saveCase(tx, {
        case: { id: one.case.id, status: 'DRAFT', version: 1 },
        mediaAssets: [{ kind: 'new', asset: media }],
      }),
    );
    const base = {
      id: newId(),
      mediaAssetId: media.id,
      revision: 1,
      text: 't',
      modelVersionId: null,
      confidence: null,
      recordedAt: new Date(),
    };
    const wrongCase = await appRejection(
      inTx((tx) =>
        repository.saveCase(tx, {
          case: { id: other.case.id, status: 'DRAFT', version: 1 },
          transcripts: [{ ...base, sourceType: 'HUMAN_REVIEWED' }],
        }),
      ),
    );
    expect(constraintOf(wrongCase)).toBe('transcripts_media_asset_fkey');
    const noModel = await appRejection(
      inTx((tx) =>
        repository.saveCase(tx, {
          case: { id: one.case.id, status: 'DRAFT', version: 2 },
          transcripts: [{ ...base, sourceType: 'AI_INFERRED' }],
        }),
      ),
    );
    expect(constraintOf(noModel)).toBe('transcripts_ai_model_check');
  });

  test('a human correction is a later revision; the AI original stays; a replay is compared, not dropped', async () => {
    const c = await inTx((tx) => createCase(tx));
    const versions = await inTx(registerVersions);
    const media = newMedia();
    const original: Transcript = {
      id: newId(),
      mediaAssetId: media.id,
      revision: 1,
      text: 'the furnace is makin a noise',
      sourceType: 'AI_INFERRED',
      modelVersionId: versions.modelVersionId,
      confidence: 0.6,
      recordedAt: new Date('2026-11-01T10:00:00.000Z'),
    };
    const correction: Transcript = {
      ...original,
      id: newId(),
      revision: 2,
      text: 'the furnace is making a noise',
      sourceType: 'HUMAN_REVIEWED',
      modelVersionId: null,
      confidence: null,
      recordedAt: new Date('2026-11-01T11:00:00.000Z'),
    };
    const save = (version: number, transcripts: Transcript[]) =>
      inTx((tx) =>
        repository.saveCase(tx, {
          case: { id: c.case.id, status: 'DRAFT', version },
          ...(version === 1 ? { mediaAssets: [{ kind: 'new' as const, asset: media }] } : {}),
          transcripts,
        }),
      );
    await save(1, [original]);
    const both = await save(2, [correction]);
    expect(both.transcripts.map((t) => [t.revision, t.sourceType, t.text])).toEqual([
      [1, 'AI_INFERRED', original.text],
      [2, 'HUMAN_REVIEWED', correction.text],
    ]);

    // the identical replay is accepted and adds nothing
    const replay = await save(3, [original, correction]);
    expect(replay.transcripts).toHaveLength(2);

    // the same id with different text is a conflict, not a silent no-op
    const changed = await appRejection(save(4, [{ ...original, text: 'something else' }]));
    expect(changed.code).toBe('DIAGNOSIS_TRANSCRIPT_CONFLICT');
    expect(changed.status).toBe(409);

    // another id claiming a revision already taken is a 409 as well
    const taken = await appRejection(save(4, [{ ...correction, id: newId(), text: 'another' }]));
    expect(taken.code).toBe('DIAGNOSIS_WRITE_CONFLICT');
    expect(constraintOf(taken)).toBe('transcripts_revision_key');
    const after = await inTx((tx) => repository.loadCase(tx, c.case.id));
    expect(after?.transcripts).toHaveLength(2);
    expect(after?.case.version).toBe(4);
  });

  test('listCasesByStatus returns the status queue oldest first', async () => {
    const a = await inTx((tx) => createCase(tx));
    const b = await inTx((tx) => createCase(tx));
    const listed = await inTx((tx) => repository.listCasesByStatus(tx, 'DRAFT', 1000));
    const ids = listed.map((c) => c.id);
    expect(ids.indexOf(a.case.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(a.case.id)).toBeLessThan(ids.indexOf(b.case.id));
    expect(listed.every((c) => c.status === 'DRAFT')).toBe(true);
  });
});
