import { randomUUID } from 'node:crypto';

import {
  type QueryParam,
  type Transaction,
  jsonParam,
  versionedUpdate,
} from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  assertThat,
  isBucket,
  isCommandName,
  isConfidence,
  isContentType,
  isDate,
  isPositiveInt,
  isRecord,
  isSizeBytes,
  isToken,
  isUuid,
  isText,
} from '../../domain/value-objects/checks.js';
import {
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_TRANSCRIPT_CONFLICT,
} from '../../domain/errors/diagnosis-errors.js';
import { mediaObjectKey } from '../../domain/value-objects/media-key.js';
import type {
  DiagnosticCase,
  DiagnosticCaseAggregate,
  DiagnosticCaseRepository,
  DiagnosticCaseState,
  MediaAssetChange,
  NewDiagnosticCase,
  NewMediaAsset,
  Transcript,
} from '../../domain/aggregates/model.js';
import {
  isCaseStatus,
  isMediaDeletionStatus,
  isMediaObjectClass,
  isMediaProcessingStatus,
  isMediaRetentionPolicy,
  isTranscriptSource,
} from '../../domain/value-objects/vocabulary.js';
import {
  type AnswerRow,
  type CaseRow,
  type MediaRow,
  type TranscriptRow,
  CASE_COLUMNS,
  MEDIA_COLUMNS,
  TRANSCRIPT_COLUMNS,
  toAnswer,
  toCase,
  toMedia,
  toTranscript,
} from './rows.js';
import { assertLimit, assertTransaction, toNumber, translateWriteFailure, write } from './sql.js';

/**
 * The DiagnosticCase repository (FIX-DIAG-001 decisions D-3, D-4, D-12, D-14, D-19): the case, its
 * intake answers, media asset metadata and transcripts over the `diagnosis` tables of migration
 * `0021`. The case row is compare-and-set first, so a stale save writes nothing; the children are
 * written under that row's lock. Server-set columns (`created_at`, `updated_at`,
 * `status_changed_at`) are written by PostgreSQL. No statement logs a parameter.
 */

export const INSERT_CASE_SQL = `INSERT INTO diagnosis.diagnostic_cases
  (id, user_id, household_id, property_id, equipment_id, status)
  VALUES ($1, $2, $3, $4, $5, 'DRAFT') RETURNING ${CASE_COLUMNS}`;
export const SELECT_CASE_SQL = `SELECT ${CASE_COLUMNS} FROM diagnosis.diagnostic_cases WHERE id = $1`;
export const UPDATE_CASE_SQL = `UPDATE diagnosis.diagnostic_cases SET status = $2,
  status_changed_at = CASE WHEN status = $2 THEN status_changed_at ELSE now() END,
  updated_at = now(), version = version + 1 WHERE id = $1 AND version = $3 RETURNING version`;
export const SELECT_CASE_VERSION_SQL =
  'SELECT version FROM diagnosis.diagnostic_cases WHERE id = $1';
const SELECT_ANSWERS_SQL = `SELECT question_key, answer, answered_at,
    question_set_id, question_set_version, earlier_answers FROM diagnosis.intake_answers
  WHERE diagnostic_case_id = $1 ORDER BY question_key COLLATE "C"`;
const SELECT_MEDIA_SQL = `SELECT ${MEDIA_COLUMNS} FROM diagnosis.media_assets
  WHERE owner_entity_id = $1 ORDER BY created_at, id`;
const SELECT_TRANSCRIPTS_SQL = `SELECT ${TRANSCRIPT_COLUMNS} FROM diagnosis.transcripts
  WHERE diagnostic_case_id = $1 ORDER BY recorded_at, id`;
const STORED_ANSWER_WORD = `CASE intake_answers.answer
      WHEN 'true'::jsonb THEN 'yes' WHEN 'false'::jsonb THEN 'no' ELSE 'unreadable' END`;
const WAS_SENT = `EXISTS (SELECT 1 FROM diagnosis.safety_checks s WHERE s.diagnostic_case_id = $1)`;
/**
 * One current answer per question. In a case that has a stored safety check, what is replaced stays
 * beside it as a word (G-HO-004-1), whatever that check said and whichever release stored it.
 */
