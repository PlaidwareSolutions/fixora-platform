import { createMemorySink } from '@fixora/platform-observability';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { testChange } from '../../domain/state-machines/minted.test-support.js';
import {
  NEEDLE_PROVIDER,
  NEEDLE_TEXT,
  at,
  createNotification,
  createTemplateWithVersion,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './engagement.test-support.js';
import { notificationRepository as repo } from './notification-repository.js';
import { templateRepository } from './template-repository.js';

/**
 * AC-2 of FIX-ENG-001 against a real PostgreSQL: the Notification aggregate (decisions D-6, D-7,
 * D-16; invariants 4 and 5). A notification names a template version of its own channel; its
 * identity is fixed; it is saved by compare-and-set; one event yields one notice per recipient,
 * type and channel; every delivery-attempt write is taken under the notification's version; each
 * result column is written once; the provider reference is metadata; nothing is deleted; no log
 * line carries a provider reference or template wording.
 */
const sink = createMemorySink();

describe('FIX-ENG-001: the Notification aggregate', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll }, sink);
  const direct = (sql: string, params: readonly unknown[] = []) =>
    refusal(inTx((tx) => tx.query(sql, params as never[])));

  test('a notification is created CREATED at version 1 and loaded', async () => {
    const notification = await inTx((tx) => createNotification(tx));
    expect(notification).toMatchObject({
      state: 'CREATED',
      version: 1,
      channel: 'IN_APP',
      notificationType: 'DIAGNOSTIC_RESULT_READY',
      relatedRecordType: 'DIAGNOSTIC_CASE',
      sourceEventId: null,
    });
    expect(Object.isFrozen(notification)).toBe(true);
    expect(await inTx((tx) => repo.loadNotification(tx, notification.id))).toEqual(notification);
    expect(await inTx((tx) => repo.loadNotification(tx, newId()))).toBeUndefined();
  });

  test('a notification must name a template version of its own channel (invariant 4)', async () => {
    const { templateVersion } = await inTx((tx) => createTemplateWithVersion(tx, 'EMAIL'));
    const crossed = await refusal(
      inTx((tx) =>
        repo.createNotification(tx, {
          recipientUserId: newId(),
          notificationType: 'WORK_COMPLETED',
          channel: 'IN_APP',
          templateVersionId: templateVersion.id,
        }),
      ),
    );
    expect(crossed).toEqual({
      code: 'ENGAGEMENT_WRITE_REJECTED',
      constraint: 'notifications_template_version_fkey',
    });
    const missing = await refusal(
      inTx((tx) =>
        repo.createNotification(tx, {
          recipientUserId: newId(),
          notificationType: 'WORK_COMPLETED',
          channel: 'IN_APP',
          templateVersionId: newId(),
        }),
      ),
    );
    expect(missing.constraint).toBe('notifications_template_version_fkey');
    const email = await inTx((tx) =>
      repo.createNotification(tx, {
        recipientUserId: newId(),
        notificationType: 'WORK_COMPLETED',
        channel: 'EMAIL',
        templateVersionId: templateVersion.id,
      }),
    );
    expect(email.channel).toBe('EMAIL');
  });

  test('a related record is both a type and an id or neither', async () => {
    const { templateVersion } = await inTx((tx) => createTemplateWithVersion(tx));
    const half = await direct(
      `INSERT INTO engagement.notifications
         (recipient_user_id, notification_type, channel, template_version_id, related_record_type)
       VALUES (gen_random_uuid(), 'WORK_COMPLETED', 'IN_APP', $1, 'WORK_ORDER')`,
      [templateVersion.id],
    );
    expect(half.constraint).toBe('notifications_related_record_check');
    await expect(
      inTx((tx) =>
        repo.createNotification(tx, {
          recipientUserId: newId(),
          notificationType: 'WORK_COMPLETED',
          channel: 'IN_APP',
          templateVersionId: templateVersion.id,
          relatedRecordId: newId(),
        }),
      ),
    ).rejects.toThrow(/both given/);
    const none = await inTx((tx) =>
      repo.createNotification(tx, {
        recipientUserId: newId(),
        notificationType: 'PRIVACY_EXPORT_READY',
        channel: 'IN_APP',
        templateVersionId: templateVersion.id,
      }),
    );
    expect(none).toMatchObject({ relatedRecordType: null, relatedRecordId: null });
  });

  test('one event yields one notice per recipient, type and channel: a duplicate conflicts (D-6)', async () => {
    const event = newId();
    const recipient = newId();
    const first = await inTx((tx) =>
      createNotification(tx, 'IN_APP', { sourceEventId: event, recipientUserId: recipient }),
    );
    const duplicate = await refusal(
      inTx((tx) =>
        repo.createNotification(tx, {
          recipientUserId: recipient,
          notificationType: first.notificationType,
          channel: 'IN_APP',
          templateVersionId: first.templateVersionId,
          sourceEventId: event,
        }),
      ),
    );
    expect(duplicate).toEqual({
      code: 'ENGAGEMENT_WRITE_CONFLICT',
      constraint: 'notifications_source_event_key',
    });
    // another recipient of the same event is a different notice; no event means no key
    const other = await inTx((tx) =>
      createNotification(tx, 'IN_APP', { sourceEventId: event, recipientUserId: newId() }),
    );
    expect(other.sourceEventId).toBe(event);
    for (let i = 0; i < 2; i += 1) {
      await inTx((tx) =>
        repo.createNotification(tx, {
          recipientUserId: recipient,
          notificationType: first.notificationType,
          channel: 'IN_APP',
          templateVersionId: first.templateVersionId,
        }),
      );
    }
  });

  test('a save is a compare-and-set: the state moves once, a stale save is VERSION_CONFLICT and writes nothing', async () => {
    const notification = await inTx((tx) => createNotification(tx));
    const queued = await inTx((tx) =>
      repo.saveNotification(tx, testChange({ id: notification.id, state: 'QUEUED', version: 1 })),
    );
    expect(queued).toMatchObject({ state: 'QUEUED', version: 2 });
    expect(queued.stateChangedAt.getTime()).toBeGreaterThan(notification.stateChangedAt.getTime());
    const stale = await refusal(
      inTx((tx) =>
        repo.saveNotification(tx, testChange({ id: notification.id, state: 'SENT', version: 1 })),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => repo.loadNotification(tx, notification.id))).toEqual(queued);
    const unknown = await refusal(
      inTx((tx) =>
        repo.saveNotification(tx, testChange({ id: newId(), state: 'SENT', version: 1 })),
      ),
    );
    expect(unknown.code).toBe('ENGAGEMENT_NOTIFICATION_NOT_FOUND');
    const outside = await direct(
      `UPDATE engagement.notifications SET state = 'READ' WHERE id = $1`,
      [notification.id],
    );
    expect(outside.constraint).toBe('notifications_state_check');
  });

  test("a notification's identity is fixed: recipient, template, channel and source never move", async () => {
    const notification = await inTx((tx) => createNotification(tx));
    for (const [column, value] of [
      ['recipient_user_id', newId()],
      ['source_event_id', newId()],
      ['related_record_id', newId()],
      ['notification_type', 'OTHER_TYPE'],
    ] as const) {
      const moved = await direct(
        `UPDATE engagement.notifications SET ${column} = $2 WHERE id = $1`,
        [notification.id, value],
      );
      expect(moved.constraint, column).toBe('notifications_identity_fixed');
    }
    const deleted = await direct(`DELETE FROM engagement.notifications WHERE id = $1`, [
      notification.id,
    ]);
    expect(deleted.constraint).toBe('notifications_no_delete');
  });

  test('attempts are numbered 1, 2 under the notification version and each bumps it', async () => {
    const notification = await inTx((tx) => createNotification(tx));
    const first = await inTx((tx) =>
      repo.appendDeliveryAttempt(tx, notification.id, 1, { attemptedAt: later(1) }),
    );
    expect(first.notificationVersion).toBe(2);
    expect(first.deliveryAttempt).toMatchObject({
      notificationId: notification.id,
      attemptNumber: 1,
      providerReference: null,
      outcomeCode: null,
      outcomeRecordedAt: null,
    });
    const second = await inTx((tx) =>
      repo.appendDeliveryAttempt(tx, notification.id, 2, { attemptedAt: later(2) }),
    );
    expect(second).toMatchObject({ notificationVersion: 3, deliveryAttempt: { attemptNumber: 2 } });
    expect(
      (await inTx((tx) => repo.listDeliveryAttempts(tx, notification.id))).map(
        (a) => a.attemptNumber,
      ),
    ).toEqual([1, 2]);
  });

  test('an attempt at a stale notification version is VERSION_CONFLICT and writes nothing; an unknown notification is not found', async () => {
    const notification = await inTx((tx) => createNotification(tx));
    await inTx((tx) =>
      repo.saveNotification(tx, testChange({ id: notification.id, state: 'QUEUED', version: 1 })),
    );
    const stale = await refusal(
      inTx((tx) => repo.appendDeliveryAttempt(tx, notification.id, 1, { attemptedAt: at })),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => repo.listDeliveryAttempts(tx, notification.id))).toEqual([]);
    const unknown = await refusal(
      inTx((tx) => repo.appendDeliveryAttempt(tx, newId(), 1, { attemptedAt: at })),
    );
    expect(unknown.code).toBe('ENGAGEMENT_NOTIFICATION_NOT_FOUND');
  });

  test('an attempt racing a state save at the same version: exactly one wins', async () => {
    const notification = await inTx((tx) => createNotification(tx));
    const results = await Promise.allSettled([
      inTx((tx) => repo.appendDeliveryAttempt(tx, notification.id, 1, { attemptedAt: at })),
      inTx((tx) =>
        repo.saveNotification(
          tx,
          testChange({ id: notification.id, state: 'FAILED_FINAL', version: 1 }),
        ),
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await inTx((tx) => repo.loadNotification(tx, notification.id)))?.version).toBe(2);
  });

  test('a result is written once under the notification version; a stale result writes nothing (D-7)', async () => {
    const notification = await inTx((tx) => createNotification(tx, 'EMAIL'));
    const { deliveryAttempt } = await inTx((tx) =>
      repo.appendDeliveryAttempt(tx, notification.id, 1, { attemptedAt: later(1) }),
    );
    const stale = await refusal(
      inTx((tx) =>
        repo.recordDeliveryOutcome(tx, notification.id, 1, {
          deliveryAttemptId: deliveryAttempt.id,
          outcomeCode: 'ACCEPTED',
          outcomeRecordedAt: later(2),
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    const recorded = await inTx((tx) =>
      repo.recordDeliveryOutcome(tx, notification.id, 2, {
        deliveryAttemptId: deliveryAttempt.id,
        outcomeCode: 'ACCEPTED',
        outcomeRecordedAt: later(2),
        providerReference: NEEDLE_PROVIDER,
      }),
    );
    expect(recorded).toMatchObject({
      notificationVersion: 3,
      deliveryAttempt: {
        outcomeCode: 'ACCEPTED',
        outcomeRecordedAt: later(2),
        providerReference: NEEDLE_PROVIDER,
      },
    });
    const again = await refusal(
      inTx((tx) =>
        repo.recordDeliveryOutcome(tx, notification.id, 3, {
          deliveryAttemptId: deliveryAttempt.id,
          outcomeCode: 'BOUNCED',
          outcomeRecordedAt: later(3),
        }),
      ),
    );
    expect(again).toEqual({
      code: 'ENGAGEMENT_WRITE_CONFLICT',
      constraint: 'delivery_attempts_result_fixed',
    });
    // the refused write rolled the version bump back
    expect((await inTx((tx) => repo.loadNotification(tx, notification.id)))?.version).toBe(3);
    const rewrite = await direct(
      `UPDATE engagement.delivery_attempts SET provider_reference = 'other' WHERE id = $1`,
      [deliveryAttempt.id],
    );
    expect(rewrite.constraint).toBe('delivery_attempts_result_fixed');
    // each result column is guarded on its own: the code alone, then the instant alone
    const recoded = await direct(
      `UPDATE engagement.delivery_attempts SET outcome_code = 'BOUNCED' WHERE id = $1`,
      [deliveryAttempt.id],
    );
    expect(recoded.constraint).toBe('delivery_attempts_result_fixed');
    const retimed = await direct(
      `UPDATE engagement.delivery_attempts SET outcome_recorded_at = $2 WHERE id = $1`,
      [deliveryAttempt.id, later(4)],
    );
    expect(retimed.constraint).toBe('delivery_attempts_result_fixed');
  });

  test("a result for another notification's attempt is not found and writes nothing", async () => {
    const one = await inTx((tx) => createNotification(tx));
    const other = await inTx((tx) => createNotification(tx));
    const { deliveryAttempt } = await inTx((tx) =>
      repo.appendDeliveryAttempt(tx, other.id, 1, { attemptedAt: at }),
    );
    const crossed = await refusal(
      inTx((tx) =>
        repo.recordDeliveryOutcome(tx, one.id, 1, {
          deliveryAttemptId: deliveryAttempt.id,
          outcomeCode: 'DELIVERED',
          outcomeRecordedAt: later(1),
        }),
      ),
    );
    expect(crossed.code).toBe('ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND');
    expect((await inTx((tx) => repo.loadNotification(tx, one.id)))?.version).toBe(1);
  });

  test('an attempt keeps its identity, its number once, an outcome with its instant not before the attempt, and is never deleted', async () => {
    const notification = await inTx((tx) => createNotification(tx));
    const { deliveryAttempt } = await inTx((tx) =>
      repo.appendDeliveryAttempt(tx, notification.id, 1, { attemptedAt: later(10) }),
    );
    const renumbered = await direct(
      `UPDATE engagement.delivery_attempts SET attempt_number = 7 WHERE id = $1`,
      [deliveryAttempt.id],
    );
    expect(renumbered.constraint).toBe('delivery_attempts_identity_fixed');
    const twice = await direct(
      `INSERT INTO engagement.delivery_attempts (notification_id, attempt_number, attempted_at)
       VALUES ($1, 1, now())`,
      [notification.id],
    );
    expect(twice.constraint).toBe('delivery_attempts_number_key');
    const lonely = await direct(
      `UPDATE engagement.delivery_attempts SET outcome_code = 'DELIVERED' WHERE id = $1`,
      [deliveryAttempt.id],
    );
    expect(lonely.constraint).toBe('delivery_attempts_outcome_check');
    const early = await direct(
      `UPDATE engagement.delivery_attempts SET outcome_code = 'DELIVERED', outcome_recorded_at = $2
       WHERE id = $1`,
      [deliveryAttempt.id, later(5)],
    );
    expect(early.constraint).toBe('delivery_attempts_outcome_check');
    const blank = await direct(
      `UPDATE engagement.delivery_attempts SET provider_reference = '  ' WHERE id = $1`,
      [deliveryAttempt.id],
    );
    expect(blank.constraint).toBe('delivery_attempts_provider_reference_check');
    const long = await direct(
      `UPDATE engagement.delivery_attempts SET provider_reference = $2 WHERE id = $1`,
      [deliveryAttempt.id, 'a'.repeat(257)],
    );
    expect(long.constraint).toBe('delivery_attempts_provider_reference_check');
    const deleted = await direct(`DELETE FROM engagement.delivery_attempts WHERE id = $1`, [
      deliveryAttempt.id,
    ]);
    expect(deleted.constraint).toBe('delivery_attempts_no_delete');
  });

  test('two notifications may carry the same provider reference: it is metadata, never a key (invariant 5)', async () => {
    const reference = `ref-${newId()}`;
    for (let i = 0; i < 2; i += 1) {
      const notification = await inTx((tx) => createNotification(tx, 'EMAIL'));
      const { deliveryAttempt } = await inTx((tx) =>
        repo.appendDeliveryAttempt(tx, notification.id, 1, { attemptedAt: at }),
      );
      await inTx((tx) =>
        repo.recordDeliveryOutcome(tx, notification.id, 2, {
          deliveryAttemptId: deliveryAttempt.id,
          outcomeCode: 'ACCEPTED',
          outcomeRecordedAt: later(1),
          providerReference: reference,
        }),
      );
    }
  });

  test('no log line carries a provider reference or template wording, on success or refusal (D-19)', async () => {
    const { template } = await inTx((tx) => createTemplateWithVersion(tx, 'EMAIL'));
    const { templateVersion } = await inTx((tx) =>
      templateRepository.appendTemplateVersion(tx, template.id, template.version, {
        bodyText: NEEDLE_TEXT,
      }),
    );
    // refused: the database quotes the failing row in its detail
    await refusal(
      inTx((tx) =>
        tx.query(`UPDATE engagement.template_versions SET body_text = $2 WHERE id = $1`, [
          templateVersion.id,
          NEEDLE_TEXT,
        ]),
      ),
    );
    const notification = await inTx((tx) => createNotification(tx, 'EMAIL'));
    const { deliveryAttempt } = await inTx((tx) =>
      repo.appendDeliveryAttempt(tx, notification.id, 1, { attemptedAt: at }),
    );
    await inTx((tx) =>
      repo.recordDeliveryOutcome(tx, notification.id, 2, {
        deliveryAttemptId: deliveryAttempt.id,
        outcomeCode: 'ACCEPTED',
        outcomeRecordedAt: later(1),
        providerReference: NEEDLE_PROVIDER,
      }),
    );
    await refusal(
      inTx((tx) =>
        repo.recordDeliveryOutcome(tx, notification.id, 3, {
          deliveryAttemptId: deliveryAttempt.id,
          outcomeCode: 'BOUNCED',
          outcomeRecordedAt: later(2),
          providerReference: NEEDLE_PROVIDER,
        }),
      ),
    );
    const logged = JSON.stringify(sink.records);
    expect(sink.records.length).toBeGreaterThan(0);
    expect(logged).not.toContain(NEEDLE_TEXT);
    expect(logged).not.toContain(NEEDLE_PROVIDER);
  });

  test('the idempotent create for an event inserts once and returns the same notice on a replay, without aborting the transaction (review m2)', async () => {
    const { templateVersion } = await inTx((tx) => createTemplateWithVersion(tx));
    const input = {
      recipientUserId: newId(),
      notificationType: 'TECHNICIAN_ASSIGNED',
      channel: 'IN_APP' as const,
      templateVersionId: templateVersion.id,
      sourceEventId: newId(),
    };
    const first = await inTx((tx) => repo.createNotificationForEvent(tx, input));
    expect(first.created).toBe(true);
    const replay = await inTx(async (tx) => {
      const again = await repo.createNotificationForEvent(tx, { ...input, id: newId() });
      // the transaction is still usable after the replay met the key
      const after = await repo.loadNotification(tx, again.notification.id);
      return { again, after };
    });
    expect(replay.again).toEqual({ created: false, notification: first.notification });
    expect(replay.after).toEqual(first.notification);
    await expect(
      inTx((tx) =>
        repo.createNotificationForEvent(tx, { ...input, sourceEventId: undefined as never }),
      ),
    ).rejects.toThrow(/sourceEventId must be a lowercase uuid/);
  });

  test("a result for another notification's attempt is refused before the version is checked (review m7)", async () => {
    const one = await inTx((tx) => createNotification(tx));
    const other = await inTx((tx) => createNotification(tx));
    const { deliveryAttempt } = await inTx((tx) =>
      repo.appendDeliveryAttempt(tx, other.id, 1, { attemptedAt: at }),
    );
    // a stale version too: the attempt check comes first, so the answer is not VERSION_CONFLICT
    const crossed = await refusal(
      inTx((tx) =>
        repo.recordDeliveryOutcome(tx, one.id, 7, {
          deliveryAttemptId: deliveryAttempt.id,
          outcomeCode: 'DELIVERED',
          outcomeRecordedAt: later(1),
        }),
      ),
    );
    expect(crossed.code).toBe('ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND');
    expect((await inTx((tx) => repo.loadNotification(tx, one.id)))?.version).toBe(1);
  });

  test('every remaining identity column of a notification and an attempt is fixed (review m4)', async () => {
    const notification = await inTx((tx) => createNotification(tx));
    const { templateVersion } = await inTx((tx) => createTemplateWithVersion(tx));
    for (const [column, value] of [
      ['channel', 'EMAIL'],
      ['template_version_id', templateVersion.id],
      ['related_record_type', 'WORK_ORDER'],
      ['created_at', later(60)],
    ] as const) {
      const moved = await direct(
        `UPDATE engagement.notifications SET ${column} = $2 WHERE id = $1`,
        [notification.id, value],
      );
      expect(moved.constraint, column).toBe('notifications_identity_fixed');
    }
    const other = await inTx((tx) => createNotification(tx));
    const { deliveryAttempt } = await inTx((tx) =>
      repo.appendDeliveryAttempt(tx, notification.id, 1, { attemptedAt: at }),
    );
    for (const [column, value] of [
      ['notification_id', other.id],
      ['attempted_at', later(60)],
      ['created_at', later(60)],
    ] as const) {
      const moved = await direct(
        `UPDATE engagement.delivery_attempts SET ${column} = $2 WHERE id = $1`,
        [deliveryAttempt.id, value],
      );
      expect(moved.constraint, column).toBe('delivery_attempts_identity_fixed');
    }
  });

  test('each code, number, instant and version CHECK of the aggregate fires by name (review m4)', async () => {
    const { templateVersion } = await inTx((tx) => createTemplateWithVersion(tx));
    const insertNotice = (type: string, relatedType: string | null) =>
      direct(
        `INSERT INTO engagement.notifications
           (recipient_user_id, notification_type, channel, template_version_id,
            related_record_type, related_record_id)
         VALUES (gen_random_uuid(), $1, 'IN_APP', $2, $3,
           CASE WHEN $3::text IS NULL THEN NULL ELSE gen_random_uuid() END)`,
        [type, templateVersion.id, relatedType],
      );
    expect((await insertNotice('lower_case', null)).constraint).toBe(
      'notifications_notification_type_check',
    );
    expect((await insertNotice('WORK_COMPLETED', 'work order')).constraint).toBe(
      'notifications_related_record_type_check',
    );
    const notification = await inTx((tx) => createNotification(tx));
    expect(
      (
        await direct(`UPDATE engagement.notifications SET version = 0 WHERE id = $1`, [
          notification.id,
        ])
      ).constraint,
    ).toBe('notifications_version_check');
    const insertAttempt = (attemptNumber: number, attemptedAt: string) =>
      direct(
        `INSERT INTO engagement.delivery_attempts (notification_id, attempt_number, attempted_at)
         VALUES ($1, $2, $3::timestamptz)`,
        [notification.id, attemptNumber, attemptedAt],
      );
    expect((await insertAttempt(0, at.toISOString())).constraint).toBe(
      'delivery_attempts_attempt_number_check',
    );
    expect((await insertAttempt(5, 'infinity')).constraint).toBe(
      'delivery_attempts_attempted_at_check',
    );
    const { deliveryAttempt } = await inTx((tx) =>
      repo.appendDeliveryAttempt(tx, notification.id, 1, { attemptedAt: at }),
    );
    const badCode = await direct(
      `UPDATE engagement.delivery_attempts SET outcome_code = 'delivered', outcome_recorded_at = $2
       WHERE id = $1`,
      [deliveryAttempt.id, later(1)],
    );
    expect(badCode.constraint).toBe('delivery_attempts_outcome_code_check');
  });
});
