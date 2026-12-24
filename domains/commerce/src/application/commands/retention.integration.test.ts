import * as testing from '@fixora/platform-database/testing';
import { RETENTION_CLASSES, windowParams } from '@fixora/platform-retention';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { newId, useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import { commerceSystemActor } from './actors.js';
import {
  COMMERCE_AGGREGATE_OPERATION_CLASS_ID,
  COMMERCE_AGGREGATE_OPERATION_RETENTION,
  RETENTION_EXPIRY_ACTOR_ID,
} from './retention.js';

/**
 * FIX-COM-004 Part 4 on PostgreSQL: the expiry operation of `commerce-aggregate-operation` deletes the
 * idempotency keys of `commerce.aggregate_operations` recorded at or before the cutoff the job
 * derives from the registry's 30 days, keeps newer ones, deletes nothing the second time, and accepts
 * only the registered `retention-expiry` system actor.
 */
const retentionActor = { type: 'system' as const, id: RETENTION_EXPIRY_ACTOR_ID };
const asOf = new Date('2026-11-24T12:00:00.000Z');
const cutoff = new Date(asOf.getTime() - 30 * 86_400_000);

describe('FIX-COM-004: retention of commerce.aggregate_operations (FD-14 statement 8)', () => {
  const { db } = useTestDatabase(testing, { beforeAll, afterAll });

  async function operation(paymentId: string, recordedAt: Date): Promise<string> {
    const id = newId();
    await db().transaction((tx) =>
      tx.query(
        `INSERT INTO commerce.aggregate_operations (aggregate_type, aggregate_id, operation_id, command, recorded_at)
         VALUES ('Payment', $1, $2, 'CapturePayment', $3)`,
        [paymentId, id, recordedAt],
      ),
    );
    return id;
  }
  const remaining = async (paymentId: string): Promise<string[]> =>
    (
      await db().transaction((tx) =>
        tx.query<{ operation_id: string }>(
          'SELECT operation_id FROM commerce.aggregate_operations WHERE aggregate_id = $1',
          [paymentId],
        ),
      )
    ).rows.map((row) => row.operation_id);
  const expire = (
    batchSize: number,
    actor: { type: 'system' | 'user'; id: string } = retentionActor,
  ) =>
    db().transaction((tx) =>
      COMMERCE_AGGREGATE_OPERATION_RETENTION.expire(tx, { actor, asOf, cutoff, batchSize }),
    );

  test('the registry holds the class with the FD-14 window of 30 days, and this is its operation', () => {
    const entry = RETENTION_CLASSES.find(
      (candidate) => candidate.id === COMMERCE_AGGREGATE_OPERATION_CLASS_ID,
    );
    expect(entry).toMatchObject({
      status: 'active',
      table: 'commerce.aggregate_operations',
      window: { days: 30 },
      source: 'FD-14 statement 8',
      operation: 'COMMERCE_AGGREGATE_OPERATION_RETENTION',
    });
    expect(entry?.status === 'active' ? windowParams(entry.window) : null).toEqual({
      years: 0,
      days: 30,
    });
  });

  test('rows at or before the cutoff are deleted, newer rows kept, and a second call deletes nothing', async () => {
    const paymentId = newId();
    const old = await operation(paymentId, new Date(cutoff.getTime() - 1000));
    const boundary = await operation(paymentId, cutoff);
    const fresh = await operation(paymentId, new Date(cutoff.getTime() + 1000));
    const overdue = await db().transaction((tx) =>
      COMMERCE_AGGREGATE_OPERATION_RETENTION.oldestOverdue(tx, { asOf, cutoff }),
    );
    expect(overdue).not.toBeNull();
    expect((await expire(500)).deleted).toBeGreaterThanOrEqual(2);
    expect(await remaining(paymentId)).toEqual([fresh]);
    expect(old).not.toBe(boundary);
    expect((await expire(500)).deleted).toBe(0);
    expect(
      await db().transaction((tx) =>
        COMMERCE_AGGREGATE_OPERATION_RETENTION.oldestOverdue(tx, { asOf, cutoff }),
      ),
    ).toBeNull();
  });

  test('a batch deletes at most batchSize rows', async () => {
    const paymentId = newId();
    for (let i = 0; i < 3; i += 1)
      await operation(paymentId, new Date(cutoff.getTime() - 1000 * (i + 1)));
    expect((await expire(2)).deleted).toBe(2);
    expect(await remaining(paymentId)).toHaveLength(1);
  });

  test('only the registered retention-expiry actor may expire: a user, another system actor and a bad batch are refused before a statement', async () => {
    for (const actor of [
      { type: 'user' as const, id: newId() },
      { type: 'user' as const, id: RETENTION_EXPIRY_ACTOR_ID },
      { type: 'system' as const, id: commerceSystemActor('commerce.reconcile-payments').id },
      { type: 'system' as const, id: newId() },
    ]) {
      await expect(expire(10, actor)).rejects.toThrow(TypeError);
    }
    await expect(expire(0)).rejects.toThrow(TypeError);
    await expect(
      db().transaction((tx) =>
        COMMERCE_AGGREGATE_OPERATION_RETENTION.expire(tx, {
          actor: retentionActor,
          asOf,
          cutoff: new Date(asOf.getTime() + 1),
          batchSize: 10,
        }),
      ),
    ).rejects.toThrow(TypeError);
  });
});
