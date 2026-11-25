import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { Review } from '../../domain/aggregates/model.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import { constraintOf, later, newId, refusal, useTestDatabase } from './engagement.test-support.js';
import { reviewRepository as repo } from './review-repository.js';

/**
 * AC-2 of FIX-ENG-001 against a real PostgreSQL: the Review aggregate (decision D-11; OD-W7-06
 * option A, founder round 19: private feedback to Fixora after a job, never published, no score).
 * One request per job; a save is a compare-and-set; no review can be SUBMITTED while OD-ENG-001-01
 * is open (`reviews_submission_undecided_check`, review m6); nothing is deleted.
 *
 * The submission rules the schema already holds for the day the founder names the questions (a
 * submission has its instant exactly when SUBMITTED, not before the request, written once) are
 * proven inside a transaction that drops the OD-ENG-001-01 guard and is always rolled back: the
 * expand migration that adds the answers drops exactly that one CHECK.
 */
const ROLLBACK = new Error('probe rolled back');

describe('FIX-ENG-001: the Review aggregate', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const direct = (sql: string, params: readonly unknown[] = []) =>
    refusal(inTx((tx) => tx.query(sql, params as never[])));
  const newReview = (tx: Transaction, workOrderId = newId()): Promise<Review> =>
    repo.createReview(tx, { workOrderId, requestedOfUserId: newId(), requestedAt: later(0) });
  const request = (workOrderId = newId()) => inTx((tx) => newReview(tx, workOrderId));

  /**
   * Runs `steps` without the OD-ENG-001-01 guard and rolls everything back. Returns what the steps
   * returned, or the stable code and the constraint of the refusal that ended them.
   */
  async function withoutSubmissionGuard<T>(steps: (tx: Transaction) => Promise<T>): Promise<{
    readonly value?: T;
    readonly code?: string;
    readonly constraint?: string | undefined;
  }> {
    let outcome: { value?: T; code?: string; constraint?: string | undefined } = {};
    try {
      await db().transaction(async (tx) => {
        await tx.query(
          'ALTER TABLE engagement.reviews DROP CONSTRAINT reviews_submission_undecided_check',
        );
        try {
          outcome = { value: await steps(tx) };
        } catch (error) {
          outcome = {
            code: isAppError(error) ? error.code : String(error),
            constraint: constraintOf(error),
          };
        }
        throw ROLLBACK;
      });
    } catch {
      // always rolled back; the guard is back afterwards
    }
    return outcome;
  }

  test('a review is requested at version 1, loaded and found by its work order', async () => {
    const review = await request();
    expect(review).toMatchObject({ state: 'REQUESTED', version: 1, submittedAt: null });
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

  test('no review can be submitted while the feedback questions are undecided (OD-ENG-001-01, review m6)', async () => {
    const review = await request();
    const submitted = await refusal(
      inTx((tx) =>
        repo.saveReview(
          tx,
          testChange({
            id: review.id,
            state: 'SUBMITTED',
            submittedAt: later(5),
            version: 1,
          }),
        ),
      ),
    );
    expect(submitted).toEqual({
      code: 'ENGAGEMENT_WRITE_REJECTED',
      constraint: 'reviews_submission_undecided_check',
    });
    expect(await inTx((tx) => repo.loadReview(tx, review.id))).toEqual(review);
    // the guard is back after every probe that dropped it
    const present = await inTx((tx) =>
      tx.query(
        `SELECT 1 AS present FROM pg_constraint WHERE conname = 'reviews_submission_undecided_check'`,
      ),
    );
    expect(present.rows).toHaveLength(1);
  });

  test('a save is a compare-and-set: a stale save is VERSION_CONFLICT and writes nothing; an unknown review is not found', async () => {
    const review = await request();
    const saved = await inTx((tx) =>
      repo.saveReview(
        tx,
        testChange({ id: review.id, state: 'REQUESTED', submittedAt: null, version: 1 }),
      ),
    );
    expect(saved).toMatchObject({ state: 'REQUESTED', version: 2 });
    // the state did not move, so its time did not either
    expect(saved.stateChangedAt).toEqual(review.stateChangedAt);
    const stale = await refusal(
      inTx((tx) =>
        repo.saveReview(
          tx,
          testChange({ id: review.id, state: 'REQUESTED', submittedAt: null, version: 1 }),
        ),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => repo.loadReview(tx, review.id))).toEqual(saved);
    const unknown = await refusal(
      inTx((tx) =>
        repo.saveReview(
          tx,
          testChange({ id: newId(), state: 'REQUESTED', submittedAt: null, version: 1 }),
        ),
      ),
    );
    expect(unknown.code).toBe('ENGAGEMENT_REVIEW_NOT_FOUND');
  });

  test('two saves racing at one version: exactly one wins', async () => {
    const review = await request();
    const results = await Promise.allSettled(
      [0, 1].map(() =>
        inTx((tx) =>
          repo.saveReview(
            tx,
            testChange({
              id: review.id,
              state: 'REQUESTED',
              submittedAt: null,
              version: 1,
            }),
          ),
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  test('once the guard is relaxed: a submission is a compare-and-set with its instant, and a stale one writes nothing', async () => {
    let submitted: Review | undefined;
    const outcome = await withoutSubmissionGuard(async (tx) => {
      const review = await newReview(tx);
      submitted = await repo.saveReview(
        tx,
        testChange({
          id: review.id,
          state: 'SUBMITTED',
          submittedAt: later(5),
          version: 1,
        }),
      );
      return repo.saveReview(
        tx,
        testChange({
          id: review.id,
          state: 'SUBMITTED',
          submittedAt: later(6),
          version: 1,
        }),
      );
    });
    expect(submitted).toMatchObject({ state: 'SUBMITTED', submittedAt: later(5), version: 2 });
    expect(outcome.code).toBe('VERSION_CONFLICT');
  });

  test('once the guard is relaxed: submitted exactly when SUBMITTED, not before the request, and written once', async () => {
    const submitWith = (state: 'REQUESTED' | 'SUBMITTED', submittedAt: Date | null) =>
      withoutSubmissionGuard(async (tx) => {
        const review = await newReview(tx);
        return repo.saveReview(tx, testChange({ id: review.id, state, submittedAt, version: 1 }));
      });
    expect(await submitWith('SUBMITTED', null)).toEqual({
      code: 'ENGAGEMENT_WRITE_REJECTED',
      constraint: 'reviews_submitted_check',
    });
    expect((await submitWith('SUBMITTED', later(-1))).constraint).toBe('reviews_submitted_check');
    expect((await submitWith('REQUESTED', later(1))).constraint).toBe('reviews_submitted_check');
    expect((await submitWith('SUBMITTED', later(1))).value?.state).toBe('SUBMITTED');
    const afterSubmission = (state: 'REQUESTED' | 'SUBMITTED', submittedAt: Date | null) =>
      withoutSubmissionGuard(async (tx) => {
        const review = await newReview(tx);
        await repo.saveReview(
          tx,
          testChange({
            id: review.id,
            state: 'SUBMITTED',
            submittedAt: later(5),
            version: 1,
          }),
        );
        return repo.saveReview(tx, testChange({ id: review.id, state, submittedAt, version: 2 }));
      });
    expect(await afterSubmission('REQUESTED', null)).toEqual({
      code: 'ENGAGEMENT_WRITE_CONFLICT',
      constraint: 'reviews_submitted_fixed',
    });
    expect((await afterSubmission('SUBMITTED', later(9))).constraint).toBe(
      'reviews_submitted_fixed',
    );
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
      inTx((tx) =>
        repo.saveReview(
          tx,
          testChange({
            id: review.id,
            state: 'PUBLISHED' as never,
            submittedAt: null,
            version: 1,
          }),
        ),
      ),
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
