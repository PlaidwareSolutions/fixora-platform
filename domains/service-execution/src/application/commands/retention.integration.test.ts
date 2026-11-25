import * as testing from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { RETENTION_CLASSES, windowParams } from '@fixora/platform-retention';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { newId, useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  SERVICE_AGGREGATE_OPERATION_CLASS_ID,
  SERVICE_AGGREGATE_OPERATION_RETENTION,
} from './retention.js';

/**
 * FIX-SVC-004 D-12 on PostgreSQL: the expiry operation of `service-aggregate-operation` deletes the
 * idempotency keys of `service.aggregate_operations` recorded at or before the cutoff the job
 * derives from the registry's 30 days, keeps newer ones, deletes nothing the second time, and accepts
 * only the registered `retention-expiry` system actor.
 */
const retentionActor = { type: 'system' as const, id: systemActorId('retention-expiry') };
const asOf = new Date('2026-11-24T12:00:00.000Z');
const cutoff = new Date(asOf.getTime() - 30 * 86_400_000);

describe('FIX-SVC-004: retention of service.aggregate_operations (FD-14 statement 8)', () => {
  const { db } = useTestDatabase(testing, { beforeAll, afterAll });

  async function operation(workOrderId: string, recordedAt: Date): Promise<string> {
    const id = newId();
    await db().transaction((tx) =>
      tx.query(
        `INSERT INTO service.aggregate_operations (aggregate_type, aggregate_id, operation_id, command, recorded_at)
         VALUES ('WorkOrder', $1, $2, 'StartWork', $3)`,
        [workOrderId, id, recordedAt],
      ),
    );
    return id;
  }
  const remaining = async (workOrderId: string): Promise<string[]> =>
    (
      await db().transaction((tx) =>
        tx.query<{ operation_id: string }>(
          'SELECT operation_id FROM service.aggregate_operations WHERE aggregate_id = $1',
          [workOrderId],
        ),
      )
    ).rows.map((row) => row.operation_id);
  const expire = (
    batchSize: number,
    actor: { type: 'system' | 'user'; id: string } = retentionActor,
  ) =>
    db().transaction((tx) =>
      SERVICE_AGGREGATE_OPERATION_RETENTION.expire(tx, { actor, asOf, cutoff, batchSize }),
    );

  test('the registry holds the class with the FD-14 window of 30 days, and this is its operation', () => {
    const entry = RETENTION_CLASSES.find(
      (candidate) => candidate.id === SERVICE_AGGREGATE_OPERATION_CLASS_ID,
    );
    expect(entry).toMatchObject({
      status: 'active',
      table: 'service.aggregate_operations',
      window: { days: 30 },
      source: 'FD-14 statement 8',
      operation: 'SERVICE_AGGREGATE_OPERATION_RETENTION',
    });
    expect(entry?.status === 'active' ? windowParams(entry.window) : null).toEqual({
      years: 0,
      days: 30,
    });
  });

  test('rows at or before the cutoff are deleted, newer rows kept, and a second call deletes nothing', async () => {
    const workOrderId = newId();
    const old = await operation(workOrderId, new Date(cutoff.getTime() - 1000));
    const boundary = await operation(workOrderId, cutoff);
    const fresh = await operation(workOrderId, new Date(cutoff.getTime() + 1000));
    const overdue = await db().transaction((tx) =>
      SERVICE_AGGREGATE_OPERATION_RETENTION.oldestOverdue(tx, { asOf, cutoff }),
    );
    expect(overdue).not.toBeNull();
    expect((await expire(500)).deleted).toBeGreaterThanOrEqual(2);
    expect(await remaining(workOrderId)).toEqual([fresh]);
    expect(old).not.toBe(boundary);
    expect((await expire(500)).deleted).toBe(0);
    expect(
      await db().transaction((tx) =>
        SERVICE_AGGREGATE_OPERATION_RETENTION.oldestOverdue(tx, { asOf, cutoff }),
      ),
    ).toBeNull();
  });

  test('a batch deletes at most batchSize rows', async () => {
    const workOrderId = newId();
    for (let i = 0; i < 3; i += 1)
      await operation(workOrderId, new Date(cutoff.getTime() - 1000 * (i + 1)));
    expect((await expire(2)).deleted).toBe(2);
    expect(await remaining(workOrderId)).toHaveLength(1);
  });

  test('only the registered retention-expiry actor may expire: a user, another system actor and a bad batch are refused before a statement', async () => {
    const other = SYSTEM_ACTORS.entries.find(
      (entry) => entry.key === 'service-execution.technician-assigned',
    );
    for (const actor of [
      { type: 'user' as const, id: newId() },
      { type: 'system' as const, id: other?.actor_id ?? '' },
      { type: 'system' as const, id: newId() },
    ]) {
      await expect(expire(10, actor)).rejects.toThrow(TypeError);
    }
    await expect(expire(0)).rejects.toThrow(TypeError);
    await expect(
      db().transaction((tx) =>
        SERVICE_AGGREGATE_OPERATION_RETENTION.expire(tx, {
          actor: retentionActor,
          asOf,
          cutoff: new Date(asOf.getTime() + 1),
          batchSize: 10,
        }),
      ),
    ).rejects.toThrow(TypeError);
  });
});