const UPSERT_ANSWER_SQL = `INSERT INTO diagnosis.intake_answers
  (diagnostic_case_id, question_key, answer, answered_at, question_set_id, question_set_version,
   earlier_answers)
  VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN ${WAS_SENT} THEN ARRAY['unanswered'] END)
  ON CONFLICT (diagnostic_case_id, question_key)
  DO UPDATE SET answer = EXCLUDED.answer, answered_at = EXCLUDED.answered_at,
    earlier_answers = CASE WHEN intake_answers.answer IS DISTINCT FROM EXCLUDED.answer
      AND ${WAS_SENT}
      AND NOT coalesce(${STORED_ANSWER_WORD} = ANY (intake_answers.earlier_answers), false)
      THEN array_append(intake_answers.earlier_answers, ${STORED_ANSWER_WORD})
      ELSE intake_answers.earlier_answers END,
    question_set_id = EXCLUDED.question_set_id,
    question_set_version = EXCLUDED.question_set_version, updated_at = now()`;
const INSERT_MEDIA_SQL = `INSERT INTO diagnosis.media_assets
  (id, owner_entity_id, bucket, object_key, content_type, size_bytes, checksum, retention_policy, uploaded_by)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`;
/** An object the media jobs made (FIX-DIAG-006): stored already uploaded, verified and processed. */
const INSERT_DERIVED_MEDIA_SQL = `INSERT INTO diagnosis.media_assets
  (id, owner_entity_id, bucket, object_key, content_type, size_bytes, checksum, retention_policy, uploaded_by,
   source_asset_id, uploaded_at, verified_at, processing_status)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), now(), 'PROCESSED')`;
const INSERT_TRANSCRIPT_SQL = `INSERT INTO diagnosis.transcripts
  (id, diagnostic_case_id, media_asset_id, revision, transcript_text, source_type, model_version_id, confidence, recorded_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (id) DO NOTHING`;
const SELECT_TRANSCRIPT_SQL = `SELECT ${TRANSCRIPT_COLUMNS}, diagnostic_case_id FROM diagnosis.transcripts WHERE id = $1`;
export const INSERT_OPERATION_SQL = `INSERT INTO diagnosis.case_operations
  (diagnostic_case_id, operation_id, command) VALUES ($1, $2, $3)
  ON CONFLICT (diagnostic_case_id, operation_id) DO NOTHING`;
const SELECT_OPERATION_SQL = `SELECT command FROM diagnosis.case_operations
  WHERE diagnostic_case_id = $1 AND operation_id = $2`;
const LIST_BY_STATUS_SQL = `SELECT ${CASE_COLUMNS} FROM diagnosis.diagnostic_cases
  WHERE status = $1 ORDER BY created_at, id LIMIT $2`;
const LIST_OPEN_FOR_PROPERTY_SQL = `SELECT ${CASE_COLUMNS} FROM diagnosis.diagnostic_cases
  WHERE property_id = $1 AND status NOT IN ('CLOSED', 'CANCELLED')
  ORDER BY created_at DESC, id DESC LIMIT $2`;

/** The columns an update of a stored media asset may set, by field. */
const MEDIA_UPDATE_COLUMNS = Object.freeze({
  checksum: 'checksum',
  sizeBytes: 'size_bytes',
  retentionPolicy: 'retention_policy',
  deletionStatus: 'deletion_status',
  processingStatus: 'processing_status',
  uploadedAt: 'uploaded_at',
  verifiedAt: 'verified_at',
  processingFailureCode: 'processing_failure_code',
} as const);

function checkNewMedia(media: NewMediaAsset, operation: string): void {
  assertThat(isRecord(media), operation, 'a media asset', 'an object');
  assertThat(isUuid(media.id), operation, 'mediaAssets.id', 'a lowercase uuid');
  assertThat(
    isMediaObjectClass(media.objectClass),
    operation,
    'mediaAssets.objectClass',
    'a known object class',
  );
  assertThat(isBucket(media.bucket), operation, 'mediaAssets.bucket', 'a bucket name');
  assertThat(
    isContentType(media.contentType),
    operation,
    'mediaAssets.contentType',
    'a type/subtype',
  );
  assertThat(
    isSizeBytes(media.sizeBytes),
    operation,
    'mediaAssets.sizeBytes',
    'a positive integer',
  );
  assertThat(
    media.checksum === undefined || media.checksum === null || isText(media.checksum, 256),
    operation,
    'mediaAssets.checksum',
    'text of at most 256 characters or null',
  );
  assertThat(
    isMediaRetentionPolicy(media.retentionPolicy),
    operation,
    'mediaAssets.retentionPolicy',
    'a known retention policy',
  );
  assertThat(isUuid(media.uploadedBy), operation, 'mediaAssets.uploadedBy', 'a lowercase uuid');
  assertThat(
    media.derivedFrom === undefined || isUuid(media.derivedFrom),
    operation,
    'mediaAssets.derivedFrom',
    'a lowercase uuid',
  );
}

