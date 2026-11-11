import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { waitlistDeletionRepository as repository } from './waitlist-deletion-repository.js';
import { connectTestDatabase, constraintOf, newId, rejection } from './home.test-support.js';

/**
 * Migration `0046` (FIX-HOME-007, ADR-0017) on a real PostgreSQL: the intent table's guard (identity
 * fixed, one-way state moves, final once DELETED, one open intent per user and reason, rows never
 * deleted) and the repository statements (an intent only for a user with entries; the hard delete
 * removes only entries created at or before the cut-off and returns ids and markets, no ZIP code).
 */
describe('FIX-HOME-007 waitlist deletion intents (migration 0046)', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const sql = (text: string, params: readonly (string | number | Date | null)[] = []) =>
    db().transaction((tx) => tx.query(text, params));
  const T0 = new Date('2027-01-01T12:00:00.000Z');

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
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const entry = (userId: string, zip: string, createdAt: Date) =>
    sql(
      'INSERT INTO home.waitlist_entries (id, user_id, postal_code, created_at) VALUES ($1, $2, $3, $4)',
      [newId(), userId, zip, createdAt],
    );
  const record = (
    userId: string,
    reason: 'CONSENT_WITHDRAWN' | 'ACCOUNT_DELETION' = 'CONSENT_WITHDRAWN',
    options: { cutoff?: Date; requestedAt?: Date; reset?: boolean } = {},
  ) =>
    db().transaction((tx) =>
      repository.recordIntent(tx, {
        userId,
        reason,
        requestedAt: options.requestedAt ?? T0,
        entriesCutoffAt: options.cutoff ?? T0,
        reset: options.reset ?? false,
      }),
    );

  test('an intent is recorded only for a user with entries, once per open reason', async () => {
    const user = newId();
    expect(await record(user)).toBeUndefined(); // no entries: nothing to delete
    await entry(user, '77406', T0);
    const first = await record(user);
    expect(first).toMatchObject({ state: 'REQUESTED', generation: 1, reason: 'CONSENT_WITHDRAWN' });
    expect(await record(user)).toBeUndefined(); // idempotent
    // a second reason is its own intent
    expect(await record(user, 'ACCOUNT_DELETION')).toMatchObject({ reason: 'ACCOUNT_DELETION' });
  });

  test('the guard: no clearance without a window, no skip to DELETED, final once DELETED, never deleted', async () => {
    const user = newId();
    await entry(user, '77406', T0);
    const intent = await record(user);
    const id = intent?.id ?? '';
    expect(
      constraintOf(
        await rejection(
          sql("UPDATE home.waitlist_deletion_intents SET state = 'CLEARED' WHERE id = $1", [id]),
        ),
      ),
    ).toBe('waitlist_deletion_intents_cleared_window_check');
    expect(
      constraintOf(
        await rejection(
          sql(
            "UPDATE home.waitlist_deletion_intents SET state = 'DELETED', deleted_at = now(), user_id = NULL WHERE id = $1",
            [id],
          ),
        ),
      ),
    ).toBe('waitlist_deletion_intents_state_move');
    expect(
      constraintOf(
        await rejection(
          sql(
            "UPDATE home.waitlist_deletion_intents SET reason = 'ACCOUNT_DELETION' WHERE id = $1",
            [id],
          ),
        ),
      ),
    ).toBe('waitlist_deletion_intents_identity_fixed');
    expect(
      constraintOf(
        await rejection(
          sql('UPDATE home.waitlist_deletion_intents SET window_ends_at = now() WHERE id = $1', [
            id,
          ]),
        ),
      ),
    ).toBe('waitlist_deletion_intents_fields_fixed');
    const cleared = await db().transaction((tx) =>
      repository.applyClearance(tx, { id, generation: 1, windowEndsAt: T0, decidedAt: T0 }),
    );
    expect(cleared?.state).toBe('CLEARED');
    // a stale generation changes nothing
    expect(
      await db().transaction((tx) => repository.applyVeto(tx, { id, generation: 7 })),
    ).toBeUndefined();
    const done = await db().transaction((tx) =>
      repository.markIntentDeleted(tx, { id, deletedAt: T0 }),
    );
    expect(done).toMatchObject({ state: 'DELETED', userId: null });
    expect(
      constraintOf(
        await rejection(
          sql('UPDATE home.waitlist_deletion_intents SET version = 9 WHERE id = $1', [id]),
        ),
      ),
    ).toBe('waitlist_deletion_intents_final');
    expect(
      await rejection(sql('DELETE FROM home.waitlist_deletion_intents WHERE id = $1', [id])),
    ).toBeDefined();
    // a new open intent for the same user and reason is allowed once the old one is DELETED
    await entry(user, '77407', T0);
    expect(await record(user)).toMatchObject({ state: 'REQUESTED' });
  });

  test('veto from CLEARED, re-open at the next generation with a fresh window, then the due list', async () => {
    const user = newId();
    await entry(user, '77406', T0);
    const id = (await record(user))?.id ?? '';
    await db().transaction((tx) =>
      repository.applyClearance(tx, { id, generation: 1, windowEndsAt: T0, decidedAt: T0 }),
    );
    expect(await db().transaction((tx) => repository.listDue(tx, T0, 100))).toContain(id);
    const vetoed = await db().transaction((tx) => repository.applyVeto(tx, { id, generation: 1 }));
    expect(vetoed?.state).toBe('VETOED');
    expect(await db().transaction((tx) => repository.listDue(tx, T0, 100))).not.toContain(id);
    const later = new Date(T0.getTime() + 3_600_000);
    const reopened = await db().transaction((tx) =>
      repository.reopen(tx, { id, generation: 1, requestedAt: later }),
    );
    expect(reopened).toMatchObject({ state: 'REQUESTED', generation: 2, windowEndsAt: null });
    expect(reopened?.requestedAt.getTime()).toBe(later.getTime());
    // re-opening a REQUESTED intent does nothing
    expect(
      await db().transaction((tx) =>
        repository.reopen(tx, { id, generation: 2, requestedAt: later }),
      ),
    ).toBeUndefined();
  });

  test('the hard delete removes only entries created at or before the cut-off and returns no ZIP code', async () => {
    const user = newId();
    const other = newId();
    await entry(user, '77406', new Date(T0.getTime() - 1000));
    await entry(user, '77407', T0);
    await entry(user, '77408', new Date(T0.getTime() + 1000));
    await entry(other, '77406', T0);
    const removed = await db().transaction((tx) =>
      repository.deleteEntriesUpTo(tx, { userId: user, cutoff: T0 }),
    );
    expect(removed).toHaveLength(2);
    expect(Object.keys(removed[0] ?? {}).sort()).toEqual(['id', 'marketId']);
    const left = await sql('SELECT postal_code FROM home.waitlist_entries WHERE user_id = $1', [
      user,
    ]);
    expect(left.rows).toEqual([{ postal_code: '77408' }]);
    const others = await sql('SELECT 1 FROM home.waitlist_entries WHERE user_id = $1', [other]);
    expect(others.rows).toHaveLength(1);
  });

  test('the erasure removes the person link exactly: DELETED with any user id is refused by the database (break-by-hand)', async () => {
    const user = newId();
    await entry(user, '77406', T0);
    const id = (await record(user))?.id ?? '';
    await db().transaction((tx) =>
      repository.applyClearance(tx, { id, generation: 1, windowEndsAt: T0, decidedAt: T0 }),
    );
    // a different uuid, and the unchanged user id, are both refused
    for (const value of [newId(), user]) {
      expect(
        constraintOf(
          await rejection(
            sql(
              "UPDATE home.waitlist_deletion_intents SET state = 'DELETED', deleted_at = now(), user_id = $2 WHERE id = $1",
              [id, value],
            ),
          ),
        ),
      ).toBe('waitlist_deletion_intents_user_id_check');
    }
    // and a non-deleted intent cannot lose its user link
    expect(
      constraintOf(
        await rejection(
          sql('UPDATE home.waitlist_deletion_intents SET user_id = NULL WHERE id = $1', [id]),
        ),
      ),
    ).toBe('waitlist_deletion_intents_identity_fixed');
  });

  test('the cutoff is fixed except on a reset: a re-open keeps it, a reset advances it, it never moves back (guard)', async () => {
    const user = newId();
    await entry(user, '77406', T0);
    const later = new Date(T0.getTime() + 3_600_000);
    const id = (await record(user, 'CONSENT_WITHDRAWN', { cutoff: T0 }))?.id ?? '';
    expect(
      constraintOf(
        await rejection(
          sql('UPDATE home.waitlist_deletion_intents SET entries_cutoff_at = $2 WHERE id = $1', [
            id,
            later,
          ]),
        ),
      ),
    ).toBe('waitlist_deletion_intents_cutoff_fixed');
    await db().transaction((tx) => repository.applyVeto(tx, { id, generation: 1 }));
    const reopened = await db().transaction((tx) =>
      repository.reopen(tx, { id, generation: 1, requestedAt: later }),
    );
    expect(reopened?.entriesCutoffAt.getTime()).toBe(T0.getTime()); // a re-open never moves the cutoff
    expect(reopened?.requestedAt.getTime()).toBe(later.getTime());
    // a cutoff that goes backwards on a generation bump is refused
    expect(
      constraintOf(
        await rejection(
          sql(
            'UPDATE home.waitlist_deletion_intents SET generation = 3, entries_cutoff_at = $2 WHERE id = $1',
            [id, new Date(T0.getTime() - 1000)],
          ),
        ),
      ),
    ).toBe('waitlist_deletion_intents_cutoff_fixed');
  });

  test('a protocol reset: a later withdrawal advances the cutoff and restarts the window from REQUESTED, CLEARED and VETOED; an older or equal one is a replay', async () => {
    for (const open of ['REQUESTED', 'CLEARED', 'VETOED'] as const) {
      const user = newId();
      await entry(user, '77406', T0);
      const id = (await record(user, 'CONSENT_WITHDRAWN', { cutoff: T0 }))?.id ?? '';
      if (open === 'CLEARED') {
        await db().transaction((tx) =>
          repository.applyClearance(tx, { id, generation: 1, windowEndsAt: T0, decidedAt: T0 }),
        );
      }
      if (open === 'VETOED')
        await db().transaction((tx) => repository.applyVeto(tx, { id, generation: 1 }));
      const t1 = new Date(T0.getTime() + 7_200_000);
      // an equal or older cutoff changes nothing
      expect(
        await record(user, 'CONSENT_WITHDRAWN', { cutoff: T0, requestedAt: t1, reset: true }),
        open,
      ).toBeUndefined();
      const reset = await record(user, 'CONSENT_WITHDRAWN', {
        cutoff: t1,
        requestedAt: t1,
        reset: true,
      });
      expect(reset, open).toMatchObject({
        id,
        state: 'REQUESTED',
        generation: 2,
        windowEndsAt: null,
      });
      expect(reset?.entriesCutoffAt.getTime()).toBe(t1.getTime());
      expect(reset?.requestedAt.getTime()).toBe(t1.getTime());
    }
    // without the reset flag (an account deletion replay) an open intent is left alone
    const user = newId();
    await entry(user, '77406', T0);
    await record(user, 'ACCOUNT_DELETION');
    expect(
      await record(user, 'ACCOUNT_DELETION', {
        cutoff: new Date(T0.getTime() + 1000),
        reset: false,
      }),
    ).toBeUndefined();
  });
});
