import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { later, newId, refusal, useTestDatabase } from './engagement.test-support.js';
import { operationRepository } from './operation-repository.js';
import { preferenceProjectionRepository as preferences } from './preference-projection-repository.js';
import { suppressionRepository as suppressions } from './suppression-repository.js';

/**
 * AC-2 of FIX-ENG-001 against a real PostgreSQL: the Suppression record (decision D-10), the
 * PreferenceProjection (decision D-8; invariant 1) and the idempotency key (decision D-15). A
 * suppression is append only, by user reference and channel; no lift operation exists yet (interim,
 * fail-closed, OD-ENG-001-03). A projected preference
 * changes only for a strictly later Customer & Identity change, so a late or replayed event never
 * overwrites a newer one. An operation id is recorded once per aggregate.
 */
describe('FIX-ENG-001: suppressions, the preference projection and operation keys', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const direct = (sql: string, params: readonly unknown[] = []) =>
    refusal(inTx((tx) => tx.query(sql, params as never[])));

  test('a suppression is recorded by user and channel and listed in effective order', async () => {
    const userId = newId();
    const second = await inTx((tx) =>
      suppressions.createSuppression(tx, {
        userId,
        channel: 'EMAIL',
        reasonCode: 'HARD_BOUNCE',
        effectiveAt: later(10),
      }),
    );
    const first = await inTx((tx) =>
      suppressions.createSuppression(tx, {
        userId,
        channel: 'IN_APP',
        reasonCode: 'STAFF_REQUEST',
        effectiveAt: later(1),
      }),
    );
    expect(second).toMatchObject({ userId, channel: 'EMAIL', reasonCode: 'HARD_BOUNCE' });
    expect(Object.isFrozen(second)).toBe(true);
    expect(await inTx((tx) => suppressions.listSuppressions(tx, userId))).toEqual([first, second]);
    expect(await inTx((tx) => suppressions.listSuppressions(tx, newId()))).toEqual([]);
  });

  test('a suppression is append only (no lift operation yet, OD-ENG-001-03), refuses another channel and an uncoded reason', async () => {
    const suppression = await inTx((tx) =>
      suppressions.createSuppression(tx, {
        userId: newId(),
        channel: 'EMAIL',
        reasonCode: 'COMPLAINT',
        effectiveAt: later(0),
      }),
    );
    const lifted = await direct(
      `UPDATE engagement.suppressions SET effective_at = 'infinity' WHERE id = $1`,
      [suppression.id],
    );
    expect(lifted.constraint).toBe('suppressions_append_only');
    const deleted = await direct(`DELETE FROM engagement.suppressions WHERE id = $1`, [
      suppression.id,
    ]);
    expect(deleted.constraint).toBe('suppressions_append_only');
    const sms = await direct(
      `INSERT INTO engagement.suppressions (user_id, channel, reason_code, effective_at)
       VALUES (gen_random_uuid(), 'SMS', 'STOP', now())`,
    );
    expect(sms.constraint).toBe('suppressions_channel_check');
    const reason = await direct(
      `INSERT INTO engagement.suppressions (user_id, channel, reason_code, effective_at)
       VALUES (gen_random_uuid(), 'EMAIL', 'free text reason', now())`,
    );
    expect(reason.constraint).toBe('suppressions_reason_code_check');
    const never = await direct(
      `INSERT INTO engagement.suppressions (user_id, channel, reason_code, effective_at)
       VALUES (gen_random_uuid(), 'EMAIL', 'STOP', 'infinity')`,
    );
    expect(never.constraint).toBe('suppressions_effective_at_check');
  });

  test('a preference is projected, a later change applies, an older or equal one does not (invariant 1)', async () => {
    const userId = newId();
    const base = { userId, channel: 'EMAIL' as const, topic: 'service_updates' };
    const first = await inTx((tx) =>
      preferences.projectPreference(tx, { ...base, enabled: true, sourceOccurredAt: later(5) }),
    );
    expect(first).toMatchObject({
      applied: true,
      preference: { ...base, enabled: true, sourceOccurredAt: later(5) },
    });
    const older = await inTx((tx) =>
      preferences.projectPreference(tx, { ...base, enabled: false, sourceOccurredAt: later(1) }),
    );
    expect(older).toEqual({ applied: false, preference: first.preference });
    const replay = await inTx((tx) =>
      preferences.projectPreference(tx, { ...base, enabled: false, sourceOccurredAt: later(5) }),
    );
    expect(replay.applied).toBe(false);
    expect(replay.preference.enabled).toBe(true);
    const newer = await inTx((tx) =>
      preferences.projectPreference(tx, { ...base, enabled: false, sourceOccurredAt: later(9) }),
    );
    expect(newer).toMatchObject({ applied: true, preference: { enabled: false } });
    await inTx((tx) =>
      preferences.projectPreference(tx, {
        ...base,
        channel: 'IN_APP',
        enabled: true,
        sourceOccurredAt: later(2),
      }),
    );
    expect(
      (await inTx((tx) => preferences.listPreferences(tx, userId))).map((p) => [
        p.channel,
        p.topic,
        p.enabled,
      ]),
    ).toEqual([
      ['EMAIL', 'service_updates', false],
      ['IN_APP', 'service_updates', true],
    ]);
  });

  test('the database refuses an update that does not move the source time forward, a key change and a delete', async () => {
    const userId = newId();
    await inTx((tx) =>
      preferences.projectPreference(tx, {
        userId,
        channel: 'EMAIL',
        topic: 'account_notices',
        enabled: true,
        sourceOccurredAt: later(5),
      }),
    );
    const backwards = await direct(
      `UPDATE engagement.preference_projections SET enabled = false, source_occurred_at = $2
       WHERE user_id = $1`,
      [userId, later(4)],
    );
    expect(backwards).toEqual({
      code: 'DATABASE_CONSTRAINT_VIOLATION',
      constraint: 'preference_projections_source_order',
    });
    const same = await direct(
      `UPDATE engagement.preference_projections SET enabled = false WHERE user_id = $1`,
      [userId],
    );
    expect(same.constraint).toBe('preference_projections_source_order');
    const rekeyed = await direct(
      `UPDATE engagement.preference_projections SET topic = 'marketing', source_occurred_at = $2
       WHERE user_id = $1`,
      [userId, later(10)],
    );
    expect(rekeyed.constraint).toBe('preference_projections_identity_fixed');
    const deleted = await direct(
      `DELETE FROM engagement.preference_projections WHERE user_id = $1`,
      [userId],
    );
    expect(deleted.constraint).toBe('preference_projections_no_delete');
  });

  test("a topic follows Customer & Identity's key format; a channel is IN_APP or EMAIL", async () => {
    const insert = (channel: string, topic: string) =>
      direct(
        `INSERT INTO engagement.preference_projections
           (user_id, channel, topic, enabled, source_occurred_at)
         VALUES (gen_random_uuid(), $1, $2, true, now())`,
        [channel, topic],
      );
    expect((await insert('EMAIL', 'Service Updates')).constraint).toBe(
      'preference_projections_topic_check',
    );
    expect((await insert('EMAIL', 'a'.repeat(65))).constraint).toBe(
      'preference_projections_topic_check',
    );
    expect((await insert('PUSH', 'service_updates')).constraint).toBe(
      'preference_projections_channel_check',
    );
    await expect(
      inTx((tx) =>
        preferences.projectPreference(tx, {
          userId: newId(),
          channel: 'EMAIL',
          topic: 'Bad Topic',
          enabled: true,
          sourceOccurredAt: later(0),
        }),
      ),
    ).rejects.toThrow(/topic must be a snake_case key/);
  });

  test('an operation id is recorded once per aggregate and its command read back (D-15)', async () => {
    const aggregate = { type: 'Notification' as const, id: newId() };
    const operationId = newId();
    expect(
      await inTx((tx) =>
        operationRepository.recordOperation(tx, aggregate, operationId, 'QueueNotification'),
      ),
    ).toEqual({ recorded: true });
    expect(
      await inTx((tx) =>
        operationRepository.recordOperation(tx, aggregate, operationId, 'QueueNotification'),
      ),
    ).toEqual({ recorded: false });
    expect(await inTx((tx) => operationRepository.commandOf(tx, aggregate, operationId))).toBe(
      'QueueNotification',
    );
    expect(
      await inTx((tx) =>
        operationRepository.commandOf(tx, { type: 'Review', id: aggregate.id }, operationId),
      ),
    ).toBeUndefined();
    const conversation = await direct(
      `INSERT INTO engagement.aggregate_operations (aggregate_type, aggregate_id, operation_id, command)
       VALUES ('Conversation', gen_random_uuid(), gen_random_uuid(), 'CreateConversation')`,
    );
    expect(conversation.constraint).toBe('aggregate_operations_aggregate_type_check');
    // the one deletable table: FIX-ENG-004's expiry removes keys 30 days old (FD-14 statement 8)
    await inTx((tx) =>
      tx.query(`DELETE FROM engagement.aggregate_operations WHERE aggregate_id = $1`, [
        aggregate.id,
      ]),
    );
    expect(await inTx((tx) => operationRepository.commandOf(tx, aggregate, operationId))).toBe(
      undefined,
    );
  });

  test('two projections of the same key racing: both settle, the later source time is stored (review m5)', async () => {
    const userId = newId();
    const base = { userId, channel: 'EMAIL' as const, topic: 'service_updates' };
    const results = await Promise.allSettled(
      [
        { enabled: true, sourceOccurredAt: later(1) },
        { enabled: false, sourceOccurredAt: later(2) },
      ].map((change) => inTx((tx) => preferences.projectPreference(tx, { ...base, ...change }))),
    );
    // an insert race on the key may refuse one writer; the consumer's redelivery applies it again
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    for (const result of results) {
      if (result.status === 'rejected') {
        expect((result.reason as { code?: string }).code).toMatch(
          /ENGAGEMENT_WRITE_CONFLICT|DATABASE_SERIALIZATION_FAILURE/,
        );
      }
    }
    await inTx((tx) =>
      preferences.projectPreference(tx, { ...base, enabled: false, sourceOccurredAt: later(2) }),
    );
    const [stored] = await inTx((tx) => preferences.listPreferences(tx, userId));
    expect(stored).toMatchObject({ enabled: false, sourceOccurredAt: later(2) });
  });

  test('a source time must be finite and an operation command well formed (review m4)', async () => {
    const never = await direct(
      `INSERT INTO engagement.preference_projections
         (user_id, channel, topic, enabled, source_occurred_at)
       VALUES (gen_random_uuid(), 'EMAIL', 'service_updates', true, 'infinity')`,
    );
    expect(never.constraint).toBe('preference_projections_source_occurred_at_check');
    const command = await direct(
      `INSERT INTO engagement.aggregate_operations (aggregate_type, aggregate_id, operation_id, command)
       VALUES ('Review', gen_random_uuid(), gen_random_uuid(), 'not a command')`,
    );
    expect(command.constraint).toBe('aggregate_operations_command_check');
  });
});
