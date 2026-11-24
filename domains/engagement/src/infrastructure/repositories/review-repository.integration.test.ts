import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { later, newId, refusal, useTestDatabase } from './engagement.test-support.js';
import { reviewRepository as repo } from './review-repository.js';

/**
 * AC-2 of FIX-ENG-001 against a real PostgreSQL: the Review aggregate (decision D-11; OD-W7-06
 * option A, founder round 19: private feedback to Fixora after a job, never published, no score).
 * One request per job; a save is a compare-and-set; a submission has its instant exactly when
 * SUBMITTED, not before the request, and is written once; nothing is deleted.
 */
describe('FIX-ENG-001: the Review aggregate', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const direct = (sql: string, params: readonly unknown[] = []) =>
    refusal(inTx((tx) => tx.query(sql, params as never[])));
  const request = (workOrderId = newId()) =>
    inTx((tx) =>
      repo.createReview(tx, { workOrderId, requestedOfUserId: newId(), requestedAt: later(0) }),
    );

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

  test('a submission is a compare-and-set; a stale save is VERSION_CONFLICT and writes nothing', async () => {
    const review = await request();
    const submitted = await inTx((tx) =>
      repo.saveReview(tx, { id: review.id, state: 'SUBMITTED', submittedAt: later(5), version: 1 }),
    );
    expect(submitted).toMatchObject({ state: 'SUBMITTED', submittedAt: later(5), version: 2 });
    expect(submitted.stateChangedAt.getTime()).toBeGreaterThan(review.stateChangedAt.getTime());
    const stale = await refusal(
      inTx((tx) =>
        repo.saveReview(tx, {
          id: review.id,
          state: 'SUBMITTED',
          submittedAt: later(6),
          version: 1,
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => repo.loadReview(tx, review.id))).toEqual(submitted);
    const unknown = await refusal(
      inTx((tx) =>
        repo.saveReview(tx, { id: newId(), state: 'SUBMITTED', submittedAt: later(5), version: 1 }),
      ),
    );
    expect(unknown.code).toBe('ENGAGEMENT_REVIEW_NOT_FOUND');
  });

  test('two submissions racing at one version: exactly one wins', async () => {
    const review = await request();
    const results = await Promise.allSettled(
      [5, 6].map((minutes) =>
        inTx((tx) =>
          repo.saveReview(tx, {
            id: review.id,
            state: 'SUBMITTED',
            submittedAt: later(minutes),
            version: 1,
          }),
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  test('submitted exactly when SUBMITTED and not before the request; a submission is written once', async () => {
    const review = await request();
    const missing = await refusal(
      inTx((tx) =>
        repo.saveReview(tx, { id: review.id, state: 'SUBMITTED', submittedAt: null, version: 1 }),
      ),
    );
    expect(missing).toEqual({
      code: 'ENGAGEMENT_WRITE_REJECTED',
      constraint: 'reviews_submitted_check',
    });
    const early = await refusal(
      inTx((tx) =>
        repo.saveReview(tx, {
          id: review.id,
          state: 'SUBMITTED',
          submittedAt: later(-1),
          version: 1,
        }),
      ),
    );
    expect(early.constraint).toBe('reviews_submitted_check');
    const requestedWithTime = await refusal(
      inTx((tx) =>
        repo.saveReview(tx, {
          id: review.id,
          state: 'REQUESTED',
          submittedAt: later(1),
          version: 1,
        }),
      ),
    );
    expect(requestedWithTime.constraint).toBe('reviews_submitted_check');
    await inTx((tx) =>
      repo.saveReview(tx, { id: review.id, state: 'SUBMITTED', submittedAt: later(5), version: 1 }),
    );
    const undone = await refusal(
      inTx((tx) =>
        repo.saveReview(tx, { id: review.id, state: 'REQUESTED', submittedAt: null, version: 2 }),
      ),
    );
    expect(undone).toEqual({
      code: 'ENGAGEMENT_WRITE_CONFLICT',
      constraint: 'reviews_submitted_fixed',
    });
    const rewritten = await refusal(
      inTx((tx) =>
        repo.saveReview(tx, {
          id: review.id,
          state: 'SUBMITTED',
          submittedAt: later(9),
          version: 2,
        }),
      ),
    );
    expect(rewritten.constraint).toBe('reviews_submitted_fixed');
  });

  test("a review's identity is fixed, its states are REQUESTED and SUBMITTED only, and it is never deleted", async () => {
    const review = await request();
    for (const [column, value] of [
      ['work_order_id', newId()],
      ['requested_of_user_id', newId()],
      ['requested_at', later(30)],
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
        repo.saveReview(tx, {
          id: review.id,
          state: 'PUBLISHED' as never,
          submittedAt: null,
          version: 1,
        }),
      ),
    ).rejects.toThrow(/state must be REQUESTED or SUBMITTED/);
    const deleted = await direct(`DELETE FROM engagement.reviews WHERE id = $1`, [review.id]);
    expect(deleted.constraint).toBe('reviews_no_delete');
  });
});
