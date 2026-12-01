import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { useTestDatabase } from '../../infrastructure/repositories/engagement.test-support.js';
import { CONSUMER_NEEDS_PERSON_ACTION, REVIEW_REQUEST_CONSUMER } from './consumers.js';
import {
  type World,
  actorOf,
  consumerNamed,
  deliver,
  envelope,
  inContext,
  newId,
  newWorld,
} from './engagement-app.test-support.js';

/**
 * FIX-HO-014 Part 4 on real PostgreSQL (plan section 12, P4-1, P4-3, P4-4), composed as
 * `fixora-worker` and `fixora-api` compose Engagement, with the real outbox. The consumer of
 * `CUSTOMER_SIGNED_OFF` asks the work order's request creator for feedback once (never the signer,
 * who may be a person at Fixora recording on the homeowner's instruction); an unknown record is
 * recorded for a person; a port that cannot answer is retried. The person asked then submits the
 * founder's five fixed-choice answers once, and `REVIEW_SUBMITTED` carries no answer.
 */
describe('FIX-HO-014 Part 4: feedback after sign-off', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  let w: World | undefined;
  const world = (): World => (w ??= newWorld(db));
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
  const consumer = () => consumerNamed(world().worker.consumers, REVIEW_REQUEST_CONSUMER);
  const reviewsOf = (workOrderId: string) =>
    uow((tx) =>
      tx.query<{ id: string; requested_of_user_id: string; state: string }>(
        'SELECT id, requested_of_user_id, state FROM engagement.reviews WHERE work_order_id = $1',
        [workOrderId],
      ),
    ).then((r) => r.rows);
  const outboxOf = async (aggregateId: string) =>
    (await readOutboxEvents(db(), { aggregateId })).map((e) => ({
      event_type: e.event_type,
      payload: e.payload_json,
    }));

  /** A sign-off of a work order whose request the creator made; the signer is someone else. */
  function signedOff(creator: string | null) {
    const workOrderId = newId();
    const requestId = newId();
    world().owners.set(workOrderId, requestId);
    if (creator !== null) world().owners.set(requestId, creator);
    const event = envelope(CONSUMED_EVENT_TYPES.CUSTOMER_SIGNED_OFF, {
      customer_signoff_id: newId(),
      work_order_id: workOrderId,
      technician_completion_id: newId(),
      signed_off_by_user_id: newId(),
      recorded_for_homeowner: true,
      signed_off_at: '2026-12-01T09:00:00.000Z',
    });
    return { workOrderId, event };
  }

  test('P4-1: one request for the request creator (not the signer), once; a duplicate, a concurrent and a marker-less delivery create no second', async () => {
    const creator = newId();
    const { workOrderId, event } = signedOff(creator);
    const c = consumer();
    const [first, concurrent] = await Promise.all([deliver(db, c, event), deliver(db, c, event)]);
    expect([first.outcome, concurrent.outcome].sort()).toEqual(['applied', 'duplicate']);
    expect((await deliver(db, c, event)).outcome).toBe('duplicate');
    expect(await uow((tx) => c.handle(tx, event))).toBe('skipped');
    const reviews = await reviewsOf(workOrderId);
    expect(reviews).toEqual([
      { id: expect.any(String) as string, requested_of_user_id: creator, state: 'REQUESTED' },
    ]);
    const events = await outboxOf(reviews[0]?.id ?? '');
    expect(events.map((e) => e.event_type)).toEqual(['fixora.engagement.review_requested']);
    // the consumer's registered actor wrote the audit row
    const audit = (await readAuditEvents(db(), { actorId: actorOf(c.name).id })).filter(
      (r) => r.resource_id === reviews[0]?.id,
    );
    expect(audit.map((r) => r.action)).toEqual(['engagement.review.requested']);
  });

  test('P4-1: an unknown record is recorded once for a person; a port that cannot answer is retried and writes nothing', async () => {
    const c = consumer();
    const unknown = signedOff(null);
    expect(await deliver(db, c, unknown.event)).toMatchObject({ result: 'skipped' });
    expect(await uow((tx) => c.handle(tx, unknown.event))).toBe('skipped');
    const rows = (await readAuditEvents(db(), { actorId: actorOf(c.name).id })).filter(
      (r) => r.resource_id === unknown.event.event_id,
    );
    expect(rows.map((r) => [r.action, r.reason])).toEqual([
      [CONSUMER_NEEDS_PERSON_ACTION, 'RECORD_UNKNOWN'],
    ]);
    expect(await reviewsOf(unknown.workOrderId)).toEqual([]);
    const down = signedOff(newId());
    world().owners.set(down.workOrderId, new Error('service execution down'));
    await expect(deliver(db, c, down.event)).rejects.toThrow('service execution down');
    expect(await reviewsOf(down.workOrderId)).toEqual([]);
  });

  test('P4-1: a request already held for another person is recorded for a person and never looped on', async () => {
    const c = consumer();
    const { workOrderId, event } = signedOff(newId());
    await uow((tx) =>
      world().app.commands.requestReview(tx, {
        actor: actorOf(c.name),
        workOrderId,
        requestedOfUserId: newId(),
      }),
    );
    expect(await deliver(db, c, event)).toMatchObject({ outcome: 'applied', result: 'skipped' });
    const rows = (await readAuditEvents(db(), { actorId: actorOf(c.name).id })).filter(
      (r) => r.resource_id === event.event_id,
    );
    expect(rows.map((r) => r.reason)).toEqual(['ENGAGEMENT_REVIEW_ALREADY_REQUESTED']);
    expect(await reviewsOf(workOrderId)).toHaveLength(1);
  });

  test('P4-3, P4-4: the creator submits once; REVIEW_SUBMITTED is written in the same transaction and carries no answer', async () => {
    const creator = newId();
    const { workOrderId, event } = signedOff(creator);
    await deliver(db, consumer(), event);
    const review = await inContext(() =>
      world().app.queries.getReviewForWorkOrder(creator, workOrderId),
    );
    const submitted = await uow((tx) =>
      world().app.commands.submitReview(tx, {
        actor: { type: 'user', userId: creator },
        operationId: newId(),
        reviewId: review.id,
        expectedVersion: review.version,
        answers: {
          arrived_in_window: 'NO',
          work_explained: 'PARTLY',
          problem_fixed: 'TOO_EARLY_TO_TELL',
          area_left_clean: 'YES',
          would_book_again: 'MAYBE',
        },
      }),
    );
    expect(submitted.data.state).toBe('SUBMITTED');
    const events = await outboxOf(review.id);
    expect(events.map((e) => e.event_type)).toEqual([
      'fixora.engagement.review_requested',
      'fixora.engagement.review_submitted',
    ]);
    expect(events[1]?.payload).toEqual({
      review_id: review.id,
      work_order_id: workOrderId,
      submitted_at: submitted.data.submitted_at,
    });
    expect(JSON.stringify(events)).not.toMatch(/PARTLY|MAYBE|TOO_EARLY/);
    // no double feedback
    const again = await uow((tx) =>
      world().app.commands.submitReview(tx, {
        actor: { type: 'user', userId: creator },
        operationId: newId(),
        reviewId: review.id,
        expectedVersion: submitted.data.version,
        answers: {},
      }),
    ).catch((error: unknown) => error);
    expect(again).toMatchObject({ code: 'ENGAGEMENT_INVALID_STATE_TRANSITION' });
    expect((await outboxOf(review.id)).length).toBe(2);
  });
});
