import { randomUUID } from 'node:crypto';

import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { deletionDecisionRepository as decisions } from './deletion-decision-repository.js';
import { createDraft, registerPolicy } from './policy-fixtures.test-support.js';
import { connectTestDatabase, constraintOf, newId, rejection } from './risk.test-support.js';

/**
 * Migration `0045` (FIX-DIAG-008, ADR-0017) against a real PostgreSQL: one decision per intent and
 * generation, one-way decision moves, fixed identity, no row ever deleted, and the sweep's locking
 * reads.
 */
describe('FIX-DIAG-008 the deletion decision table and repository', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  let versionId = '';

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    versionId = (await createDraft(db(), (await registerPolicy(db())).id)).id;
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const input = (overrides: Partial<Parameters<typeof decisions.record>[1]> = {}) => ({
    intentId: randomUUID(),
    generation: 1,
    sourceDomain: 'diagnosis-ai',
    subjectUserId: newId(),
    requestedAt: new Date('2027-01-01T00:00:00Z'),
    windowEndsAt: new Date('2027-01-02T00:00:00Z'),
    policyVersionId: versionId,
    decision: 'PENDING' as const,
    decidedAt: null,
    ...overrides,
  });
  const record = (value = input()) => db().transaction((tx) => decisions.record(tx, value));
  const sql = (text: string, params: readonly (string | number)[] = []) =>
    db().transaction((tx) => tx.query(text, params));

  test('one decision per (intent, generation): a replay returns nothing and a new generation is a new row', async () => {
    const first = input();
    expect(await record(first)).toMatchObject({ decision: 'PENDING', generation: 1 });
    expect(await record(first)).toBeUndefined();
    expect(await record({ ...first, generation: 2 })).toMatchObject({ generation: 2 });
  });

  test('a decision is PENDING exactly while it has no decided instant', async () => {
    expect(
      constraintOf(await rejection(record(input({ decision: 'VETOED', decidedAt: null })))),
    ).toBe('deletion_decisions_settled_check');
    expect(await record(input({ decision: 'VETOED', decidedAt: new Date() }))).toMatchObject({
      decision: 'VETOED',
    });
  });

  test('moves are one-way and identity is fixed; no row is ever deleted', async () => {
    const created = await record();
    const id = created?.id ?? '';
    const settle = (
      from: Parameters<typeof decisions.settle>[1]['from'],
      to: Parameters<typeof decisions.settle>[1]['to'],
    ) => db().transaction((tx) => decisions.settle(tx, { id, from, to, decidedAt: new Date() }));
    expect(await settle(['VETOED'], 'REOPENED')).toBeUndefined(); // the guard condition did not match
    expect((await settle(['PENDING'], 'CLEARED'))?.decision).toBe('CLEARED');
    expect(await settle(['PENDING'], 'VETOED')).toBeUndefined(); // already settled
    expect(
      constraintOf(
        await rejection(
          sql(
            "UPDATE risk.deletion_decisions SET decision = 'PENDING', decided_at = NULL WHERE id = $1",
            [id],
          ),
        ),
      ),
    ).toBe('deletion_decisions_decision_move');
    expect(
      constraintOf(
        await rejection(
          sql('UPDATE risk.deletion_decisions SET window_ends_at = now() WHERE id = $1', [id]),
        ),
      ),
    ).toBe('deletion_decisions_identity_fixed');
    expect(
      constraintOf(await rejection(sql('DELETE FROM risk.deletion_decisions WHERE id = $1', [id]))),
    ).toBe('deletion_decisions_no_delete');
  });

  test('truncating the table is refused', async () => {
    expect(constraintOf(await rejection(sql('TRUNCATE risk.deletion_decisions')))).toBe(
      'deletion_decisions_no_delete',
    );
  });

  test('the sweep reads: pending decisions whose window ended, and vetoes, each locked once', async () => {
    const due = await record(input({ windowEndsAt: new Date('2027-02-01T00:00:00Z') }));
    const later = await record(input({ windowEndsAt: new Date('2027-03-01T00:00:00Z') }));
    const veto = await record(input({ decision: 'VETOED', decidedAt: new Date() }));
    const seen = await db().transaction((tx) =>
      decisions.lockPendingDue(tx, new Date('2027-02-15T00:00:00Z'), 1000),
    );
    expect(seen.map((d) => d.id)).toContain(due?.id);
    expect(seen.map((d) => d.id)).not.toContain(later?.id);
    const vetoed = await db().transaction((tx) => decisions.lockVetoed(tx, 1000));
    expect(vetoed.map((d) => d.id)).toContain(veto?.id);
    expect(vetoed.map((d) => d.id)).not.toContain(due?.id);
  });
});
