import { randomUUID } from 'node:crypto';

import { type Transaction, versionedUpdate } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { assertThat, isDate, isRecord, isText, isUuid } from '../../domain/value-objects/checks.js';
import {
  DIAGNOSIS_REVIEW_COMPLETED,
  DIAGNOSIS_REVIEW_NOT_FOUND,
} from '../../domain/errors/diagnosis-errors.js';
import type {
  HumanReview,
  HumanReviewRepository,
  HumanReviewState,
  NewHumanReview,
} from '../../domain/aggregates/model.js';
import {
  isAnalysisOutcome,
  isReviewStatus,
  isSafetyGuidanceRef,
} from '../../domain/value-objects/vocabulary.js';
import { type ReviewRow, REVIEW_COLUMNS, toReview } from './rows.js';
import { safetyRankSql } from './safety-answer-repository.js';
import { assertLimit, assertTransaction, translateWriteFailure, write } from './sql.js';

/**
 * The HumanReview repository (FIX-DIAG-001 decisions D-4, D-8, D-9): a review is its own aggregate,
 * apart from the AI analysis (invariant 1), versioned, saved by compare-and-set. The states are
 * stored, the moves between them are FIX-DIAG-003's. Reviewer notes are CONFIDENTIAL and never logged.
 */

const INSERT_REVIEW_SQL = `INSERT INTO diagnosis.human_reviews
  (id, diagnostic_case_id, ai_analysis_id, status, requested_at) VALUES ($1, $2, $3, 'REQUESTED', $4)
  RETURNING ${REVIEW_COLUMNS}`;
const SELECT_REVIEW_SQL = `SELECT ${REVIEW_COLUMNS} FROM diagnosis.human_reviews WHERE id = $1`;
export const UPDATE_REVIEW_SQL = `UPDATE diagnosis.human_reviews SET status = $2, reviewer_user_id = $3,
  outcome = $4, reviewer_notes = $5, completed_at = $6, safety_guidance_id = $8,
  safety_guidance_version = $9, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $7 AND status <> 'COMPLETED' RETURNING version`;
export const SELECT_REVIEW_VERSION_SQL =
  'SELECT version FROM diagnosis.human_reviews WHERE id = $1';
const SELECT_OPEN_SQL = `SELECT ${REVIEW_COLUMNS} FROM diagnosis.human_reviews
  WHERE diagnostic_case_id = $1 AND status <> 'COMPLETED'`;
const LIST_FOR_CASE_SQL = `SELECT ${REVIEW_COLUMNS} FROM diagnosis.human_reviews
  WHERE diagnostic_case_id = $1 ORDER BY requested_at, id`;
// The reviewer queue leaves out the reviews of cancelled cases (FIX-DIAG-003 review fix 7): a
// cancelled case keeps its open review (decision D-8), but nobody should be asked to work on it.
const LIST_BY_STATUS_SQL = `SELECT ${REVIEW_COLUMNS} FROM diagnosis.human_reviews
  WHERE status = $1 AND NOT EXISTS (
    SELECT 1 FROM diagnosis.diagnostic_cases c
    WHERE c.id = human_reviews.diagnostic_case_id AND c.status = 'CANCELLED')
  ORDER BY requested_at, id LIMIT $2`;
const LIST_BY_STATUS_SAFETY_FIRST_SQL = LIST_BY_STATUS_SQL.replace(
  'ORDER BY ',
  `ORDER BY ${safetyRankSql('human_reviews.diagnostic_case_id', '$3', '$4')}, `,
);

