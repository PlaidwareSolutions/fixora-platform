import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { Review } from '../../domain/aggregates/model.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import {
  FEEDBACK_QUESTIONS,
  FEEDBACK_QUESTION_KEYS,
  type FeedbackAnswers,
  NO_FEEDBACK_ANSWERS,
  type ReviewState,
} from '../../domain/value-objects/vocabulary.js';
import { later, newId, refusal, useTestDatabase } from './engagement.test-support.js';
import { reviewRepository as repo } from './review-repository.js';

/**
 * AC-2 of FIX-ENG-001 against a real PostgreSQL: the Review aggregate (decision D-11; OD-W7-06
 * option A, founder round 19: private feedback to Fixora after a job, never published, no score).
 * One request per job; a save is a compare-and-set; nothing is deleted. FIX-HO-014 Part 4 (plan
 * P4-2, migration `0117`): the five answers of founder round 34 (OD-ENG-001-01), each NULL or one of
 * its question's codes, only on a SUBMITTED review, written once with the submission.
 */
const ANSWERS: FeedbackAnswers = Object.freeze({
  arrived_in_window: 'YES',
  work_explained: 'PARTLY',
  problem_fixed: 'TOO_EARLY_TO_TELL',
  area_left_clean: 'NO',
  would_book_again: 'MAYBE',
});

