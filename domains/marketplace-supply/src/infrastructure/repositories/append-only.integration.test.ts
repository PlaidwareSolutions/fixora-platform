import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type TestHandle,
  closeTestDatabase,
  constraintOf,
  createTechnician,
  newId,
  openTestDatabase,
  rejection,
} from './supply.test-support.js';
import { technicianRepository as repository } from './technician-repository.js';

/** AC-5 of FIX-SUP-001 (decision D-8): a recorded result is never changed; it stays deletable. */
describe('FIX-SUP-001 AC-5: background and training records have no update path', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);
  const occurredAt = new Date('2026-11-02T12:00:00.000Z');

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('an UPDATE of a background check is refused by name; the row stays deletable', async () => {
    const { technician } = await inTx((tx) => createTechnician(tx));
    const check = await inTx((tx) =>
      repository.recordBackgroundCheck(tx, {
        technicianId: technician.id,
        providerKey: 'fixture-provider',
        outcomeCode: 'FIXTURE_OUTCOME',
        occurredAt,
      }),
    );
    const error = await rejection(
      inTx((tx) =>
        tx.query(`UPDATE supply.background_checks SET outcome_code = 'OTHER' WHERE id = $1`, [
          check.id,
        ]),
      ),
    );
    expect(constraintOf(error)).toBe('background_checks_no_update');
    const loaded = await inTx((tx) => repository.loadTechnician(tx, technician.id));
    expect(loaded?.backgroundChecks.map((c) => c.outcomeCode)).toEqual(['FIXTURE_OUTCOME']);
    const deleted = await inTx((tx) =>
      tx.query('DELETE FROM supply.background_checks WHERE id = $1', [check.id]),
    );
    expect(deleted.rowCount).toBe(1);
  });

  test('an UPDATE of a training record is refused by name', async () => {
    const { technician } = await inTx((tx) => createTechnician(tx));
    const record = await inTx((tx) =>
      repository.recordTraining(tx, {
        technicianId: technician.id,
        trainingCode: 'FIXTURE_TRAINING',
        completedAt: occurredAt,
        recordedByUserId: newId(),
      }),
    );
    const error = await rejection(
      inTx((tx) =>
        tx.query('UPDATE supply.training_records SET completed_at = now() WHERE id = $1', [
          record.id,
        ]),
      ),
    );
    expect(constraintOf(error)).toBe('training_records_no_update');
  });

  test('the repository surface has no update method for them', () => {
    const methods = Object.keys(repository);
    expect(methods.filter((m) => /(update|save|edit).*(training|background)/i.test(m))).toEqual([]);
  });
});
