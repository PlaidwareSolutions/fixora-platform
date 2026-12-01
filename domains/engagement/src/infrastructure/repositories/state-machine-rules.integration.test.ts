import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { Notification } from '../../domain/aggregates/model.js';
import {
  type NotificationResult,
  abandonRetry,
  deliveryOutcomeStep,
  dispatchNotification,
  failNotification,
  queueNotification,
  recordDelivered,
  recordDeliveryFailed,
  resendNotification,
  scheduleRetry,
} from '../../domain/state-machines/notification-operations.js';
import { submitReview } from '../../domain/state-machines/review-operations.js';
import { NO_FEEDBACK_ANSWERS } from '../../domain/value-objects/vocabulary.js';
import {
  createNotification,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './engagement.test-support.js';
import { notificationRepository as repo } from './notification-repository.js';
import { reviewRepository } from './review-repository.js';
import { suppressionRepository } from './suppression-repository.js';
import { templateRepository } from './template-repository.js';

/**
 * FIX-ENG-003 against a real PostgreSQL (plan section 6, AC-3): the operations composed with the
 * FIX-ENG-001 repositories the way FIX-ENG-002 will compose them. The full paths reach `DELIVERED`
 * and `FAILED_FINAL` only through the operations; a send appends its attempt under the version and
 * moves in the same transaction; an ambiguous answer leaves the notice `SENT`; a hand-made change
 * writes nothing; two operations racing at one version: exactly one wins; a review is never
 * submitted.
 */
const POLICY = { policyName: 'engagement.delivery-retry', policyVersion: 1, maxAttempts: 2 };

describe('FIX-ENG-003: the rules over the repositories', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  const facts = (n: Notification, suppressions: readonly unknown[] = []) => ({
    consent: {
      source: 'CUSTOMER_IDENTITY',
      userId: n.recipientUserId,
      channel: n.channel,
      granted: true,
      basis: 'NOT_REQUIRED',
    },
    preference: {
      source: 'CUSTOMER_IDENTITY',
      userId: n.recipientUserId,
      channel: n.channel,
      topic: 'service_updates',
      enabled: true,
    },
    suppressions,
    quietHours: null,
  });

  const save = async (tx: Transaction, result: NotificationResult) =>
    repo.saveNotification(tx, result.change);

  /** The FIX-ENG-002 send shape: append the attempt under the version, reload, check, save. */
  async function send(tx: Transaction, id: string, mode: 'first' | 'retry'): Promise<Notification> {
    const loaded = await repo.loadNotification(tx, id);
    if (loaded === undefined) throw new Error('missing');
    const { notificationVersion } = await repo.appendDeliveryAttempt(tx, id, loaded.version, {
      attemptedAt: later(1),
    });
    const n = { ...loaded, version: notificationVersion };
    const input = {
      templateVersion: await templateRepository.loadTemplateVersion(tx, n.templateVersionId),
      attempts: await repo.listDeliveryAttempts(tx, id),
      facts: facts(n, await suppressionRepository.listSuppressions(tx, n.recipientUserId)),
      retryPolicy: POLICY,
    };
    return save(
      tx,
      mode === 'first' ? dispatchNotification(n, input) : resendNotification(n, input),
    );
  }

  async function answer(tx: Transaction, id: string, outcomeCode: string): Promise<Notification> {
    const n = await repo.loadNotification(tx, id);
    if (n === undefined) throw new Error('missing');
    const open = (await repo.listDeliveryAttempts(tx, id)).at(-1);
    if (open === undefined) throw new Error('no attempt');
    const { notificationVersion } = await repo.recordDeliveryOutcome(tx, id, n.version, {
      deliveryAttemptId: open.id,
      outcomeCode,
      outcomeRecordedAt: later(2),
    });
    return { ...n, version: notificationVersion };
  }

  test('CREATED to DELIVERED through the operations: each save under the version read', async () => {
    const created = await inTx((tx) => createNotification(tx));
    const queued = await inTx((tx) => save(tx, queueNotification(created)));
    expect(queued).toMatchObject({ state: 'QUEUED', version: 2 });
    const sent = await inTx((tx) => send(tx, created.id, 'first'));
    expect(sent).toMatchObject({ state: 'SENT', version: 4 });
    const delivered = await inTx(async (tx) => {
      const n = await answer(tx, created.id, 'DELIVERED');
      return save(tx, recordDelivered(n, { attempts: await repo.listDeliveryAttempts(tx, n.id) }));
    });
    expect(delivered).toMatchObject({ state: 'DELIVERED', version: 6 });
  });

  test('an ambiguous answer leaves the notice SENT: recordDelivered refuses and the transaction writes nothing', async () => {
    const created = await inTx((tx) => createNotification(tx));
    await inTx((tx) => save(tx, queueNotification(created)));
    await inTx((tx) => send(tx, created.id, 'first'));
    const refused = await refusal(
      inTx(async (tx) => {
        const n = await answer(tx, created.id, 'UNKNOWN');
        return save(
          tx,
          recordDelivered(n, { attempts: await repo.listDeliveryAttempts(tx, n.id) }),
        );
      }),
    );
    expect(refused.code).toBe('ENGAGEMENT_PRECONDITION_NOT_MET');
    // the whole unit of work rolled back: the outcome too
    expect(await inTx((tx) => repo.loadNotification(tx, created.id))).toMatchObject({
      state: 'SENT',
      version: 4,
    });
    expect(
      (await inTx((tx) => repo.listDeliveryAttempts(tx, created.id)))[0]?.outcomeCode,
    ).toBeNull();
  });

  test('no answer yet: the attempt stays open and the notice SENT; the answer recorded later delivers (review M1)', async () => {
    const created = await inTx((tx) => createNotification(tx));
    await inTx((tx) => save(tx, queueNotification(created)));
    await inTx((tx) => send(tx, created.id, 'first'));
    // a timeout writes nothing: the outcome stays NULL
    const waiting = await inTx(async (tx) => {
      const n = await repo.loadNotification(tx, created.id);
      if (n === undefined) throw new Error('missing');
      return deliveryOutcomeStep(n, await repo.listDeliveryAttempts(tx, n.id));
    });
    expect(waiting).toEqual({ operation: null, awaiting: 'AWAIT_ANSWER' });
    const delivered = await inTx(async (tx) => {
      const n = await answer(tx, created.id, 'DELIVERED');
      return save(tx, recordDelivered(n, { attempts: await repo.listDeliveryAttempts(tx, n.id) }));
    });
    expect(delivered.state).toBe('DELIVERED');
  });

  test('a terminal UNKNOWN is a dead end for the attempt: the notice stays SENT and is flagged for a person (review M1)', async () => {
    const created = await inTx((tx) => createNotification(tx));
    await inTx((tx) => save(tx, queueNotification(created)));
    await inTx((tx) => send(tx, created.id, 'first'));
    const step = await inTx(async (tx) => {
      const n = await answer(tx, created.id, 'UNKNOWN');
      return deliveryOutcomeStep(n, await repo.listDeliveryAttempts(tx, n.id));
    });
    expect(step).toMatchObject({ operation: null, awaiting: 'NEEDS_PERSON', escalate: true });
    expect(await inTx((tx) => repo.loadNotification(tx, created.id))).toMatchObject({
      state: 'SENT',
    });
    // the slot is written once: a later DELIVERED cannot overwrite it
    const rewrite = await refusal(inTx((tx) => answer(tx, created.id, 'DELIVERED')));
    expect(rewrite.code).toBe('ENGAGEMENT_WRITE_CONFLICT');
  });

  test('a failure is retried within the budget, then ends FAILED_FINAL flagged', async () => {
    const created = await inTx((tx) => createNotification(tx));
    await inTx((tx) => save(tx, queueNotification(created)));
    await inTx((tx) => send(tx, created.id, 'first'));
    const fail = (tx: Transaction) =>
      answer(tx, created.id, 'FAILED_TRANSIENT').then(async (n) =>
        save(tx, recordDeliveryFailed(n, { attempts: await repo.listDeliveryAttempts(tx, n.id) })),
      );
    const failed = await inTx(fail);
    const retrying = await inTx(async (tx) =>
      save(
        tx,
        scheduleRetry(failed, {
          attempts: await repo.listDeliveryAttempts(tx, failed.id),
          retryPolicy: POLICY,
        }),
      ),
    );
    expect(retrying.state).toBe('RETRYING');
    expect((await inTx((tx) => send(tx, created.id, 'retry'))).state).toBe('SENT');
    const failedAgain = await inTx(fail);
    const final = await inTx(async (tx) => {
      const attempts = await repo.listDeliveryAttempts(tx, failedAgain.id);
      const result = failNotification(failedAgain, { attempts, retryPolicy: POLICY });
      expect(result.transition).toMatchObject({
        finalReason: 'RETRY_BUDGET_EXHAUSTED',
        escalate: true,
      });
      return save(tx, result);
    });
    expect(final.state).toBe('FAILED_FINAL');
    expect(await inTx((tx) => repo.listDeliveryAttempts(tx, created.id))).toHaveLength(2);
  });

  test('a suppression recorded before the retry: the resend is refused and abandonRetry ends it (invariant 2)', async () => {
    const created = await inTx((tx) => createNotification(tx));
    await inTx((tx) => save(tx, queueNotification(created)));
    await inTx((tx) => send(tx, created.id, 'first'));
    const failed = await inTx((tx) =>
      answer(tx, created.id, 'FAILED_TRANSIENT').then(async (n) =>
        save(tx, recordDeliveryFailed(n, { attempts: await repo.listDeliveryAttempts(tx, n.id) })),
      ),
    );
    await inTx(async (tx) =>
      save(
        tx,
        scheduleRetry(failed, {
          attempts: await repo.listDeliveryAttempts(tx, failed.id),
          retryPolicy: POLICY,
        }),
      ),
    );
    await inTx((tx) =>
      suppressionRepository.createSuppression(tx, {
        userId: created.recipientUserId,
        channel: created.channel,
        reasonCode: 'COMPLAINT',
        effectiveAt: later(3),
      }),
    );
    const refused = await refusal(inTx((tx) => send(tx, created.id, 'retry')));
    expect(refused.code).toBe('ENGAGEMENT_DELIVERY_NOT_PERMITTED');
    // the attempt appended inside the refused unit of work is gone with it
    expect(await inTx((tx) => repo.listDeliveryAttempts(tx, created.id))).toHaveLength(1);
    const ended = await inTx(async (tx) => {
      const n = await repo.loadNotification(tx, created.id);
      if (n === undefined) throw new Error('missing');
      const suppressions = await suppressionRepository.listSuppressions(tx, n.recipientUserId);
      return save(tx, abandonRetry(n, { facts: facts(n, suppressions) }));
    });
    expect(ended.state).toBe('FAILED_FINAL');
  });

  test('a hand-made change is refused and writes nothing (AC-3)', async () => {
    const created = await inTx((tx) => createNotification(tx));
    await expect(
      inTx((tx) => repo.saveNotification(tx, { id: created.id, state: 'DELIVERED', version: 1 })),
    ).rejects.toThrow(TypeError);
    expect(await inTx((tx) => repo.loadNotification(tx, created.id))).toEqual(created);
  });

  test('two operations racing at one version: exactly one wins', async () => {
    for (let round = 0; round < 5; round += 1) {
      const created = await inTx((tx) => createNotification(tx));
      const results = await Promise.allSettled([
        inTx((tx) => save(tx, queueNotification(created))),
        inTx((tx) => save(tx, queueNotification(created))),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const reasons: unknown[] = results.flatMap((r) =>
        r.status === 'rejected' ? [r.reason as unknown] : [],
      );
      expect(reasons).toEqual([expect.objectContaining({ code: 'VERSION_CONFLICT' })]);
    }
  });

  test('a review request is submitted once through the rule; a second submission is refused and writes nothing (FIX-HO-014 Part 4)', async () => {
    const created = await inTx((tx) =>
      reviewRepository.createReview(tx, {
        workOrderId: newId(),
        requestedOfUserId: newId(),
        requestedAt: later(0),
      }),
    );
    const answers = { ...NO_FEEDBACK_ANSWERS, area_left_clean: 'YES' as const };
    const submitted = await inTx(async (tx) => {
      const r = await reviewRepository.loadReview(tx, created.id);
      if (r === undefined) throw new Error('missing');
      return reviewRepository.saveReview(tx, submitReview(r, answers, later(5)).change);
    });
    expect(submitted).toMatchObject({ state: 'SUBMITTED', answers, version: 2 });
    const refused = await refusal(
      inTx(async (tx) => {
        const r = await reviewRepository.loadReview(tx, created.id);
        if (r === undefined) throw new Error('missing');
        return submitReview(r, NO_FEEDBACK_ANSWERS, later(6));
      }),
    );
    expect(refused.code).toBe('ENGAGEMENT_INVALID_STATE_TRANSITION');
    expect(await inTx((tx) => reviewRepository.loadReview(tx, created.id))).toEqual(submitted);
  });
});