function mediaUpdate(
  change: Extract<MediaAssetChange, { kind: 'update' }>,
  operation: string,
): { readonly sql: string; readonly params: QueryParam[] } {
  assertThat(isUuid(change.id), operation, 'mediaAssets.id', 'a lowercase uuid');
  assertThat(isRecord(change.changes), operation, 'mediaAssets.changes', 'an object');
  const sets: string[] = [];
  const params: QueryParam[] = [change.id];
  for (const [field, column] of Object.entries(MEDIA_UPDATE_COLUMNS)) {
    const value: unknown = (change.changes as Record<string, unknown>)[field];
    if (value === undefined) continue;
    const ok =
      (field === 'checksum' && (value === null || isText(value, 256))) ||
      (field === 'sizeBytes' && isSizeBytes(value)) ||
      (field === 'retentionPolicy' && isMediaRetentionPolicy(value)) ||
      (field === 'deletionStatus' && isMediaDeletionStatus(value)) ||
      (field === 'processingStatus' && isMediaProcessingStatus(value)) ||
      ((field === 'uploadedAt' || field === 'verifiedAt') && (value === null || isDate(value))) ||
      (field === 'processingFailureCode' &&
        (value === null || (typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value))));
    assertThat(ok, operation, `mediaAssets.changes.${field}`, 'a valid value');
    params.push(value as QueryParam);
    sets.push(`${column} = $${String(params.length)}`);
  }
  assertThat(sets.length > 0, operation, 'mediaAssets.changes', 'not empty');
  return {
    sql: `UPDATE diagnosis.media_assets SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 AND owner_entity_id = $${String(params.length + 1)}`,
    params,
  };
}

interface StoredTranscriptRow extends TranscriptRow {
  readonly diagnostic_case_id: string;
}

/** Whether a stored transcript holds exactly what a replayed save names. */
function sameTranscript(stored: StoredTranscriptRow, caseId: string, wanted: Transcript): boolean {
  const confidence = toNumber(stored.confidence);
  return (
    stored.diagnostic_case_id === caseId &&
    stored.media_asset_id === wanted.mediaAssetId &&
    stored.revision === wanted.revision &&
    stored.transcript_text === wanted.text &&
    stored.source_type === wanted.sourceType &&
    stored.model_version_id === wanted.modelVersionId &&
    confidence === wanted.confidence &&
    stored.recorded_at.getTime() === wanted.recordedAt.getTime()
  );
}

function checkTranscript(transcript: Transcript, operation: string): void {
  assertThat(isRecord(transcript), operation, 'a transcript', 'an object');
  assertThat(isUuid(transcript.id), operation, 'transcripts.id', 'a lowercase uuid');
  assertThat(
    isUuid(transcript.mediaAssetId),
    operation,
    'transcripts.mediaAssetId',
    'a lowercase uuid',
  );
  assertThat(
    isPositiveInt(transcript.revision),
    operation,
    'transcripts.revision',
    'a positive integer',
  );
  // no length cap: a maximum would be a threshold nobody has decided (the column is unbounded text)
  assertThat(
    isText(transcript.text, Number.MAX_SAFE_INTEGER),
    operation,
    'transcripts.text',
    'non-empty text',
  );
  assertThat(
    isTranscriptSource(transcript.sourceType),
    operation,
    'transcripts.sourceType',
    'a known source',
  );
  assertThat(
    transcript.modelVersionId === null || isUuid(transcript.modelVersionId),
    operation,
    'transcripts.modelVersionId',
    'a uuid or null',
  );
  assertThat(
    transcript.confidence === null || isConfidence(transcript.confidence),
    operation,
    'transcripts.confidence',
    'null or 0..1',
  );
  assertThat(isDate(transcript.recordedAt), operation, 'transcripts.recordedAt', 'a Date');
}

