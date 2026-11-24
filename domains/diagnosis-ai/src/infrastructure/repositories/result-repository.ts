import { randomUUID } from 'node:crypto';

import { type Transaction, jsonParam } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  assertThat,
  isCode,
  isConfidence,
  isDate,
  isPositiveInt,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { DIAGNOSIS_ESTIMATE_NOT_FOUND } from '../../domain/errors/diagnosis-errors.js';
import type {
  Estimate,
  EstimateVersion,
  NewEstimateVersion,
  NewPreliminaryScope,
  NewRecommendation,
  PreliminaryScope,
  Recommendation,
  ResultRepository,
} from '../../domain/aggregates/model.js';
import { isRecommendationSource } from '../../domain/value-objects/vocabulary.js';
import {
  type EstimateRow,
  type EstimateVersionRow,
  type RecommendationRow,
  type ScopeRow,
  ESTIMATE_COLUMNS,
  ESTIMATE_VERSION_COLUMNS,
  RECOMMENDATION_COLUMNS,
  SCOPE_COLUMNS,
  toEstimate,
  toEstimateVersion,
  toRecommendation,
  toScope,
} from './rows.js';
import { assertTransaction, write } from './sql.js';

/**
 * The results repository (FIX-DIAG-001 decisions D-5, D-10, D-11): recommendations, preliminary
 * scopes, and the estimate with its versions. Scopes and estimate versions are append-only (the
 * table refuses an UPDATE; there is no update method) and non-final by construction (invariant 5).
 * No price column exists: OD-W2-06 builds the record and shows no figure in Wave 2.
 */

const INSERT_RECOMMENDATION_SQL = `INSERT INTO diagnosis.recommendations
  (id, diagnostic_case_id, ai_analysis_id, human_review_id, recommendation_code, source_type, confidence, recorded_at, trade_code)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${RECOMMENDATION_COLUMNS}`;
const LIST_RECOMMENDATIONS_SQL = `SELECT ${RECOMMENDATION_COLUMNS} FROM diagnosis.recommendations
  WHERE diagnostic_case_id = $1 ORDER BY recorded_at, id`;
const INSERT_SCOPE_SQL = `INSERT INTO diagnosis.preliminary_scopes
  (id, diagnostic_case_id, scope_version, recommendation_id, content) VALUES ($1, $2, $3, $4, $5)
  RETURNING ${SCOPE_COLUMNS}`;
const LIST_SCOPES_SQL = `SELECT ${SCOPE_COLUMNS} FROM diagnosis.preliminary_scopes
  WHERE diagnostic_case_id = $1 ORDER BY scope_version`;
const INSERT_ESTIMATE_SQL = `INSERT INTO diagnosis.estimates (id, diagnostic_case_id) VALUES ($1, $2)
  RETURNING ${ESTIMATE_COLUMNS}`;
const SELECT_ESTIMATE_SQL = `SELECT ${ESTIMATE_COLUMNS} FROM diagnosis.estimates WHERE diagnostic_case_id = $1`;
const INSERT_ESTIMATE_VERSION_SQL = `INSERT INTO diagnosis.estimate_versions
  (id, estimate_id, diagnostic_case_id, version_number, preliminary_scope_id, content)
  SELECT $1, e.id, e.diagnostic_case_id, $3, $4, $5 FROM diagnosis.estimates e WHERE e.id = $2
  RETURNING ${ESTIMATE_VERSION_COLUMNS}`;
const LIST_ESTIMATE_VERSIONS_SQL = `SELECT ${ESTIMATE_VERSION_COLUMNS} FROM diagnosis.estimate_versions
  WHERE estimate_id = $1 ORDER BY version_number`;

function maybeUuid(value: unknown): boolean {
  return value === undefined || value === null || isUuid(value);
}

