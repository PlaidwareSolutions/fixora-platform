import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { EvidenceKind } from '../../domain/value-objects/vocabulary.js';
import { completionEvidenceRepository as repo } from './completion-evidence-repository.js';
import {
  at,
  createWorkOrder,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './service.test-support.js';

/**
 * AC-2 of FIX-SVC-001 against a real PostgreSQL: the CompletionEvidence aggregate (decision D-13).
 * The object key is held to its work order and kind, the identity is fixed, upload facts are
 * written once, processing and deletion never move backwards, and the row is never deleted.
 */
const prefix: Record<EvidenceKind, string> = {
  BEFORE: 'before',
  AFTER: 'after',
  SCOPE_CHANGE: 'scope-change',
  COMPLETION: 'completion',
};

describe('FIX-SVC-001: the CompletionEvidence aggregate', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const direct = (sql: string, params: readonly unknown[] = []) =>
    refusal(inTx((tx) => tx.query(sql, params as never[])));
  const newEvidence = (
    workOrderId: string,
    kind: EvidenceKind = 'AFTER',
    objectKey = `work-orders/${workOrderId}/${prefix[kind]}/${newId()}.jpg`,
  ) => ({
    workOrderId,
    evidenceKind: kind,
    bucket: 'fixora-test-private',
    objectKey,
    contentType: 'image/jpeg',
    sizeBytes: 2_048,
    uploadedBy: newId(),
  });

  test('metadata is written PENDING_UPLOAD, RESTRICTED, under the undecided retention policy, for each of the four kinds', async () => {
    const workOrder = await inTx((tx) => createWorkOrder(tx));
    for (const kind of ['BEFORE', 'AFTER', 'SCOPE_CHANGE', 'COMPLETION'] as const) {
      const evidence = await inTx((tx) => repo.createEvidence(tx, newEvidence(workOrder.id, kind)));
      expect(evidence).toMatchObject({
        evidenceKind: kind,
        ownerDomain: 'service-execution',
        classification: 'RESTRICTED',
        retentionPolicy: 'SERVICE_RETENTION_UNDECIDED',
        processingStatus: 'PENDING_UPLOAD',
        deletionStatus: 'ACTIVE',
        sizeBytes: 2_048,
        uploadedAt: null,
        version: 1,
      });
      expect(await inTx((tx) => repo.loadEvidence(tx, evidence.id))).toEqual(evidence);
    }
    expect(await inTx((tx) => repo.listEvidence(tx, workOrder.id))).toHaveLength(4);
  });

  test('the object key is held to its own work order and kind, and is unique: by the repository first, by the CHECK behind it', async () => {
    const workOrder = await inTx((tx) => createWorkOrder(tx));
    const other = await inTx((tx) => createWorkOrder(tx));
    const wrongKeys = [
      `work-orders/${other.id}/after/photo.jpg`,
      `work-orders/${workOrder.id}/before/photo.jpg`,
      `work-orders/${workOrder.id}/after/../photo.jpg`,
      `work-orders/${workOrder.id}/after/${'a'.repeat(201)}`,
      `diagnostics/${workOrder.id}/original/photo.jpg`,
    ];
    for (const objectKey of wrongKeys) {
      await expect(
        inTx((tx) => repo.createEvidence(tx, newEvidence(workOrder.id, 'AFTER', objectKey))),
        objectKey,
      ).rejects.toThrow(TypeError);
      expect(
        await direct(
          `INSERT INTO service.completion_evidence
             (work_order_id, evidence_kind, bucket, object_key, content_type, size_bytes, uploaded_by)
           VALUES ($1, 'AFTER', 'fixora-test-private', $2, 'image/jpeg', 1, $3)`,
          [workOrder.id, objectKey, newId()],
        ),
        objectKey,
      ).toMatchObject({ constraint: 'completion_evidence_object_key_check' });
    }
    // the longest name both accept
    await inTx((tx) =>
      repo.createEvidence(
        tx,
        newEvidence(workOrder.id, 'AFTER', `work-orders/${workOrder.id}/after/${'a'.repeat(200)}`),
      ),
    );
    const key = `work-orders/${workOrder.id}/after/photo.jpg`;
    await inTx((tx) => repo.createEvidence(tx, newEvidence(workOrder.id, 'AFTER', key)));
    expect(
      await refusal(inTx((tx) => repo.createEvidence(tx, newEvidence(workOrder.id, 'AFTER', key)))),
    ).toEqual({ code: 'SERVICE_WRITE_CONFLICT', constraint: 'completion_evidence_object_key_key' });
  });

  test('the bucket, the media type and the checksum have one shape (review m15)', async () => {
    const workOrder = await inTx((tx) => createWorkOrder(tx));
    const insert = (bucket: string, contentType: string, checksum: string | null) =>
      direct(
        `INSERT INTO service.completion_evidence
           (work_order_id, evidence_kind, bucket, object_key, content_type, size_bytes, uploaded_by,
            checksum)
         VALUES ($1, 'AFTER', $2, $3, $4, 1, $5, $6)`,
        [
          workOrder.id,
          bucket,
          `work-orders/${workOrder.id}/after/${newId()}`,
          contentType,
          newId(),
          checksum,
        ],
      );
    expect(await insert('Fixora_Bucket', 'image/jpeg', null)).toMatchObject({
      constraint: 'completion_evidence_bucket_check',
    });
    expect(await insert('fixora-test-private', 'image', null)).toMatchObject({
      constraint: 'completion_evidence_content_type_check',
    });
    expect(await insert('fixora-test-private', 'image/jpeg', 'bad\u0001sum')).toMatchObject({
      constraint: 'completion_evidence_checksum_check',
    });
    expect(await insert('fixora-test-private', 'image/jpeg', '')).toMatchObject({
      constraint: 'completion_evidence_checksum_check',
    });
  });

  test('an upload is confirmed and verified under the version; an omitted field keeps its value; a stale save conflicts', async () => {
    const workOrder = await inTx((tx) => createWorkOrder(tx));
    const created = await inTx((tx) => repo.createEvidence(tx, newEvidence(workOrder.id)));
    const uploaded = await inTx((tx) =>
      repo.saveEvidence(tx, {
        id: created.id,
        version: 1,
        processingStatus: 'UPLOADED',
        uploadedAt: later(1),
        checksum: 'sha256:00ff',
      }),
    );
    expect(uploaded).toMatchObject({
      processingStatus: 'UPLOADED',
      uploadedAt: later(1),
      checksum: 'sha256:00ff',
      version: 2,
    });
    const verified = await inTx((tx) =>
      repo.saveEvidence(tx, { id: created.id, version: 2, verifiedAt: later(2) }),
    );
    expect(verified).toMatchObject({
      processingStatus: 'UPLOADED',
      uploadedAt: later(1),
      verifiedAt: later(2),
      checksum: 'sha256:00ff',
      version: 3,
    });
    expect(
      (
        await refusal(
          inTx((tx) => repo.saveEvidence(tx, { id: created.id, version: 1, verifiedAt: later(3) })),
        )
      ).code,
    ).toBe('VERSION_CONFLICT');
    expect(
      (await refusal(inTx((tx) => repo.saveEvidence(tx, { id: newId(), version: 1 })))).code,
    ).toBe('SERVICE_COMPLETION_EVIDENCE_NOT_FOUND');
  });

  test('two racing confirmations at one version: exactly one is stored', async () => {
    const workOrder = await inTx((tx) => createWorkOrder(tx));
    const created = await inTx((tx) => repo.createEvidence(tx, newEvidence(workOrder.id)));
    const outcomes = await Promise.allSettled(
      [1, 2].map((n) =>
        db().transaction((tx) =>
          repo.saveEvidence(tx, {
            id: created.id,
            version: 1,
            processingStatus: 'UPLOADED',
            uploadedAt: later(n),
          }),
        ),
      ),
    );
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect((await inTx((tx) => repo.loadEvidence(tx, created.id)))?.version).toBe(2);
  });

  test('upload facts are written once; processing and deletion never go back', async () => {
    const workOrder = await inTx((tx) => createWorkOrder(tx));
    const created = await inTx((tx) => repo.createEvidence(tx, newEvidence(workOrder.id)));
    const uploaded = await inTx((tx) =>
      repo.saveEvidence(tx, {
        id: created.id,
        version: 1,
        processingStatus: 'UPLOADED',
        uploadedAt: later(1),
        checksum: 'sha256:00ff',
      }),
    );
    const save = (fields: Parameters<typeof repo.saveEvidence>[1]) =>
      refusal(inTx((tx) => repo.saveEvidence(tx, fields)));
    expect(await save({ id: created.id, version: 2, uploadedAt: later(5) })).toEqual({
      code: 'SERVICE_WRITE_CONFLICT',
      constraint: 'completion_evidence_upload_fixed',
    });
    expect(await save({ id: created.id, version: 2, checksum: 'sha256:aaaa' })).toMatchObject({
      constraint: 'completion_evidence_upload_fixed',
    });
    expect(await save({ id: created.id, version: 2, processingStatus: 'PENDING_UPLOAD' })).toEqual({
      code: 'SERVICE_WRITE_CONFLICT',
      constraint: 'completion_evidence_processing_fixed',
    });
    const rejected = await inTx((tx) =>
      repo.saveEvidence(tx, {
        id: created.id,
        version: uploaded.version,
        processingStatus: 'REJECTED',
      }),
    );
    expect(
      await save({ id: created.id, version: rejected.version, processingStatus: 'UPLOADED' }),
    ).toMatchObject({ constraint: 'completion_evidence_processing_fixed' });
    const deleted = await inTx((tx) =>
      repo.saveEvidence(tx, {
        id: created.id,
        version: rejected.version,
        deletionStatus: 'DELETED',
      }),
    );
    expect(
      await save({ id: created.id, version: deleted.version, deletionStatus: 'ACTIVE' }),
    ).toEqual({ code: 'SERVICE_WRITE_CONFLICT', constraint: 'completion_evidence_deleted_fixed' });
  });

  test('verification follows the upload; an UPLOADED object has its upload time; the identity and classification are fixed; rows are never deleted', async () => {
    const workOrder = await inTx((tx) => createWorkOrder(tx));
    const created = await inTx((tx) => repo.createEvidence(tx, newEvidence(workOrder.id)));
    expect(
      await refusal(
        inTx((tx) => repo.saveEvidence(tx, { id: created.id, version: 1, verifiedAt: at })),
      ),
    ).toMatchObject({ constraint: 'completion_evidence_verified_after_upload_check' });
    expect(
      await refusal(
        inTx((tx) =>
          repo.saveEvidence(tx, { id: created.id, version: 1, processingStatus: 'UPLOADED' }),
        ),
      ),
    ).toMatchObject({ constraint: 'completion_evidence_uploaded_status_check' });
    for (const [column, value] of [
      ['size_bytes', '1'],
      ['content_type', 'image/png'],
      ['uploaded_by', newId()],
      ['bucket', 'another-bucket'],
    ] as const) {
      expect(
        await direct(`UPDATE service.completion_evidence SET ${column} = $2 WHERE id = $1`, [
          created.id,
          value,
        ]),
        column,
      ).toMatchObject({ constraint: 'completion_evidence_identity_fixed' });
    }
    // the guard fixes the classification of a stored row; the CHECK refuses any other on insert
    expect(
      await direct(
        `UPDATE service.completion_evidence SET classification = 'CONFIDENTIAL' WHERE id = $1`,
        [created.id],
      ),
    ).toMatchObject({ constraint: 'completion_evidence_identity_fixed' });
    expect(
      await direct(
        `INSERT INTO service.completion_evidence
           (work_order_id, evidence_kind, bucket, object_key, content_type, size_bytes, uploaded_by,
            classification)
         VALUES ($1, 'AFTER', 'fixora-test-private', $2, 'image/jpeg', 1, $3, 'CONFIDENTIAL')`,
        [workOrder.id, `work-orders/${workOrder.id}/after/lowered.jpg`, newId()],
      ),
    ).toMatchObject({ constraint: 'completion_evidence_classification_check' });
    expect(
      await direct(
        `INSERT INTO service.completion_evidence
           (work_order_id, evidence_kind, bucket, object_key, content_type, size_bytes, uploaded_by)
         VALUES ($1, 'AFTER', 'fixora-test-private', $2, 'image/jpeg', 0, $3)`,
        [workOrder.id, `work-orders/${workOrder.id}/after/empty.jpg`, newId()],
      ),
    ).toMatchObject({ constraint: 'completion_evidence_size_bytes_check' });
    expect(
      await direct('DELETE FROM service.completion_evidence WHERE id = $1', [created.id]),
    ).toMatchObject({ constraint: 'completion_evidence_no_delete' });
    expect(await direct('TRUNCATE service.completion_evidence')).toEqual({
      code: 'DATABASE_CONSTRAINT_VIOLATION',
      constraint: 'completion_evidence_no_delete',
    });
  });
});
