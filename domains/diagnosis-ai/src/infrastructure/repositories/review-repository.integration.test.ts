import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { humanReviewRepository as repository } from './review-repository.js';
import {
  NEEDLE_NOTES,
  appRejection,
  constraintOf,
  createCase,
  newId,
  recordAnalysis,
  rejection,
  type TestHandle,
  closeTestDatabase,
  openTestDatabase,
} from './diagnosis.test-support.js';

/**
 * AC-5 and AC-7 for the HumanReview aggregate (FIX-DIAG-001 D-4, D-8, D-9): a review is its own row
 * apart from the AI analysis it reviews; it is created REQUESTED at version 1; a save is a
 * compare-and-set; a completed review carries its outcome; at most one review per case is open.
 */
describe('FIX-DIAG-001 AC-5, AC-7: the HumanReview repository', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('a review of an analysis is a separate row from it, REQUESTED at version 1', async () => {
    const c = await inTx((tx) => createCase(tx));
    const analysis = await inTx((tx) => recordAnalysis(tx, c.case.id));
    const review = await inTx((tx) =>
      repository.createReview(tx, {
        diagnosticCaseId: c.case.id,
        aiAnalysisId: analysis.analysis.id,
        requestedAt: new Date(Date.now() - 1000),
      }),
    );
    expect(review).toMatchObject({
      diagnosticCaseId: c.case.id,
      aiAnalysisId: analysis.analysis.id,
      status: 'REQUESTED',
      version: 1,
      reviewerUserId: null,
      outcome: null,
      reviewerNotes: null,
      completedAt: null,
      sourceType: 'HUMAN_REVIEWED',
    });
    expect(review.id).not.toBe(analysis.analysis.id);
    expect(await inTx((tx) => repository.loadReview(tx, review.id))).toEqual(review);
    expect(await inTx((tx) => repository.findOpenReview(tx, c.case.id))).toEqual(review);
    expect(await inTx((tx) => repository.loadReview(tx, newId()))).toBeUndefined();
  });

  test('a review cannot name an analysis of another case, and a case has at most one open review', async () => {
    const one = await inTx((tx) => createCase(tx));
    const two = await inTx((tx) => createCase(tx));
    const analysis = await inTx((tx) => recordAnalysis(tx, one.case.id));
    const foreign = await appRejection(
      inTx((tx) =>
        repository.createReview(tx, {
          diagnosticCaseId: two.case.id,
          aiAnalysisId: analysis.analysis.id,
          requestedAt: new Date(),
        }),
      ),
    );
    expect(constraintOf(foreign)).toBe('human_reviews_analysis_fkey');
    await inTx((tx) =>
      repository.createReview(tx, { diagnosticCaseId: two.case.id, requestedAt: new Date() }),
    );
    const second = await appRejection(
      inTx((tx) =>
        repository.createReview(tx, { diagnosticCaseId: two.case.id, requestedAt: new Date() }),
      ),
    );
    expect(second.code).toBe('DIAGNOSIS_WRITE_CONFLICT');
    expect(constraintOf(second)).toBe('human_reviews_one_open_key');
  });

  test('save is compare-and-set: progress, completion, then a stale save is VERSION_CONFLICT and changes nothing', async () => {
    const c = await inTx((tx) => createCase(tx));
    const reviewer = newId();
    const created = await inTx((tx) =>
      repository.createReview(tx, {
        diagnosticCaseId: c.case.id,
        requestedAt: new Date(Date.now() - 5000),
      }),
    );
    const claimed = await inTx((tx) =>
      repository.saveReview(tx, {
        id: created.id,
        version: 1,
        status: 'IN_PROGRESS',
        reviewerUserId: reviewer,
        outcome: null,
        reviewerNotes: null,
        completedAt: null,
      }),
    );
    expect(claimed).toMatchObject({ status: 'IN_PROGRESS', version: 2, reviewerUserId: reviewer });
    const completedAt = new Date(Date.now() - 100);
    const done = await inTx((tx) =>
      repository.saveReview(tx, {
        id: created.id,
        version: 2,
        status: 'COMPLETED',
        reviewerUserId: reviewer,
        outcome: 'RESULT_READY',
        reviewerNotes: NEEDLE_NOTES,
        completedAt,
      }),
    );
    expect(done).toMatchObject({
      status: 'COMPLETED',
      version: 3,
      outcome: 'RESULT_READY',
      reviewerNotes: NEEDLE_NOTES,
      completedAt,
    });
    const stale = await appRejection(
      inTx((tx) =>
        repository.saveReview(tx, {
          id: created.id,
          version: 1,
          status: 'IN_PROGRESS',
          reviewerUserId: reviewer,
          outcome: null,
          reviewerNotes: null,
          completedAt: null,
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(stale.details).toEqual({ current_version: 3 });
    expect(await inTx((tx) => repository.loadReview(tx, created.id))).toEqual(done);
    // a completed review no longer counts as open, so the case may ask for another
    expect(await inTx((tx) => repository.findOpenReview(tx, c.case.id))).toBeUndefined();
    await inTx((tx) =>
      repository.createReview(tx, { diagnosticCaseId: c.case.id, requestedAt: new Date() }),
    );
  });

  test('two concurrent saves at one version: exactly one commits', async () => {
    const c = await inTx((tx) => createCase(tx));
    const created = await inTx((tx) =>
      repository.createReview(tx, { diagnosticCaseId: c.case.id, requestedAt: new Date() }),
    );
    const attempt = () =>
      inTx((tx) =>
        repository.saveReview(tx, {
          id: created.id,
          version: 1,
          status: 'IN_PROGRESS',
          reviewerUserId: newId(),
          outcome: null,
          reviewerNotes: null,
          completedAt: null,
        }),
      ).then(
        () => 'committed',
        (error: unknown) => (error as { code?: string }).code,
      );
    expect((await Promise.all([attempt(), attempt()])).sort()).toEqual([
      'VERSION_CONFLICT',
      'committed',
    ]);
  });

  test('a completed review needs outcome, completion time and reviewer; an open one has none of them', async () => {
    const c = await inTx((tx) => createCase(tx));
    const created = await inTx((tx) =>
      repository.createReview(tx, { diagnosticCaseId: c.case.id, requestedAt: new Date() }),
    );
    const incomplete = await appRejection(
      inTx((tx) =>
        repository.saveReview(tx, {
          id: created.id,
          version: 1,
          status: 'COMPLETED',
          reviewerUserId: newId(),
          outcome: null,
          reviewerNotes: null,
          completedAt: null,
        }),
      ),
    );
    expect(constraintOf(incomplete)).toBe('human_reviews_completed_check');
    const early = await appRejection(
      inTx((tx) =>
        repository.saveReview(tx, {
          id: created.id,
          version: 1,
          status: 'IN_PROGRESS',
          reviewerUserId: newId(),
          outcome: 'RESULT_READY',
          reviewerNotes: null,
          completedAt: null,
        }),
      ),
    );
    expect(constraintOf(early)).toBe('human_reviews_completed_check');
    expect((await inTx((tx) => repository.loadReview(tx, created.id)))?.version).toBe(1);
  });

  test('a missing review is DIAGNOSIS_REVIEW_NOT_FOUND; malformed state is a TypeError; the queue is oldest first', async () => {
    const missing = await appRejection(
      inTx((tx) =>
        repository.saveReview(tx, {
          id: newId(),
          version: 1,
          status: 'IN_PROGRESS',
          reviewerUserId: null,
          outcome: null,
          reviewerNotes: null,
          completedAt: null,
        }),
      ),
    );
    expect(missing.code).toBe('DIAGNOSIS_REVIEW_NOT_FOUND');
    const bad = await rejection(
      inTx((tx) =>
        repository.saveReview(tx, {
          id: newId(),
          version: 1,
          status: 'DONE' as never,
          reviewerUserId: null,
          outcome: null,
          reviewerNotes: null,
          completedAt: null,
        }),
      ),
    );
    expect(bad).toBeInstanceOf(TypeError);
    const older = await inTx(async (tx) =>
      repository.createReview(tx, {
        diagnosticCaseId: (await createCase(tx)).case.id,
        requestedAt: new Date(Date.now() - 500_000),
      }),
    );
    const newer = await inTx(async (tx) =>
      repository.createReview(tx, {
        diagnosticCaseId: (await createCase(tx)).case.id,
        requestedAt: new Date(Date.now() - 400_000),
      }),
    );
    const ids = (await inTx((tx) => repository.listReviewsByStatus(tx, 'REQUESTED', 1000))).map(
      (r) => r.id,
    );
    expect(ids.indexOf(older.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(older.id)).toBeLessThan(ids.indexOf(newer.id));
  });
  test('FIX-DIAG-003 D-10: a COMPLETED review cannot change, and a stale save is still a conflict', async () => {
    const c = await inTx((tx) => createCase(tx));
    const review = await inTx((tx) =>
      repository.createReview(tx, {
        diagnosticCaseId: c.case.id,
        requestedAt: new Date(Date.now() - 1000),
      }),
    );
    const done = await inTx((tx) =>
      repository.saveReview(tx, {
        id: review.id,
        version: review.version,
        status: 'COMPLETED',
        reviewerUserId: newId(),
        outcome: 'RESULT_READY',
        reviewerNotes: null,
        completedAt: new Date(Date.now() - 500),
      }),
    );
    const change = {
      id: review.id,
      version: done.version,
      status: 'IN_PROGRESS' as const,
      reviewerUserId: done.reviewerUserId,
      outcome: null,
      reviewerNotes: null,
      completedAt: null,
    };
    const refused = await appRejection(inTx((tx) => repository.saveReview(tx, change)));
    expect(refused.code).toBe('DIAGNOSIS_REVIEW_COMPLETED');
    const stale = await appRejection(
      inTx((tx) => repository.saveReview(tx, { ...change, version: done.version - 1 })),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => repository.loadReview(tx, review.id))).toEqual(done);
    const listed = await inTx((tx) => repository.listReviewsForCase(tx, c.case.id));
    expect(listed.map((r) => r.id)).toEqual([review.id]);
  });
});
