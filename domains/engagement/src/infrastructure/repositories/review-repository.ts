import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { Review, ReviewRepository } from '../../domain/aggregates/model.js';
import { ENGAGEMENT_REVIEW_NOT_FOUND } from '../../domain/errors/engagement-errors.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import {
  assertThat,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  FEEDBACK_QUESTION_KEYS,
  type FeedbackAnswers,
  type ReviewState,
  isFeedbackAnswer,
  isReviewState,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, insertOne, saveVersioned } from './sql.js';

/**
 * The Review repository (FIX-ENG-001 decisions D-1, D-4, D-11, D-16; OD-W7-06 option A, founder
 * round 19: private feedback to Fixora after a job, never published, no score). One request per
 * job: a second request for the same work order is `ENGAGEMENT_REVIEW_ALREADY_REQUESTED` and writes
 * nothing. The review is saved by compare-and-set; `submittedAt` is present exactly when
 * `SUBMITTED` and is written once, with the five answers of founder round 34 (OD-ENG-001-01;
 * FIX-HO-014 P4-2, migration `0117`), each `null` or one of its question's codes and written once.
 * Which moves are legal is FIX-ENG-003's: a save takes only a change one of its operations returned
 * (decision D-2).
 */

const COLUMNS = `id, work_order_id, requested_of_user_id, requested_at, state, state_changed_at,
  submitted_at, answer_arrived_in_window, answer_work_explained, answer_problem_fixed,
  answer_area_left_clean, answer_would_book_again, version, created_at, updated_at`;

type AnswerColumns = { readonly [K in keyof FeedbackAnswers as `answer_${K}`]: FeedbackAnswers[K] };

interface ReviewRow extends QueryRow, AnswerColumns {
  readonly id: string;
  readonly work_order_id: string;
  readonly requested_of_user_id: string;
  readonly requested_at: Date;
  readonly state: ReviewState;
  readonly state_changed_at: Date;
  readonly submitted_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toReview = (row: ReviewRow): Review =>
  Object.freeze({
    id: row.id,
    workOrderId: row.work_order_id,
    requestedOfUserId: row.requested_of_user_id,
    requestedAt: row.requested_at,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    submittedAt: row.submitted_at,
    answers: Object.freeze({
      arrived_in_window: row.answer_arrived_in_window,
      work_explained: row.answer_work_explained,
      problem_fixed: row.answer_problem_fixed,
      area_left_clean: row.answer_area_left_clean,
      would_book_again: row.answer_would_book_again,
    }),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM engagement.reviews WHERE id = $1`;
const SAVE_SQL = `UPDATE engagement.reviews SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, submitted_at = $3, answer_arrived_in_window = $5, answer_work_explained = $6,
  answer_problem_fixed = $7, answer_area_left_clean = $8, answer_would_book_again = $9,
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $4 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM engagement.reviews WHERE id = $1';

export function createReviewRepository(): ReviewRepository {
  return Object.freeze<ReviewRepository>({
    async createReview(tx: Transaction, input) {
      const operation = 'createReview';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(
        isUuid(input.requestedOfUserId),
        operation,
        'requestedOfUserId',
        'a lowercase uuid',
      );
      assertThat(isDate(input.requestedAt), operation, 'requestedAt', 'a valid Date');
      const row = await insertOne<ReviewRow>(
        tx,
        operation,
        `INSERT INTO engagement.reviews (id, work_order_id, requested_of_user_id, requested_at)
         VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
        [id, input.workOrderId, input.requestedOfUserId, input.requestedAt],
      );
      return toReview(row);
    },

    async loadReview(tx: Transaction, id) {
      assertTransaction(tx, 'loadReview');
      assertThat(isUuid(id), 'loadReview', 'id', 'a lowercase uuid');
      const row = (await tx.query<ReviewRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toReview(row);
    },

    async findReviewByWorkOrder(tx: Transaction, workOrderId) {
      assertTransaction(tx, 'findReviewByWorkOrder');
      assertThat(isUuid(workOrderId), 'findReviewByWorkOrder', 'workOrderId', 'a lowercase uuid');
      const row = (
        await tx.query<ReviewRow>(
          `SELECT ${COLUMNS} FROM engagement.reviews WHERE work_order_id = $1`,
          [workOrderId],
        )
      ).rows[0];
      return row === undefined ? undefined : toReview(row);
    },

    async saveReview(tx: Transaction, change) {
      const operation = 'saveReview';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      // FIX-ENG-003 D-2 (AC-3): only a change a state-machine operation returned is saved
      assertThat(
        isMintedChange(change),
        operation,
        'change',
        'a change a state-machine operation returned',
      );
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(isReviewState(change.state), operation, 'state', 'REQUESTED or SUBMITTED');
      assertThat(
        change.submittedAt === null || isDate(change.submittedAt),
        operation,
        'submittedAt',
        'a valid Date or null',
      );
      assertThat(isVersionNumber(change.version), operation, 'version', 'a positive integer');
      assertThat(isRecord(change.answers), operation, 'answers', 'an object');
      for (const key of FEEDBACK_QUESTION_KEYS) {
        const answer = change.answers[key];
        assertThat(
          answer === null || isFeedbackAnswer(key, answer),
          operation,
          `answers.${key}`,
          "null or one of the question's codes",
        );
      }
      const a = change.answers;
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_SQL,
        updateParams: [
          change.id,
          change.state,
          change.submittedAt,
          change.version,
          a.arrived_in_window,
          a.work_explained,
          a.problem_fixed,
          a.area_left_clean,
          a.would_book_again,
        ],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ENGAGEMENT_REVIEW_NOT_FOUND,
      });
      const row = (await tx.query<ReviewRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toReview(row);
    },
  });
}

export const reviewRepository: ReviewRepository = createReviewRepository();
