import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { RETENTION_CLASSES, windowParams } from '@fixora/platform-retention';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { contractorRepository } from '../../infrastructure/repositories/contractor-repository.js';
import {
  SUPPLY_AGGREGATE_OPERATION_CLASS_ID,
  SUPPLY_AGGREGATE_OPERATION_RETENTION,
} from './retention.js';

/**
 * FIX-SUP-004 D-12 on PostgreSQL: the expiry operation of `supply-aggregate-operation` deletes the
 * idempotency keys of `supply.aggregate_operations` recorded at or before the cutoff the job derives
 * from the registry's 30 days, keeps newer ones, deletes nothing the second time, and accepts only
 * the registered `retention-expiry` system actor.
 */

const retentionActor = { type: 'system' as const, id: systemActorId('retention-expiry') };
const asOf = new Date('2026-11-08T12:00:00.000Z');
const cutoff = new Date(asOf.getTime() - 30 * 86_400_000);

describe('FIX-SUP-004: retention of supply.aggregate_operations (FD-14 statement 8)', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  async function operation(contractorId: string, recordedAt: Date): Promise<string> {
    const id = newId();
    await db().transaction((tx) =>
      tx.query(
        `INSERT INTO supply.aggregate_operations (aggregate_type, aggregate_id, operation_id, command, recorded_at)
         VALUES ('Contractor', $1, $2, 'CreateContractor', $3)`,
        [contractorId, id, recordedAt],
      ),
    );
    return id;
  }
  const remaining = async (contractorId: string): Promise<string[]> =>
    (
      await db().transaction((tx) =>
        tx.query<{ operation_id: string }>(
          'SELECT operation_id FROM supply.aggregate_operations WHERE aggregate_id = $1',
          [contractorId],
        ),
      )
    ).rows.map((row) => row.operation_id);

  test('the registry holds the class with the FD-14 window of 30 days, and this is its operation', () => {
    const entry = RETENTION_CLASSES.find(
      (candidate) => candidate.id === SUPPLY_AGGREGATE_OPERATION_CLASS_ID,
    );
    expect(entry).toMatchObject({
      status: 'active',
      table: 'supply.aggregate_operations',
      window: { days: 30 },
      source: 'FD-14 statement 8',
      operation: 'SUPPLY_AGGREGATE_OPERATION_RETENTION',
    });
    expect(entry?.status === 'active' ? windowParams(entry.window) : null).toEqual({
      years: 0,
      days: 30,
    });
  });

  test('rows at or before the cutoff are deleted, newer rows kept, and a second call deletes nothing', async () => {
    const contractor = await db().transaction((tx) =>
      contractorRepository.createContractor(tx, { legalName: 'Fixture Retention LLC' }),
    );
    const old = await operation(contractor.id, new Date(cutoff.getTime() - 1000));
    const boundary = await operation(contractor.id, cutoff);
    const fresh = await operation(contractor.id, new Date(cutoff.getTime() + 1000));
    const overdue = await db().transaction((tx) =>
      SUPPLY_AGGREGATE_OPERATION_RETENTION.oldestOverdue(tx, { asOf, cutoff }),
    );
    expect(overdue?.getTime()).toBe(cutoff.getTime() - 1000);
    const first = await db().transaction((tx) =>
      SUPPLY_AGGREGATE_OPERATION_RETENTION.expire(tx, {
        actor: retentionActor,
        asOf,
        cutoff,
        batchSize: 500,
      }),
    );
    expect(first.deleted).toBeGreaterThanOrEqual(2);
    expect(await remaining(contractor.id)).toEqual([fresh]);
    expect(old).not.toBe(boundary);
    const second = await db().transaction((tx) =>
      SUPPLY_AGGREGATE_OPERATION_RETENTION.expire(tx, {
        actor: retentionActor,
        asOf,
        cutoff,
        batchSize: 500,
      }),
    );
    expect(second.deleted).toBe(0);
    expect(
      await db().transaction((tx) =>
        SUPPLY_AGGREGATE_OPERATION_RETENTION.oldestOverdue(tx, { asOf, cutoff }),
      ),
    ).toBeNull();
  });

  test('a batch deletes at most batchSize rows', async () => {
    const contractor = await db().transaction((tx) =>
      contractorRepository.createContractor(tx, { legalName: 'Fixture Batch LLC' }),
    );
    for (let i = 0; i < 3; i += 1)
      await operation(contractor.id, new Date(cutoff.getTime() - 1000 * (i + 1)));
    const result = await db().transaction((tx) =>
      SUPPLY_AGGREGATE_OPERATION_RETENTION.expire(tx, {
        actor: retentionActor,
        asOf,
        cutoff,
        batchSize: 2,
      }),
    );
    expect(result.deleted).toBe(2);
    expect(await remaining(contractor.id)).toHaveLength(1);
  });

  test('only the registered retention-expiry actor may expire: a user, another system actor and a bad batch are refused before a statement', async () => {
    const other = SYSTEM_ACTORS.entries.find(
      (entry) => entry.key === 'supply.credential-expiration-scan',
    );
    const attempts = [
      { type: 'user' as const, id: newId() },
      { type: 'system' as const, id: other?.actor_id ?? '' },
      { type: 'system' as const, id: newId() },
    ];
    for (const actor of attempts) {
      await expect(
        db().transaction((tx) =>
          SUPPLY_AGGREGATE_OPERATION_RETENTION.expire(tx, { actor, asOf, cutoff, batchSize: 10 }),
        ),
      ).rejects.toThrow(TypeError);
    }
    await expect(
      db().transaction((tx) =>
        SUPPLY_AGGREGATE_OPERATION_RETENTION.expire(tx, {
          actor: retentionActor,
          asOf,
          cutoff,
          batchSize: 0,
        }),
      ),
    ).rejects.toThrow(TypeError);
    await expect(
      db().transaction((tx) =>
        SUPPLY_AGGREGATE_OPERATION_RETENTION.expire(tx, {
          actor: retentionActor,
          asOf,
          cutoff: new Date(asOf.getTime() + 1),
          batchSize: 10,
        }),
      ),
    ).rejects.toThrow(TypeError);
  });
});
