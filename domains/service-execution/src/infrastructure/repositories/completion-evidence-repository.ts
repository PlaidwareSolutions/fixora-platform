import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  CompletionEvidence,
  CompletionEvidenceRepository,
} from '../../domain/aggregates/model.js';
import { SERVICE_COMPLETION_EVIDENCE_NOT_FOUND } from '../../domain/errors/service-errors.js';
import {
  assertThat,
  isBucket,
  isChecksum,
  isContentType,
  isDate,
  isPositiveInteger,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  type EvidenceDeletionStatus,
  type EvidenceKind,
  type EvidenceProcessingStatus,
  type EvidenceRetentionPolicy,
  isEvidenceDeletionStatus,
  isEvidenceKind,
  isEvidenceProcessingStatus,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, insertOne, saveVersioned } from './sql.js';

/**
 * The CompletionEvidence repository (FIX-SVC-001 decisions D-1, D-13, D-17): the metadata of a
 * private work-order object (Data Architecture sections 16 to 18), saved by compare-and-set. It
 * signs nothing, reads no object and applies no size or type limit (OD-SVC-001-01): issuing an
 * upload link is FIX-SVC-002's. The database fixes the identity, writes the upload facts once and
 * never moves processing or deletion backwards. Rows hold RESTRICTED metadata: nothing is logged.
 */

const COLUMNS = `id, work_order_id, evidence_kind, owner_domain, bucket, object_key, content_type,
  size_bytes, checksum, classification, retention_policy, deletion_status, uploaded_by,
  uploaded_at, verified_at, processing_status, version, created_at, updated_at`;

