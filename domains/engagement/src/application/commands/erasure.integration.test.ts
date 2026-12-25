import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { QueryParam, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { RETENTION_EXPIRY_ACTOR_KEY } from '@fixora/platform-retention';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import {
  constraintOf,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import {
  STAFF,
  type World,
  actorOf,
  consumerNamed,
  deliver,
  ensureCatalogueTemplates,
  envelope,
  inContext,
  newId,
  newWorld,
  runJob,
} from './engagement-app.test-support.js';
import { ERASURE_CONSUMERS, resweepHorizonMs } from './erasure.js';
import { PRIVACY_EXPORT_SECTION_FILE } from './privacy-export-section.js';
import { ENGAGEMENT_AGGREGATE_OPERATION_RETENTION } from './retention.js';

/**
 * FIX-ENG-004 D-11, D-12, D-13 on real PostgreSQL: the export section holds the requester's own
 * records and nothing of anyone else's; the erasure participant deletes the user's records only
 * after Trust & Risk cleared the account's intent and its window passed (ADR-0017), a veto wins, the
 * database refuses every other delete, suppressions and audit rows are kept; the operation-key class
 * expires keys older than its cutoff under the retention actor only.
 */
const CONTEXT = () => ({ correlationId: randomUUID(), cancellation: AbortSignal.timeout(5_000) });

describe('FIX-ENG-004: the export section, the erasure participant and the key retention', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  let w: World | undefined;
  const world = (): World => (w ??= newWorld(db));
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
  const count = async (sql: string, params: QueryParam[]) =>
    Number((await uow((tx) => tx.query<{ n: string }>(sql, params))).rows[0]?.n ?? -1);
  const recordsOf = async (user: string) => ({
    notifications: await count(
      'SELECT count(*) AS n FROM engagement.notifications WHERE recipient_user_id = $1',
      [user],
    ),
    attempts: await count(
      `SELECT count(*) AS n FROM engagement.delivery_attempts a JOIN engagement.notifications n
        ON n.id = a.notification_id WHERE n.recipient_user_id = $1`,
      [user],
    ),
    preferences: await count(
      'SELECT count(*) AS n FROM engagement.preference_projections WHERE user_id = $1',
      [user],
    ),
    suppressions: await count(
      'SELECT count(*) AS n FROM engagement.suppressions WHERE user_id = $1',
      [user],
    ),
    reviews: await count(
      'SELECT count(*) AS n FROM engagement.reviews WHERE requested_of_user_id = $1',
      [user],
    ),
  });

  /** One delivered notice, one projected preference, one suppression and one review request. */
  async function seedUser(user = newId()) {
    await ensureCatalogueTemplates(world().app, inTx);
    const created = await uow((tx) =>
      world().app.commands.createNotification(tx, {
        actor: actorOf('engagement.work-completed'),
        recipientUserId: user,
        notificationType: 'WORK_COMPLETED',
        channel: 'IN_APP',
        relatedRecordId: newId(),
        sourceEventId: newId(),
      }),
    );
    await uow((tx) =>
      world().app.commands.queueNotification(tx, {
        actor: actorOf('engagement.work-completed'),
        operationId: newId(),
        notificationId: created.aggregateId,
      }),
    );
    await runJob(world().worker.sendNotificationJob);
    await uow((tx) =>
      tx.query(
        `INSERT INTO engagement.preference_projections (user_id, channel, topic, enabled, source_occurred_at)
         VALUES ($1, 'IN_APP', 'service_updates', true, now())`,
        [user],
      ),
    );
    await uow((tx) =>
      world().app.commands.createSuppression(tx, {
        actor: STAFF,
        operationId: newId(),
        userId: user,
        channel: 'EMAIL',
        reasonCode: 'NEEDLE_REASON',
      }),
    );
    await uow((tx) =>
      world().app.commands.requestReview(tx, {
        actor: actorOf('engagement.work-completed'),
        workOrderId: newId(),
        requestedOfUserId: user,
      }),
    );
    return { user, notificationId: created.aggregateId };
  }

  const erasure = (name: keyof typeof ERASURE_CONSUMERS) =>
    consumerNamed(world().worker.erasureConsumers, ERASURE_CONSUMERS[name]);
  const due = (user: string) =>
    envelope(CONSUMED_EVENT_TYPES.USER_DELETION_DUE, {
      user_id: user,
      effective_at: '2026-11-25T12:00:00.000Z',
    });
  const requested = (user: string, intent: string, generation = 1) =>
    envelope(CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED, {
      intent_id: intent,
      generation,
      user_id: user,
      trigger: 'ACCOUNT_DELETION',
      requested_at: '2026-11-25T12:00:00.000Z',
    });
  const cleared = (intent: string, ends: Date, generation = 1, source = 'customer-identity') =>
    envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_CLEARED, {
      intent_id: intent,
      generation,
      source_domain: source,
      window_ends_at: ends.toISOString(),
      decided_at: '2026-11-25T12:00:00.000Z',
    });
  const vetoed = (intent: string, generation = 1) =>
    envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_VETOED, {
      intent_id: intent,
      generation,
      source_domain: 'customer-identity',
      decided_at: '2026-11-25T12:00:00.000Z',
    });
  const pass = () => inContext(() => world().worker.runErasureHardDeletePass({ batchSize: 50 }));
  const PAST = new Date(Date.now() - 60_000);

  test("D-11: the export section holds the requester's own records only, with no provider reference, wording or reason text", async () => {
    const mine = await seedUser();
    const other = await seedUser();
    // FIX-HO-014 P4-8: the requester's own answers are part of their export
    const [review] = (
      await uow((tx) =>
        tx.query<{ id: string; version: number }>(
          'SELECT id, version FROM engagement.reviews WHERE requested_of_user_id = $1',
          [mine.user],
        ),
      )
    ).rows;
    await uow((tx) =>
      world().app.commands.submitReview(tx, {
        actor: { type: 'user', userId: mine.user },
        operationId: newId(),
        reviewId: review?.id,
        expectedVersion: review?.version ?? 1,
        answers: { problem_fixed: 'TOO_EARLY_TO_TELL' },
      }),
    );
    const storage = createPrivacyExportStorage(createMemoryObjectBytesStore());
    const consumer = world().worker.privacyExportConsumer({
      storage,
      storageTimeoutMs: 5_000,
      exportState: () => Promise.resolve('open'),
    });
    const exportId = newId();
    const event = envelope(CONSUMED_EVENT_TYPES.PRIVACY_EXPORT_REQUESTED, {
      export_id: exportId,
      user_id: mine.user,
      requested_at: '2026-11-25T12:00:00.000Z',
    });
    expect((await deliver(db, consumer, event)).outcome).toBe('applied');
    expect((await deliver(db, consumer, event)).outcome).toBe('duplicate');
    const bytes = await storage.read(exportId, PRIVACY_EXPORT_SECTION_FILE, CONTEXT());
    const text = new TextDecoder().decode(bytes ?? new Uint8Array());
    const section = JSON.parse(text) as Record<string, unknown[]> & { section: string };
    expect(section.section).toBe('engagement');
    expect(section.notifications).toHaveLength(1);
    expect(section.delivery_attempts).toHaveLength(1);
    expect(section.communication_preferences).toHaveLength(1);
    expect(section.suppressions).toHaveLength(1);
    expect(section.review_requests).toHaveLength(1);
    expect(section.review_requests?.[0]).toMatchObject({
      state: 'SUBMITTED',
      answer_problem_fixed: 'TOO_EARLY_TO_TELL',
      answer_arrived_in_window: null,
      answer_work_explained: null,
      answer_area_left_clean: null,
      answer_would_book_again: null,
    });
    expect(text).toContain(mine.notificationId);
    expect(text).not.toContain(other.user);
    expect(text).not.toContain(other.notificationId);
    expect(text).not.toMatch(/NEEDLE|provider_reference|body|subject|reason_code/);
  });

  test('D-12: nothing is erased before Trust & Risk clears the account intent and its window has passed', async () => {
    const { user } = await seedUser();
    const before = await recordsOf(user);
    const intent = newId();
    expect(await deliver(db, erasure('deletionDue'), due(user))).toMatchObject({
      result: 'applied',
    });
    expect(await deliver(db, erasure('erasureRequested'), requested(user, intent))).toMatchObject({
      result: 'applied',
    });
    expect(await pass()).toMatchObject({ erased: 0, retained: 0 });
    expect(await recordsOf(user)).toEqual(before);
    // cleared, but the window has not ended
    const future = new Date(Date.now() + 3_600_000);
    expect(await deliver(db, erasure('cleared'), cleared(intent, future))).toMatchObject({
      result: 'applied',
    });
    expect(await pass()).toMatchObject({ erased: 0, retained: 0 });
    expect(await recordsOf(user)).toEqual(before);
    // the database refuses the delete as well, by its own guard
    const refused = await rejection(
      uow((tx) =>
        tx.query('DELETE FROM engagement.notifications WHERE recipient_user_id = $1', [user]),
      ),
    );
    expect(constraintOf(refused)).toBe('notifications_no_delete');
  });

  test("D-12: cleared and past its window: the user's records are erased, suppressions and audit rows kept, the tombstone DELETED", async () => {
    const { user, notificationId } = await seedUser();
    const intent = newId();
    // the account's request arrives before the deletion-due fact: the tombstone is created from it
    await deliver(db, erasure('erasureRequested'), requested(user, intent));
    expect(await deliver(db, erasure('deletionDue'), due(user))).toMatchObject({
      result: 'skipped',
    });
    await deliver(db, erasure('cleared'), cleared(intent, PAST));
    expect(await pass()).toMatchObject({ erased: 1, retained: 0 });
    expect(await recordsOf(user)).toEqual({
      notifications: 0,
      attempts: 0,
      preferences: 0,
      suppressions: 1,
      reviews: 0,
    });
    const audit = await readAuditEvents(db(), {
      actorId: actorOf('engagement.send-notification').id,
    });
    expect(audit.some((r) => r.resource_id === notificationId)).toBe(true);
    const phase = await uow((tx) =>
      tx.query<{ phase: string }>(
        'SELECT phase FROM engagement.erasure_intents WHERE user_id = $1',
        [user],
      ),
    );
    expect(phase.rows).toEqual([{ phase: 'DELETED' }]);
    expect(await pass()).toMatchObject({ erased: 0, retained: 0 });
  });

  test("D-12: a veto wins; a re-open on the next generation clears again; another domain's decision is skipped; a decision ahead of its request is retried", async () => {
    const { user } = await seedUser();
    const before = await recordsOf(user);
    const intent = newId();
    // a decision for an intent not yet linked: retried (nothing written)
    await expect(deliver(db, erasure('cleared'), cleared(intent, PAST))).rejects.toMatchObject({
      code: 'ENGAGEMENT_ERASURE_OUT_OF_ORDER',
    });
    await deliver(db, erasure('erasureRequested'), requested(user, intent));
    expect(
      await deliver(db, erasure('cleared'), cleared(intent, PAST, 1, 'diagnosis-ai')),
    ).toMatchObject({ result: 'skipped' });
    await deliver(db, erasure('vetoed'), vetoed(intent));
    // a clearance arriving after the veto does not undo it
    expect(await deliver(db, erasure('cleared'), cleared(intent, PAST))).toMatchObject({
      result: 'skipped',
    });
    expect(await pass()).toMatchObject({ erased: 0, retained: 0 });
    expect(await recordsOf(user)).toEqual(before);
    // the next generation's decision before its request: retried
    await expect(deliver(db, erasure('cleared'), cleared(intent, PAST, 2))).rejects.toMatchObject({
      code: 'ENGAGEMENT_ERASURE_OUT_OF_ORDER',
    });
    await deliver(db, erasure('erasureRequested'), requested(user, intent, 2));
    await deliver(db, erasure('cleared'), cleared(intent, PAST, 2));
    expect(await pass()).toMatchObject({ erased: 1, retained: 0 });
    expect((await recordsOf(user)).notifications).toBe(0);
  });

  test('review M-1, M-2: a tombstone cannot be inserted cleared or deleted, and a CLEARED window and decision are write-once', async () => {
    for (const [phase, extra] of [
      [
        'CLEARED',
        ", erasable_from, decided_at) VALUES ($1, $2, 'CLEARED', now(), now() - interval '1 day', now())",
      ],
      [
        'REQUESTED',
        ", erasable_from) VALUES ($1, $2, 'REQUESTED', now(), now() - interval '1 day')",
      ],
      ['DELETED', ", deleted_at) VALUES ($1, $2, 'DELETED', now(), now())"],
    ] as const) {
      const refused = await rejection(
        uow((tx) =>
          tx.query(
            `INSERT INTO engagement.erasure_intents (id, user_id, phase, requested_at${extra}`,
            [newId(), newId()],
          ),
        ),
      );
      expect(constraintOf(refused), phase).toBe('erasure_intents_insert_requested');
    }
    const { user } = await seedUser();
    const intent = newId();
    await deliver(db, erasure('erasureRequested'), requested(user, intent));
    await deliver(db, erasure('cleared'), cleared(intent, new Date(Date.now() + 3_600_000)));
    for (const column of ['erasable_from', 'decided_at']) {
      const moved = await rejection(
        uow((tx) =>
          tx.query(
            `UPDATE engagement.erasure_intents SET ${column} = now() - interval '2 days' WHERE user_id = $1`,
            [user],
          ),
        ),
      );
      expect(constraintOf(moved), column).toBe('erasure_intents_fields_fixed');
    }
    // the deletes stay refused: the window has not ended
    expect(
      constraintOf(
        await rejection(
          uow((tx) =>
            tx.query('DELETE FROM engagement.reviews WHERE requested_of_user_id = $1', [user]),
          ),
        ),
      ),
    ).toBe('reviews_no_delete');
  });

  test('review M-3: after the pass nothing personal comes back, and a row that slipped in is removed by the next pass', async () => {
    const { user } = await seedUser();
    const intent = newId();
    await deliver(db, erasure('erasureRequested'), requested(user, intent));
    await deliver(db, erasure('cleared'), cleared(intent, PAST));
    expect(await pass()).toMatchObject({ erased: 1 });
    // a late preference event and a late notice event write nothing
    const prefer = consumerNamed(world().worker.consumers, 'engagement.preference-changed');
    expect(
      await deliver(
        db,
        prefer,
        envelope(
          CONSUMED_EVENT_TYPES.COMMUNICATION_PREFERENCE_CHANGED,
          { user_id: user, channel: 'in_app', topic: 'service_updates', enabled: true },
          { occurred_at: new Date().toISOString() },
        ),
      ),
    ).toMatchObject({ result: 'skipped' });
    const notice = consumerNamed(world().worker.consumers, 'engagement.privacy-export-ready');
    expect(
      await deliver(
        db,
        notice,
        envelope(CONSUMED_EVENT_TYPES.PRIVACY_EXPORT_READY, {
          export_id: newId(),
          user_id: user,
          ready_at: '2026-11-25T12:00:00.000Z',
        }),
      ),
    ).toMatchObject({ result: 'skipped' });
    expect((await recordsOf(user)).preferences + (await recordsOf(user)).notifications).toBe(0);
    // a delivery that was already running commits after the pass: the next pass removes it
    await uow((tx) =>
      tx.query(
        `INSERT INTO engagement.preference_projections (user_id, channel, topic, enabled, source_occurred_at)
         VALUES ($1, 'IN_APP', 'service_updates', true, now())`,
        [user],
      ),
    );
    expect(await pass()).toMatchObject({ swept: 1 });
    expect((await recordsOf(user)).preferences).toBe(0);
    expect(resweepHorizonMs()).toBe(30 * 86_400_000);
  });

  test("review m-2: the pass leaves a bystander's rows intact, and a bystander's delete is refused while another user is erasable", async () => {
    const erased = await seedUser();
    const bystander = await seedUser();
    const before = await recordsOf(bystander.user);
    const intent = newId();
    await deliver(db, erasure('erasureRequested'), requested(erased.user, intent));
    await deliver(db, erasure('cleared'), cleared(intent, PAST));
    // while erased.user is erasable, the bystander's rows are still refused
    expect(
      constraintOf(
        await rejection(
          uow((tx) =>
            tx.query('DELETE FROM engagement.preference_projections WHERE user_id = $1', [
              bystander.user,
            ]),
          ),
        ),
      ),
    ).toBe('preference_projections_no_delete');
    expect(await pass()).toMatchObject({ erased: 1 });
    expect(await recordsOf(bystander.user)).toEqual(before);
    expect((await recordsOf(erased.user)).notifications).toBe(0);
  });

  test('D-13: the key class expires keys at or before its cutoff, under the retention actor only', async () => {
    const actor = {
      type: 'system' as const,
      id: systemActorId(RETENTION_EXPIRY_ACTOR_KEY, SYSTEM_ACTORS),
    };
    const old = newId();
    await uow((tx) =>
      tx.query(
        `INSERT INTO engagement.aggregate_operations (aggregate_type, aggregate_id, operation_id, command, recorded_at)
         VALUES ('Notification', $1, $2, 'QueueNotification', now() - interval '40 days')`,
        [old, newId()],
      ),
    );
    const cutoff = new Date(Date.now() - 30 * 86_400_000);
    await expect(
      uow((tx) =>
        ENGAGEMENT_AGGREGATE_OPERATION_RETENTION.expire(tx, {
          actor: actorOf('engagement.retry-delivery'),
          asOf: new Date(),
          cutoff,
          batchSize: 10,
        }),
      ),
    ).rejects.toThrow(TypeError);
    const overdue = await uow((tx) =>
      ENGAGEMENT_AGGREGATE_OPERATION_RETENTION.oldestOverdue(tx, { asOf: new Date(), cutoff }),
    );
    expect(overdue).not.toBeNull();
    const done = await uow((tx) =>
      ENGAGEMENT_AGGREGATE_OPERATION_RETENTION.expire(tx, {
        actor,
        asOf: new Date(),
        cutoff,
        batchSize: 500,
      }),
    );
    expect(done.deleted).toBeGreaterThanOrEqual(1);
    expect(
      await count(
        'SELECT count(*) AS n FROM engagement.aggregate_operations WHERE aggregate_id = $1',
        [old],
      ),
    ).toBe(0);
    // the newer keys stay
    expect(
      await count('SELECT count(*) AS n FROM engagement.aggregate_operations', []),
    ).toBeGreaterThan(0);
  });
});
