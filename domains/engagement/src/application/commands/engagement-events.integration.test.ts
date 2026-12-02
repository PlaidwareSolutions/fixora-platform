import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  constraintOf,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import { notificationRepository } from '../../infrastructure/repositories/notification-repository.js';
import { retryNotificationCommand } from './notification-commands.js';
import {
  SETTINGS,
  STAFF,
  type World,
  actorOf,
  contracts,
  ensureCatalogueTemplates,
  inContext,
  newId,
  newWorld,
  runJob,
} from './engagement-app.test-support.js';

/**
 * FIX-ENG-004 on real PostgreSQL (plan section 7): AC-1, each event is written in the transaction of
 * its state change through the REAL outbox (a rolled-back command writes none; a failing append rolls
 * the change back); AC-3, a withdrawn consent or a disabled preference is honoured at the next
 * delivery whatever the projection says; AC-4, a forced delivery failure reaches the final failure,
 * escalated (the business record it is about is proven untouched by the worker suite); and the jobs' runtime (D-8 to D-10): a withheld
 * notice is marked once and never retried, a stale SENT is recorded once for a person.
 */
const CONSUMER = actorOf('engagement.work-completed');

describe('FIX-ENG-004: events through the outbox, and the delivery jobs', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  let w: World | undefined;
  const world = (): World => (w ??= newWorld(db));
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
  const events = async (id: string) =>
    (await readOutboxEvents(db(), { aggregateId: id })).map((e) => e.event_type);
  const load = (id: string) => uow((tx) => notificationRepository.loadNotification(tx, id));
  const attempts = (id: string) => uow((tx) => notificationRepository.listDeliveryAttempts(tx, id));

  async function queued(recipient = newId(), type = 'WORK_COMPLETED') {
    await ensureCatalogueTemplates(world().app, inTx);
    const created = await uow((tx) =>
      world().app.commands.createNotification(tx, {
        actor: CONSUMER,
        recipientUserId: recipient,
        notificationType: type,
        channel: 'IN_APP',
        relatedRecordId: newId(),
        sourceEventId: newId(),
      }),
    );
    await uow((tx) =>
      world().app.commands.queueNotification(tx, {
        actor: CONSUMER,
        operationId: newId(),
        notificationId: created.aggregateId,
      }),
    );
    return { id: created.aggregateId, recipient };
  }

  /** Records a failed answer on a fresh open attempt (what a channel that can fail would do). */
  async function failAttempt(id: string, outcome: 'FAILED_TRANSIENT' | 'FAILED_PERMANENT') {
    const open = (await attempts(id)).at(-1);
    if (open?.outcomeCode !== null) throw new Error('no open attempt');
    return uow((tx) =>
      world().app.commands.recordDeliveryStatus(tx, {
        actor: actorOf('engagement.send-notification'),
        operationId: newId(),
        notificationId: id,
        deliveryAttemptId: open.id,
        outcome,
      }),
    );
  }

  test('AC-1: create, queue, send and deliver write NOTIFICATION_CREATED, _SENT and _DELIVERED in their own transactions, validated by the real outbox', async () => {
    const { id } = await queued();
    expect(await events(id)).toEqual(['fixora.engagement.notification_created']);
    const run = await runJob(world().worker.sendNotificationJob);
    expect(run.outcome).toBe('succeeded');
    expect((await load(id))?.state).toBe('DELIVERED');
    expect(await events(id)).toEqual([
      'fixora.engagement.notification_created',
      'fixora.engagement.notification_sent',
      'fixora.engagement.notification_delivered',
    ]);
    const rows = await readOutboxEvents(db(), { aggregateId: id });
    const sent = rows.find((r) => r.event_type === 'fixora.engagement.notification_sent');
    // FIX-ENG-002 review m1: the basis is carried, never a claimed consent; no person in any event
    expect(sent?.payload_json).toMatchObject({ consent_basis: 'NOT_REQUIRED', attempt_number: 1 });
    expect(sent?.actor_id).toBe(actorOf('engagement.send-notification').id);
    for (const row of rows)
      expect(JSON.stringify(row.payload_json)).not.toMatch(/(?<!campaign_)recipient|user_id/);
  });

  test('AC-1: a command rolled back after its append writes no event, and a failing append rolls the state change back', async () => {
    const { id } = await queued();
    const before = await events(id);
    await expect(
      uow(async (tx) => {
        await world().app.commands.sendMessage(tx, {
          actor: CONSUMER,
          operationId: newId(),
          notificationId: id,
        });
        throw new Error('rolled back after the append');
      }),
    ).rejects.toThrow('rolled back');
    expect(await events(id)).toEqual(before);
    expect((await load(id))?.state).toBe('QUEUED');
    // an outbox whose append fails: the move into SENT is rolled back with it
    const broken = newWorld(db, {
      outbox: {
        ...createOutbox({ contracts }),
        append: () => Promise.reject(new Error('the outbox refused')),
      },
    });
    await expect(
      inContext(() =>
        broken.app.deliverInApp({ actor: CONSUMER, operationId: newId(), notificationId: id }),
      ),
    ).rejects.toThrow('the outbox refused');
    expect((await load(id))?.state).toBe('QUEUED');
    expect(await attempts(id)).toEqual([]);
    expect(await events(id)).toEqual(before);
  });

  test('a suppression and a review request publish SUPPRESSION_CREATED and REVIEW_REQUESTED, naming no person', async () => {
    const suppressionId = newId();
    await uow((tx) =>
      world().app.commands.createSuppression(tx, {
        actor: STAFF,
        operationId: suppressionId,
        userId: newId(),
        channel: 'EMAIL',
        reasonCode: 'HARD_BOUNCE',
      }),
    );
    const workOrderId = newId();
    const review = await uow((tx) =>
      world().app.commands.requestReview(tx, {
        actor: CONSUMER,
        workOrderId,
        requestedOfUserId: newId(),
      }),
    );
    const s = await readOutboxEvents(db(), { aggregateId: suppressionId });
    expect(s.map((e) => [e.event_type, e.payload_json])).toEqual([
      [
        'fixora.engagement.suppression_created',
        {
          suppression_id: suppressionId,
          channel: 'EMAIL',
          effective_at: expect.any(String) as unknown,
        },
      ],
    ]);
    const r = await readOutboxEvents(db(), { aggregateId: review.aggregateId });
    expect(r.map((e) => [e.event_type, e.payload_json])).toEqual([
      [
        'fixora.engagement.review_requested',
        {
          review_id: review.aggregateId,
          work_order_id: workOrderId,
          requested_at: expect.any(String) as unknown,
        },
      ],
    ]);
  });

  test('AC-3 (lagging projection): the projection still says enabled; Customer & Identity says disabled, or no consent: the send withholds, marks once and is never retried', async () => {
    for (const answer of [
      { consent: 'NOT_REQUIRED', preference: 'DISABLED' },
      { consent: 'NOT_GRANTED', preference: 'ENABLED' },
    ]) {
      const { id, recipient } = await queued();
      // the projection lags: it says the topic is on (the send never reads it, invariant 1)
      await uow((tx) =>
        tx.query(
          `INSERT INTO engagement.preference_projections (user_id, channel, topic, enabled, source_occurred_at)
           VALUES ($1, 'IN_APP', 'service_updates', true, now())`,
          [recipient],
        ),
      );
      world().answers.set(recipient, answer);
      await runJob(world().worker.sendNotificationJob);
      const n = await load(id);
      expect(n?.state, JSON.stringify(answer)).toBe('QUEUED');
      expect(n?.withheldReason).toBe(
        answer.consent === 'NOT_GRANTED' ? 'CONSENT_NOT_GRANTED' : 'PREFERENCE_NOT_ENABLED',
      );
      expect(await attempts(id)).toEqual([]);
      // OD-ENG-003-01 placeholder C: consent comes back; the job never retries the withheld notice,
      // even once the send's operation key has expired (the withheld mark holds it, D-8)
      world().answers.delete(recipient);
      await uow((tx) =>
        tx.query('DELETE FROM engagement.aggregate_operations WHERE aggregate_id = $1', [id]),
      );
      await runJob(world().worker.sendNotificationJob);
      expect((await load(id))?.state).toBe('QUEUED');
      const audits = (
        await readAuditEvents(db(), { actorId: actorOf('engagement.send-notification').id })
      )
        .filter((row) => row.resource_id === id)
        .map((row) => row.action);
      expect(audits).toEqual(['engagement.notification.withheld']);
      expect(await events(id)).toEqual(['fixora.engagement.notification_created']);
    }
  });

  test('a port failure sends nothing and the next run delivers; it is never read as a pass', async () => {
    const { id, recipient } = await queued();
    world().answers.set(recipient, new Error('identity down'));
    const failed = await runJob(world().worker.sendNotificationJob);
    expect(failed.outcome).toBe('partial');
    expect((await load(id))?.state).toBe('QUEUED');
    expect((await load(id))?.withheldAt).toBeNull();
    world().answers.delete(recipient);
    await runJob(world().worker.sendNotificationJob);
    expect((await load(id))?.state).toBe('DELIVERED');
  });

  test('AC-4: a forced failure retries to the budget, then ends FAILED_FINAL with its reason, escalated and published', async () => {
    const { id } = await queued();
    // the first send, with the channel failing instead of answering
    await uow((tx) =>
      world().app.commands.sendMessage(tx, {
        actor: CONSUMER,
        operationId: newId(),
        notificationId: id,
      }),
    );
    await failAttempt(id, 'FAILED_TRANSIENT');
    expect((await load(id))?.state).toBe('FAILED');
    const retry = world().worker.retryDeliveryJob;
    await runJob(retry);
    expect((await load(id))?.state).toBe('RETRYING');
    // inside the backoff nothing is resent
    await runJob(retry);
    expect((await attempts(id)).length).toBe(1);
    world().now = new Date(world().now.getTime() + 61_000);
    await runJob(retry);
    // the in-app answer follows the resend: delivered on the second attempt
    expect((await load(id))?.state).toBe('DELIVERED');
    expect((await attempts(id)).map((a) => a.outcomeCode)).toEqual([
      'FAILED_TRANSIENT',
      'DELIVERED',
    ]);

    // a second notice: every attempt fails, the budget of three is spent
    const second = await queued();
    await uow((tx) =>
      world().app.commands.sendMessage(tx, {
        actor: CONSUMER,
        operationId: newId(),
        notificationId: second.id,
      }),
    );
    await failAttempt(second.id, 'FAILED_TRANSIENT');
    for (let attempt = 2; attempt <= 3; attempt += 1) {
      await runJob(retry); // FAILED -> RETRYING; the backoff holds the resend in this run
      expect((await load(second.id))?.state).toBe('RETRYING');
      // the resend through the job's own command, with a channel that fails instead of answering
      await uow((tx) =>
        retryNotificationCommand(world().app.runtime, tx, {
          actor: actorOf('engagement.retry-delivery'),
          operationId: newId(),
          notificationId: second.id,
          retryPolicy: SETTINGS.retry.retryPolicy,
        }),
      );
      await failAttempt(second.id, 'FAILED_TRANSIENT');
    }
    await runJob(retry);
    const final = await load(second.id);
    expect(final?.state).toBe('FAILED_FINAL');
    const failedEvents = (await readOutboxEvents(db(), { aggregateId: second.id }))
      .filter((e) => e.event_type === 'fixora.engagement.notification_failed')
      .map((e) => e.payload_json as Record<string, unknown>);
    expect(failedEvents.at(-1)).toMatchObject({
      final: true,
      final_reason: 'RETRY_BUDGET_EXHAUSTED',
      escalate: true,
    });
    expect(failedEvents.filter((e) => e.final === false)).toHaveLength(3);
  });

  test('a permanent failure ends FAILED_FINAL at once; with the recheck refusing at the retry, the retry is abandoned (NOT_ELIGIBLE)', async () => {
    const permanent = await queued();
    await uow((tx) =>
      world().app.commands.sendMessage(tx, {
        actor: CONSUMER,
        operationId: newId(),
        notificationId: permanent.id,
      }),
    );
    await failAttempt(permanent.id, 'FAILED_PERMANENT');
    await runJob(world().worker.retryDeliveryJob);
    expect((await load(permanent.id))?.state).toBe('FAILED_FINAL');

    const abandoned = await queued();
    await uow((tx) =>
      world().app.commands.sendMessage(tx, {
        actor: CONSUMER,
        operationId: newId(),
        notificationId: abandoned.id,
      }),
    );
    await failAttempt(abandoned.id, 'FAILED_TRANSIENT');
    await runJob(world().worker.retryDeliveryJob);
    expect((await load(abandoned.id))?.state).toBe('RETRYING');
    world().answers.set(abandoned.recipient, { consent: 'NOT_REQUIRED', preference: 'DISABLED' });
    world().now = new Date(world().now.getTime() + 2 * 60_000);
    await runJob(world().worker.retryDeliveryJob);
    expect((await load(abandoned.id))?.state).toBe('FAILED_FINAL');
    const last = (await readOutboxEvents(db(), { aggregateId: abandoned.id })).at(-1);
    expect(last?.payload_json).toMatchObject({
      final: true,
      final_reason: 'NOT_ELIGIBLE',
      escalate: true,
    });
  });

  test('a stale SENT (an open attempt past the configured age) is recorded once for a person and never completed', async () => {
    const { id } = await queued();
    await uow((tx) =>
      world().app.commands.sendMessage(tx, {
        actor: CONSUMER,
        operationId: newId(),
        notificationId: id,
      }),
    );
    await runJob(world().worker.sendNotificationJob);
    const stale = (action: string) =>
      readAuditEvents(db(), { actorId: actorOf('engagement.send-notification').id }).then((rows) =>
        rows.filter((r) => r.resource_id === id && r.action === action),
      );
    expect(await stale('engagement.notification.stale-sent')).toHaveLength(0);
    world().now = new Date(world().now.getTime() + 16 * 60_000);
    await runJob(world().worker.sendNotificationJob);
    await runJob(world().worker.sendNotificationJob);
    expect(await stale('engagement.notification.stale-sent')).toHaveLength(1);
    // review m-1: the durable mark holds after every operation key of the notice has expired
    await uow((tx) =>
      tx.query('DELETE FROM engagement.aggregate_operations WHERE aggregate_id = $1', [id]),
    );
    await runJob(world().worker.sendNotificationJob);
    expect(await stale('engagement.notification.stale-sent')).toHaveLength(1);
    expect((await load(id))?.staleFlaggedAt).toBeInstanceOf(Date);
    // the database holds the mark write-once too
    const rewrite = await rejection(
      uow((tx) =>
        tx.query(
          "UPDATE engagement.notifications SET stale_flagged_at = now() + interval '1 hour' WHERE id = $1",
          [id],
        ),
      ),
    );
    expect(constraintOf(rewrite)).toBe('notifications_stale_fixed');
    expect((await load(id))?.state).toBe('SENT');
    expect((await attempts(id)).map((a) => a.outcomeCode)).toEqual([null]);
  });

  test('review m-1: a page of already-surfaced stale notices never starves a newer one', async () => {
    const paged = newWorld(db, { pageSize: 1 });
    paged.now = world().now;
    const ids: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const { id } = await queued();
      await uow((tx) =>
        paged.app.commands.sendMessage(tx, {
          actor: CONSUMER,
          operationId: newId(),
          notificationId: id,
        }),
      );
      ids.push(id);
    }
    paged.now = new Date(paged.now.getTime() + 16 * 60_000);
    await runJob(paged.worker.sendNotificationJob);
    await runJob(paged.worker.sendNotificationJob);
    await runJob(paged.worker.sendNotificationJob);
    for (const id of ids) expect((await load(id))?.staleFlaggedAt, id).toBeInstanceOf(Date);
  });
});