export function createDiagnosticCaseRepository(): DiagnosticCaseRepository {
  async function load(tx: Transaction, id: string): Promise<DiagnosticCaseAggregate | undefined> {
    const root = (await tx.query<CaseRow>(SELECT_CASE_SQL, [id])).rows[0];
    if (root === undefined) return undefined;
    // one statement at a time on the transaction's connection
    const answers = await tx.query<AnswerRow>(SELECT_ANSWERS_SQL, [id]);
    const media = await tx.query<MediaRow>(SELECT_MEDIA_SQL, [id]);
    const transcripts = await tx.query<TranscriptRow>(SELECT_TRANSCRIPTS_SQL, [id]);
    return Object.freeze({
      case: toCase(root),
      intakeAnswers: Object.freeze(answers.rows.map(toAnswer)),
      mediaAssets: Object.freeze(media.rows.map(toMedia)),
      transcripts: Object.freeze(transcripts.rows.map(toTranscript)),
    });
  }

  return Object.freeze<DiagnosticCaseRepository>({
    async createCase(tx: Transaction, input: NewDiagnosticCase): Promise<DiagnosticCaseAggregate> {
      const operation = 'createCase';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.userId), operation, 'userId', 'a lowercase uuid');
      assertThat(
        input.householdId === undefined || input.householdId === null || isUuid(input.householdId),
        operation,
        'householdId',
        'a uuid or null',
      );
      assertThat(isUuid(input.propertyId), operation, 'propertyId', 'a lowercase uuid');
      assertThat(
        input.equipmentId === undefined || input.equipmentId === null || isUuid(input.equipmentId),
        operation,
        'equipmentId',
        'a uuid or null',
      );
      await write(tx, INSERT_CASE_SQL, [
        id,
        input.userId,
        input.householdId ?? null,
        input.propertyId,
        input.equipmentId ?? null,
      ]);
      const created = await load(tx, id);
      if (created === undefined) throw new Error(`${operation}: the inserted case cannot be read`);
      return created;
    },

    loadCase(tx: Transaction, id: string): Promise<DiagnosticCaseAggregate | undefined> {
      assertTransaction(tx, 'loadCase');
      assertThat(isUuid(id), 'loadCase', 'id', 'a lowercase uuid');
      return load(tx, id);
    },

    async saveCase(tx: Transaction, next: DiagnosticCaseState): Promise<DiagnosticCaseAggregate> {
      const operation = 'saveCase';
      assertTransaction(tx, operation);
      assertThat(isRecord(next) && isRecord(next.case), operation, 'next.case', 'an object');
      const { id, status, version } = next.case;
      assertThat(isUuid(id), operation, 'case.id', 'a lowercase uuid');
      assertThat(isCaseStatus(status), operation, 'case.status', 'a known status');
      assertThat(
        typeof version === 'number' && Number.isSafeInteger(version) && version >= 1,
        operation,
        'case.version',
        'a positive integer',
      );
      for (const answer of next.intakeAnswers ?? []) {
        assertThat(
          isToken(answer.questionKey),
          operation,
          'intakeAnswers.questionKey',
          'a lower-case token',
        );
        assertThat(isDate(answer.answeredAt), operation, 'intakeAnswers.answeredAt', 'a Date');
      }
      for (const change of next.mediaAssets ?? []) {
        if (change.kind === 'new') checkNewMedia(change.asset, operation);
        else mediaUpdate(change, operation);
      }
      for (const transcript of next.transcripts ?? []) checkTranscript(transcript, operation);

      // The case row first: a stale version writes nothing (AC: compare-and-set conflict).
      let outcome;
      try {
        outcome = await versionedUpdate(tx, {
          update: { sql: UPDATE_CASE_SQL, params: [id, status, version] },
          current: { sql: SELECT_CASE_VERSION_SQL, params: [id] },
        });
      } catch (error) {
        throw translateWriteFailure(error);
      }
      if (outcome.outcome === 'not-found') throw new AppError(DIAGNOSIS_CASE_NOT_FOUND);
      if (outcome.outcome === 'not-applied') {
        throw new Error(
          `${operation}: the update has no condition besides the version, yet did not apply`,
        );
      }

      for (const answer of next.intakeAnswers ?? []) {
        await write(tx, UPSERT_ANSWER_SQL, [
          id,
          answer.questionKey,
          jsonParam(answer.answer),
          answer.answeredAt,
          answer.questionSet?.id ?? null,
          answer.questionSet?.version ?? null,
        ]);
      }
      for (const change of next.mediaAssets ?? []) {
        if (change.kind === 'new') {
          const media = change.asset;
          const columns = [
            media.id,
            id,
            media.bucket,
            mediaObjectKey(id, media.objectClass, media.id),
            media.contentType,
            media.sizeBytes,
            media.checksum ?? null,
            media.retentionPolicy,
            media.uploadedBy,
          ];
          if (media.derivedFrom === undefined) await write(tx, INSERT_MEDIA_SQL, columns);
          else await write(tx, INSERT_DERIVED_MEDIA_SQL, [...columns, media.derivedFrom]);
        } else {
          const update = mediaUpdate(change, operation);
          const result = await write(tx, update.sql, [...update.params, id]);
          if (result.rowCount !== 1)
            throw new TypeError(`${operation}: mediaAssets.id names no asset of this case`);
        }
      }
      for (const transcript of next.transcripts ?? []) {
        const inserted = await write(tx, INSERT_TRANSCRIPT_SQL, [
          transcript.id,
          id,
          transcript.mediaAssetId,
          transcript.revision,
          transcript.text,
          transcript.sourceType,
          transcript.modelVersionId,
          transcript.confidence,
          transcript.recordedAt,
        ]);
        if (inserted.rowCount === 1) continue;
        // A replay: the same id must hold the same content, as the version records do.
        const stored = (await tx.query<StoredTranscriptRow>(SELECT_TRANSCRIPT_SQL, [transcript.id]))
          .rows[0];
        if (stored === undefined || !sameTranscript(stored, id, transcript)) {
          throw new AppError(DIAGNOSIS_TRANSCRIPT_CONFLICT);
        }
      }
      const saved = await load(tx, id);
      if (saved === undefined) throw new Error(`${operation}: the saved case cannot be read`);
      return saved;
    },

    async listCasesByStatus(tx: Transaction, status, limit): Promise<readonly DiagnosticCase[]> {
      assertTransaction(tx, 'listCasesByStatus');
      assertThat(isCaseStatus(status), 'listCasesByStatus', 'status', 'a known status');
      const rows = (
        await tx.query<CaseRow>(LIST_BY_STATUS_SQL, [
          status,
          assertLimit(limit, 'listCasesByStatus'),
        ])
      ).rows;
      return Object.freeze(rows.map(toCase));
    },

    async listOpenCasesForProperty(
      tx: Transaction,
      propertyId,
      limit,
    ): Promise<readonly DiagnosticCase[]> {
      assertTransaction(tx, 'listOpenCasesForProperty');
      assertThat(isUuid(propertyId), 'listOpenCasesForProperty', 'propertyId', 'a lowercase uuid');
      const rows = (
        await tx.query<CaseRow>(LIST_OPEN_FOR_PROPERTY_SQL, [
          propertyId,
          assertLimit(limit, 'listOpenCasesForProperty'),
        ])
      ).rows;
      return Object.freeze(rows.map(toCase));
    },

    async getOperationCommand(tx: Transaction, caseId, operationId) {
      const operation = 'getOperationCommand';
      assertTransaction(tx, operation);
      assertThat(isUuid(caseId), operation, 'caseId', 'a lowercase uuid');
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const result = await tx.query<{ command: string }>(SELECT_OPERATION_SQL, [
        caseId,
        operationId,
      ]);
      return result.rows[0]?.command;
    },

    async recordOperation(tx: Transaction, caseId, operationId, command) {
      const operation = 'recordOperation';
      assertTransaction(tx, operation);
      assertThat(isUuid(caseId), operation, 'caseId', 'a lowercase uuid');
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isCommandName(command), operation, 'command', 'a command name');
      const result = await write(tx, INSERT_OPERATION_SQL, [caseId, operationId, command]);
      return Object.freeze({ recorded: result.rowCount === 1 });
    },
  });
}

export const diagnosticCaseRepository: DiagnosticCaseRepository = createDiagnosticCaseRepository();