export interface CompletionEvidenceRow extends QueryRow {
  readonly id: string;
  readonly work_order_id: string;
  readonly evidence_kind: EvidenceKind;
  readonly owner_domain: 'service-execution';
  readonly bucket: string;
  readonly object_key: string;
  readonly content_type: string;
  readonly size_bytes: string | number;
  readonly checksum: string | null;
  readonly classification: 'RESTRICTED';
  readonly retention_policy: EvidenceRetentionPolicy;
  readonly deletion_status: EvidenceDeletionStatus;
  readonly uploaded_by: string;
  readonly uploaded_at: Date | null;
  readonly verified_at: Date | null;
  readonly processing_status: EvidenceProcessingStatus;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export const toCompletionEvidence = (row: CompletionEvidenceRow): CompletionEvidence =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    evidenceKind: row.evidence_kind,
    ownerDomain: row.owner_domain,
    bucket: row.bucket,
    objectKey: row.object_key,
    contentType: row.content_type,
    sizeBytes: Number(row.size_bytes),
    checksum: row.checksum,
    classification: row.classification,
    retentionPolicy: row.retention_policy,
    deletionStatus: row.deletion_status,
    uploadedBy: row.uploaded_by,
    uploadedAt: row.uploaded_at,
    verifiedAt: row.verified_at,
    processingStatus: row.processing_status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM service.completion_evidence WHERE id = $1`;
const UPDATE_SQL = `UPDATE service.completion_evidence SET
  processing_status = $2, uploaded_at = $3, verified_at = $4, checksum = $5, deletion_status = $6,
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $7 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM service.completion_evidence WHERE id = $1';

/**
 * The object key `completion_evidence_object_key_check` accepts, checked before any statement so
 * the caller gets its own TypeError rather than a rejected write: Data Architecture section 16's
 * `work-orders/{work_order_id}/{kind}/` prefix and a name of 1 to 200 safe characters.
 */
const OBJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
export const objectKeyPrefix = (workOrderId: string, kind: EvidenceKind): string =>
  `work-orders/${workOrderId}/${kind.toLowerCase().replaceAll('_', '-')}/`;
const isObjectKeyOf = (value: unknown, workOrderId: string, kind: EvidenceKind): boolean => {
  if (typeof value !== 'string') return false;
  const prefix = objectKeyPrefix(workOrderId, kind);
  return value.startsWith(prefix) && OBJECT_NAME.test(value.slice(prefix.length));
};
const dateOrNull = (value: unknown): boolean => value === null || isDate(value);

export function createCompletionEvidenceRepository(): CompletionEvidenceRepository {
  const load = async (tx: Transaction, id: string): Promise<CompletionEvidence | undefined> => {
    const row = (await tx.query<CompletionEvidenceRow>(SELECT_SQL, [id])).rows[0];
    return row === undefined ? undefined : toCompletionEvidence(row);
  };

  return Object.freeze<CompletionEvidenceRepository>({
    async createEvidence(tx: Transaction, input) {
      const operation = 'createEvidence';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isEvidenceKind(input.evidenceKind), operation, 'evidenceKind', 'a known kind');
      assertThat(isBucket(input.bucket), operation, 'bucket', 'a bucket name');
      assertThat(
        isObjectKeyOf(input.objectKey, input.workOrderId, input.evidenceKind),
        operation,
        'objectKey',
        'work-orders/{workOrderId}/{kind}/{name}',
      );
      assertThat(isContentType(input.contentType), operation, 'contentType', 'a media type');
      assertThat(isPositiveInteger(input.sizeBytes), operation, 'sizeBytes', 'a positive integer');
      assertThat(isUuid(input.uploadedBy), operation, 'uploadedBy', 'a lowercase uuid');
      const row = await insertOne<CompletionEvidenceRow>(
        tx,
        operation,
        `INSERT INTO service.completion_evidence
           (id, work_order_id, evidence_kind, bucket, object_key, content_type, size_bytes,
            uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
        [
          id,
          input.workOrderId,
          input.evidenceKind,
          input.bucket,
          input.objectKey,
          input.contentType,
          input.sizeBytes,
          input.uploadedBy,
        ],
      );
      return toCompletionEvidence(row);
    },

    async loadEvidence(tx: Transaction, id) {
      assertTransaction(tx, 'loadEvidence');
      assertThat(isUuid(id), 'loadEvidence', 'id', 'a lowercase uuid');
      return load(tx, id);
    },

    async listEvidence(tx: Transaction, workOrderId) {
      assertTransaction(tx, 'listEvidence');
      assertThat(isUuid(workOrderId), 'listEvidence', 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<CompletionEvidenceRow>(
        `SELECT ${COLUMNS} FROM service.completion_evidence WHERE work_order_id = $1
         ORDER BY created_at, id`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toCompletionEvidence));
    },

    async saveEvidence(tx: Transaction, next) {
      const operation = 'saveEvidence';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(
        next.processingStatus === undefined || isEvidenceProcessingStatus(next.processingStatus),
        operation,
        'processingStatus',
        'a known status',
      );
      assertThat(
        next.deletionStatus === undefined || isEvidenceDeletionStatus(next.deletionStatus),
        operation,
        'deletionStatus',
        'a known status',
      );
      assertThat(
        next.uploadedAt === undefined || dateOrNull(next.uploadedAt),
        operation,
        'uploadedAt',
        'a valid Date or null',
      );
      assertThat(
        next.verifiedAt === undefined || dateOrNull(next.verifiedAt),
        operation,
        'verifiedAt',
        'a valid Date or null',
      );
      assertThat(
        next.checksum === undefined || next.checksum === null || isChecksum(next.checksum),
        operation,
        'checksum',
        'a checksum or null',
      );
      // an omitted field keeps the stored value; the compare-and-set below makes the merge safe
      const stored = await load(tx, next.id);
      if (stored === undefined) throw new AppError(SERVICE_COMPLETION_EVIDENCE_NOT_FOUND);
      await saveVersioned(tx, {
        id: next.id,
        updateSql: UPDATE_SQL,
        updateParams: [
          next.id,
          next.processingStatus ?? stored.processingStatus,
          next.uploadedAt === undefined ? stored.uploadedAt : next.uploadedAt,
          next.verifiedAt === undefined ? stored.verifiedAt : next.verifiedAt,
          next.checksum === undefined ? stored.checksum : next.checksum,
          next.deletionStatus ?? stored.deletionStatus,
          next.version,
        ],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: SERVICE_COMPLETION_EVIDENCE_NOT_FOUND,
      });
      const saved = await load(tx, next.id);
      if (saved === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return saved;
    },
  });
}

export const completionEvidenceRepository: CompletionEvidenceRepository =
  createCompletionEvidenceRepository();