export function createResultRepository(): ResultRepository {
  return Object.freeze<ResultRepository>({
    async addRecommendation(tx: Transaction, input: NewRecommendation): Promise<Recommendation> {
      const operation = 'addRecommendation';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      assertThat(
        maybeUuid(input.aiAnalysisId) && maybeUuid(input.humanReviewId),
        operation,
        'aiAnalysisId and humanReviewId',
        'uuids or null',
      );
      assertThat(
        isCode(input.recommendationCode),
        operation,
        'recommendationCode',
        'an upper-case code',
      );
      assertThat(
        isRecommendationSource(input.sourceType),
        operation,
        'sourceType',
        'a known source',
      );
      assertThat(
        input.confidence === undefined ||
          input.confidence === null ||
          isConfidence(input.confidence),
        operation,
        'confidence',
        'null or 0..1',
      );
      assertThat(isDate(input.recordedAt), operation, 'recordedAt', 'a Date');
      const tradeCode = input.tradeCode ?? null;
      // FIX-DIAG-010 (A-52): a trade is a reviewer's statement; the table refuses it on an AI row too
      assertThat(
        tradeCode === null || (isCode(tradeCode) && input.sourceType === 'HUMAN_REVIEWED'),
        operation,
        'tradeCode',
        'null, or an upper-case code on a HUMAN_REVIEWED recommendation',
      );
      const row = (
        await write<RecommendationRow>(tx, INSERT_RECOMMENDATION_SQL, [
          id,
          input.diagnosticCaseId,
          input.aiAnalysisId ?? null,
          input.humanReviewId ?? null,
          input.recommendationCode,
          input.sourceType,
          input.confidence ?? null,
          input.recordedAt,
          tradeCode,
        ])
      ).rows[0];
      if (row === undefined)
        throw new Error(`${operation}: the inserted recommendation cannot be read`);
      return toRecommendation(row);
    },

    async listRecommendations(
      tx: Transaction,
      diagnosticCaseId: string,
    ): Promise<readonly Recommendation[]> {
      assertTransaction(tx, 'listRecommendations');
      assertThat(
        isUuid(diagnosticCaseId),
        'listRecommendations',
        'diagnosticCaseId',
        'a lowercase uuid',
      );
      return Object.freeze(
        (await tx.query<RecommendationRow>(LIST_RECOMMENDATIONS_SQL, [diagnosticCaseId])).rows.map(
          toRecommendation,
        ),
      );
    },

    async addPreliminaryScope(
      tx: Transaction,
      input: NewPreliminaryScope,
    ): Promise<PreliminaryScope> {
      const operation = 'addPreliminaryScope';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      assertThat(
        isPositiveInt(input.scopeVersion),
        operation,
        'scopeVersion',
        'a positive integer',
      );
      assertThat(
        maybeUuid(input.recommendationId),
        operation,
        'recommendationId',
        'a uuid or null',
      );
      assertThat(
        isRecord(input.content) && !Array.isArray(input.content),
        operation,
        'content',
        'a JSON object',
      );
      const row = (
        await write<ScopeRow>(tx, INSERT_SCOPE_SQL, [
          id,
          input.diagnosticCaseId,
          input.scopeVersion,
          input.recommendationId ?? null,
          jsonParam(input.content),
        ])
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted scope cannot be read`);
      return toScope(row);
    },

    async listPreliminaryScopes(
      tx: Transaction,
      diagnosticCaseId: string,
    ): Promise<readonly PreliminaryScope[]> {
      assertTransaction(tx, 'listPreliminaryScopes');
      assertThat(
        isUuid(diagnosticCaseId),
        'listPreliminaryScopes',
        'diagnosticCaseId',
        'a lowercase uuid',
      );
      return Object.freeze(
        (await tx.query<ScopeRow>(LIST_SCOPES_SQL, [diagnosticCaseId])).rows.map(toScope),
      );
    },

    async createEstimate(tx: Transaction, input): Promise<Estimate> {
      const operation = 'createEstimate';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      const row = (await write<EstimateRow>(tx, INSERT_ESTIMATE_SQL, [id, input.diagnosticCaseId]))
        .rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted estimate cannot be read`);
      return toEstimate(row);
    },

    async findEstimate(tx: Transaction, diagnosticCaseId: string): Promise<Estimate | undefined> {
      assertTransaction(tx, 'findEstimate');
      assertThat(isUuid(diagnosticCaseId), 'findEstimate', 'diagnosticCaseId', 'a lowercase uuid');
      const row = (await tx.query<EstimateRow>(SELECT_ESTIMATE_SQL, [diagnosticCaseId])).rows[0];
      return row === undefined ? undefined : toEstimate(row);
    },

    async appendEstimateVersion(
      tx: Transaction,
      input: NewEstimateVersion,
    ): Promise<EstimateVersion> {
      const operation = 'appendEstimateVersion';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.estimateId), operation, 'estimateId', 'a lowercase uuid');
      assertThat(
        isPositiveInt(input.versionNumber),
        operation,
        'versionNumber',
        'a positive integer',
      );
      assertThat(
        maybeUuid(input.preliminaryScopeId),
        operation,
        'preliminaryScopeId',
        'a uuid or null',
      );
      assertThat(
        isRecord(input.content) && !Array.isArray(input.content),
        operation,
        'content',
        'a JSON object',
      );
      const row = (
        await write<EstimateVersionRow>(tx, INSERT_ESTIMATE_VERSION_SQL, [
          id,
          input.estimateId,
          input.versionNumber,
          input.preliminaryScopeId ?? null,
          jsonParam(input.content),
        ])
      ).rows[0];
      if (row === undefined) throw new AppError(DIAGNOSIS_ESTIMATE_NOT_FOUND);
      return toEstimateVersion(row);
    },

    async listEstimateVersions(
      tx: Transaction,
      estimateId: string,
    ): Promise<readonly EstimateVersion[]> {
      assertTransaction(tx, 'listEstimateVersions');
      assertThat(isUuid(estimateId), 'listEstimateVersions', 'estimateId', 'a lowercase uuid');
      return Object.freeze(
        (await tx.query<EstimateVersionRow>(LIST_ESTIMATE_VERSIONS_SQL, [estimateId])).rows.map(
          toEstimateVersion,
        ),
      );
    },
  });
}

export const resultRepository: ResultRepository = createResultRepository();