describe('FIX-ENG-001: the Review aggregate', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const direct = (sql: string, params: readonly unknown[] = []) =>
    refusal(inTx((tx) => tx.query(sql, params as never[])));
  const newReview = (tx: Transaction, workOrderId = newId()): Promise<Review> =>
    repo.createReview(tx, { workOrderId, requestedOfUserId: newId(), requestedAt: later(0) });
  const request = (workOrderId = newId()) => inTx((tx) => newReview(tx, workOrderId));
  const change = (
    id: string,
    state: ReviewState,
    submittedAt: Date | null,
    version: number,
    answers: FeedbackAnswers = NO_FEEDBACK_ANSWERS,
  ) => testChange({ id, state, submittedAt, answers, version });

  test('a review is requested at version 1 with no answer, loaded and found by its work order', async () => {
    const review = await request();
    expect(review).toMatchObject({
      state: 'REQUESTED',
      version: 1,
      submittedAt: null,
      answers: NO_FEEDBACK_ANSWERS,
    });
    expect(Object.isFrozen(review)).toBe(true);
    expect(await inTx((tx) => repo.loadReview(tx, review.id))).toEqual(review);
    expect(await inTx((tx) => repo.findReviewByWorkOrder(tx, review.workOrderId))).toEqual(review);
    expect(await inTx((tx) => repo.findReviewByWorkOrder(tx, newId()))).toBeUndefined();
    expect(await inTx((tx) => repo.loadReview(tx, newId()))).toBeUndefined();
  });

  test('one request per job: a second request for the work order is ENGAGEMENT_REVIEW_ALREADY_REQUESTED and writes nothing (OD-W7-06)', async () => {
    const review = await request();
    const second = await refusal(request(review.workOrderId));
    expect(second).toEqual({
      code: 'ENGAGEMENT_REVIEW_ALREADY_REQUESTED',
      constraint: 'reviews_work_order_key',
    });
    expect(await inTx((tx) => repo.findReviewByWorkOrder(tx, review.workOrderId))).toEqual(review);
  });

  test('FIX-HO-014 P4-2: a submission stores its five answers and its instant; every answer may be left out', async () => {
    const review = await request();
    const submitted = await inTx((tx) =>
      repo.saveReview(tx, change(review.id, 'SUBMITTED', later(5), 1, ANSWERS)),
    );
    expect(submitted).toMatchObject({
      state: 'SUBMITTED',
      submittedAt: later(5),
      answers: ANSWERS,
      version: 2,
    });
    expect(await inTx((tx) => repo.loadReview(tx, review.id))).toEqual(submitted);
    const empty = await request();
    expect(
      (
        await inTx((tx) =>
          repo.saveReview(tx, change(empty.id, 'SUBMITTED', later(5), 1, NO_FEEDBACK_ANSWERS)),
        )
      ).answers,
    ).toEqual(NO_FEEDBACK_ANSWERS);
  });

  test('FIX-HO-014 P4-2: each answer column holds exactly its question codes (named CHECKs), and an answer only on a SUBMITTED review', async () => {
    const submitSql = (key: string) =>
      `UPDATE engagement.reviews SET state = 'SUBMITTED', submitted_at = $2, answer_${key} = $3
       WHERE id = $1 RETURNING answer_${key} AS answer`;
    for (const key of FEEDBACK_QUESTION_KEYS) {
      const allowed = FEEDBACK_QUESTIONS[key] as readonly string[];
      const all = ['YES', 'NO', 'PARTLY', 'MAYBE', 'TOO_EARLY_TO_TELL', 'yes', 'GOOD', ''];
      for (const value of all.filter((v) => !allowed.includes(v))) {
        const review = await request();
        const refused = await direct(submitSql(key), [review.id, later(5), value]);
        expect(refused.constraint, `${key} = ${value}`).toBe(`reviews_answer_${key}_check`);
      }
      for (const value of allowed) {
        const review = await request();
        const stored = await inTx((tx) => tx.query(submitSql(key), [review.id, later(5), value]));
        expect(stored.rows[0], `${key} = ${value}`).toEqual({ answer: value });
      }
      const early = await request();
      const notSubmitted = await direct(
        `UPDATE engagement.reviews SET answer_${key} = 'YES' WHERE id = $1`,
        [early.id],
      );
      expect(notSubmitted.constraint, key).toBe('reviews_answers_check');
    }
    // the repository refuses an answer outside its question before any statement
    const review = await request();
    await expect(
      inTx((tx) =>
        repo.saveReview(
          tx,
          change(review.id, 'SUBMITTED', later(5), 1, {
            ...ANSWERS,
            arrived_in_window: 'MAYBE' as never,
          }),
        ),
      ),
    ).rejects.toThrow(/answers.arrived_in_window must be null or one of the question's codes/);
  });

  test('a save is a compare-and-set: a stale save is VERSION_CONFLICT and writes nothing; an unknown review is not found', async () => {
    const review = await request();
    const saved = await inTx((tx) => repo.saveReview(tx, change(review.id, 'REQUESTED', null, 1)));
    expect(saved).toMatchObject({ state: 'REQUESTED', version: 2 });
    // the state did not move, so its time did not either
    expect(saved.stateChangedAt).toEqual(review.stateChangedAt);
    const stale = await refusal(
      inTx((tx) => repo.saveReview(tx, change(review.id, 'REQUESTED', null, 1))),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => repo.loadReview(tx, review.id))).toEqual(saved);
    const unknown = await refusal(
      inTx((tx) => repo.saveReview(tx, change(newId(), 'REQUESTED', null, 1))),
    );
    expect(unknown.code).toBe('ENGAGEMENT_REVIEW_NOT_FOUND');
  });

  test('two submissions racing at one version: exactly one wins, with its answers', async () => {
    const review = await request();
    const results = await Promise.allSettled(
      [ANSWERS, NO_FEEDBACK_ANSWERS].map((answers) =>
        inTx((tx) => repo.saveReview(tx, change(review.id, 'SUBMITTED', later(5), 1, answers))),
      ),
    );
    const won = results.filter(
      (r): r is PromiseFulfilledResult<Review> => r.status === 'fulfilled',
    );
    expect(won).toHaveLength(1);
    expect(await inTx((tx) => repo.loadReview(tx, review.id))).toEqual(won[0]?.value);
  });

  test('submitted exactly when SUBMITTED, not before the request; the submission and its answers are written once', async () => {
    const submitWith = async (state: ReviewState, submittedAt: Date | null) => {
      const review = await request();
      return refusal(inTx((tx) => repo.saveReview(tx, change(review.id, state, submittedAt, 1))));
    };
    expect(await submitWith('SUBMITTED', null)).toEqual({
      code: 'ENGAGEMENT_WRITE_REJECTED',
      constraint: 'reviews_submitted_check',
    });
    expect((await submitWith('SUBMITTED', later(-1))).constraint).toBe('reviews_submitted_check');
    expect((await submitWith('REQUESTED', later(1))).constraint).toBe('reviews_submitted_check');
    const review = await request();
    await inTx((tx) => repo.saveReview(tx, change(review.id, 'SUBMITTED', later(5), 1, ANSWERS)));
    const again = (state: ReviewState, submittedAt: Date | null, answers: FeedbackAnswers) =>
      refusal(inTx((tx) => repo.saveReview(tx, change(review.id, state, submittedAt, 2, answers))));
    expect(await again('REQUESTED', null, NO_FEEDBACK_ANSWERS)).toEqual({
      code: 'ENGAGEMENT_WRITE_CONFLICT',
      constraint: 'reviews_submitted_fixed',
    });
    expect((await again('SUBMITTED', later(9), ANSWERS)).constraint).toBe(
      'reviews_submitted_fixed',
    );
    expect(await again('SUBMITTED', later(5), { ...ANSWERS, problem_fixed: 'YES' })).toMatchObject({
      constraint: 'reviews_answers_fixed',
    });
    const cleared = await direct(
      `UPDATE engagement.reviews SET answer_would_book_again = NULL WHERE id = $1`,
      [review.id],
    );
    expect(cleared.constraint).toBe('reviews_answers_fixed');
  });

  test("a review's identity is fixed, its states are REQUESTED and SUBMITTED only, and it is never deleted", async () => {
    const review = await request();
    for (const [column, value] of [
      ['work_order_id', newId()],
      ['requested_of_user_id', newId()],
      ['requested_at', later(30)],
      ['created_at', later(30)],
    ] as const) {
      const moved = await direct(`UPDATE engagement.reviews SET ${column} = $2 WHERE id = $1`, [
        review.id,
        value,
      ]);
      expect(moved.constraint, column).toBe('reviews_identity_fixed');
    }
    for (const state of ['MODERATED', 'PUBLISHED']) {
      const refused = await direct(`UPDATE engagement.reviews SET state = $2 WHERE id = $1`, [
        review.id,
        state,
      ]);
      expect(refused.constraint, state).toBe('reviews_state_check');
    }
    await expect(
      inTx((tx) => repo.saveReview(tx, change(review.id, 'PUBLISHED' as never, null, 1))),
    ).rejects.toThrow(/state must be REQUESTED or SUBMITTED/);
    const deleted = await direct(`DELETE FROM engagement.reviews WHERE id = $1`, [review.id]);
    expect(deleted.constraint).toBe('reviews_no_delete');
  });

  test('a request time must be finite and the version at least 1', async () => {
    const never = await direct(
      `INSERT INTO engagement.reviews (work_order_id, requested_of_user_id, requested_at)
       VALUES (gen_random_uuid(), gen_random_uuid(), 'infinity')`,
    );
    expect(never.constraint).toBe('reviews_requested_at_check');
    const review = await request();
    const zero = await direct(`UPDATE engagement.reviews SET version = 0 WHERE id = $1`, [
      review.id,
    ]);
    expect(zero.constraint).toBe('reviews_version_check');
  });
});