export function createHumanReviewRepository(): HumanReviewRepository {
  return Object.freeze<HumanReviewRepository>({
    async createReview(tx: Transaction, input: NewHumanReview): Promise<HumanReview> {
      const operation = 'createReview';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      assertThat(
        input.aiAnalysisId === undefined ||
          input.aiAnalysisId === null ||
          isUuid(input.aiAnalysisId),
        operation,
        'aiAnalysisId',
        'a uuid or null',
      );
      assertThat(isDate(input.requestedAt), operation, 'requestedAt', 'a Date');
      const result = await write<ReviewRow>(tx, INSERT_REVIEW_SQL, [
        id,
        input.diagnosticCaseId,
        input.aiAnalysisId ?? null,
        input.requestedAt,
      ]);
      const row = result.rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted review cannot be read`);
      return toReview(row);
    },

    async loadReview(tx: Transaction, id: string): Promise<HumanReview | undefined> {
      assertTransaction(tx, 'loadReview');
      assertThat(isUuid(id), 'loadReview', 'id', 'a lowercase uuid');
      const row = (await tx.query<ReviewRow>(SELECT_REVIEW_SQL, [id])).rows[0];
      return row === undefined ? undefined : toReview(row);
    },

    async saveReview(tx: Transaction, next: HumanReviewState): Promise<HumanReview> {
      const operation = 'saveReview';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(
        typeof next.version === 'number' && Number.isSafeInteger(next.version) && next.version >= 1,
        operation,
        'version',
        'a positive integer',
      );
      assertThat(isReviewStatus(next.status), operation, 'status', 'a known status');
      assertThat(
        next.reviewerUserId === null || isUuid(next.reviewerUserId),
        operation,
        'reviewerUserId',
        'a uuid or null',
      );
      assertThat(
        next.outcome === null || isAnalysisOutcome(next.outcome),
        operation,
        'outcome',
        'a known outcome or null',
      );
      assertThat(
        next.reviewerNotes === null || isText(next.reviewerNotes, 20_000),
        operation,
        'reviewerNotes',
        'text or null',
      );
      assertThat(
        next.completedAt === null || isDate(next.completedAt),
        operation,
        'completedAt',
        'a Date or null',
      );
      assertThat(
        next.safetyGuidance === undefined ||
          next.safetyGuidance === null ||
          isSafetyGuidanceRef(next.safetyGuidance),
        operation,
        'safetyGuidance',
        'a guidance reference or null',
      );
      let outcome;
      try {
        outcome = await versionedUpdate(tx, {
          update: {
            sql: UPDATE_REVIEW_SQL,
            params: [
              next.id,
              next.status,
              next.reviewerUserId,
              next.outcome,
              next.reviewerNotes,
              next.completedAt,
              next.version,
              next.safetyGuidance?.id ?? null,
              next.safetyGuidance?.version ?? null,
            ],
          },
          current: { sql: SELECT_REVIEW_VERSION_SQL, params: [next.id] },
        });
      } catch (error) {
        throw translateWriteFailure(error);
      }
      if (outcome.outcome === 'not-found') throw new AppError(DIAGNOSIS_REVIEW_NOT_FOUND);
      // The only condition besides the version is the completed guard (FIX-DIAG-003 D-10): a
      // COMPLETED review is final, so a current version with no row updated means exactly that.
      if (outcome.outcome === 'not-applied') throw new AppError(DIAGNOSIS_REVIEW_COMPLETED);
      const row = (await tx.query<ReviewRow>(SELECT_REVIEW_SQL, [next.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved review cannot be read`);
      return toReview(row);
    },

    async findOpenReview(
      tx: Transaction,
      diagnosticCaseId: string,
    ): Promise<HumanReview | undefined> {
      assertTransaction(tx, 'findOpenReview');
      assertThat(
        isUuid(diagnosticCaseId),
        'findOpenReview',
        'diagnosticCaseId',
        'a lowercase uuid',
      );
      const row = (await tx.query<ReviewRow>(SELECT_OPEN_SQL, [diagnosticCaseId])).rows[0];
      return row === undefined ? undefined : toReview(row);
    },

    async listReviewsForCase(
      tx: Transaction,
      diagnosticCaseId: string,
    ): Promise<readonly HumanReview[]> {
      assertTransaction(tx, 'listReviewsForCase');
      assertThat(
        isUuid(diagnosticCaseId),
        'listReviewsForCase',
        'diagnosticCaseId',
        'a lowercase uuid',
      );
      const rows = (await tx.query<ReviewRow>(LIST_FOR_CASE_SQL, [diagnosticCaseId])).rows;
      return Object.freeze(rows.map(toReview));
    },

    async listReviewsByStatus(
      tx: Transaction,
      status,
      limit,
      safetyFirst,
    ): Promise<readonly HumanReview[]> {
      assertTransaction(tx, 'listReviewsByStatus');
      assertThat(isReviewStatus(status), 'listReviewsByStatus', 'status', 'a known status');
      const rows = (
        await tx.query<ReviewRow>(
          safetyFirst === undefined ? LIST_BY_STATUS_SQL : LIST_BY_STATUS_SAFETY_FIRST_SQL,
          [
            status,
            assertLimit(limit, 'listReviewsByStatus'),
            ...(safetyFirst === undefined
              ? []
              : [[...safetyFirst.calmKeys], [...safetyFirst.safetyKeys]]),
          ],
        )
      ).rows;
      return Object.freeze(rows.map(toReview));
    },
  });
}

export const humanReviewRepository: HumanReviewRepository = createHumanReviewRepository();
