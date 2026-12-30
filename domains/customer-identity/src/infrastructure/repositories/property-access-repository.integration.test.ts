import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { householdRepository } from './household-repository.js';
import {
  connectTestDatabase,
  contend,
  createActiveAccount,
  insideOlderTransaction,
  newId,
  rejection,
} from './identity.test-support.js';
import {
  LOCK_HOME_GRANTS_SQL,
  propertyAccessRepository as repository,
} from './property-access-repository.js';

/**
 * The Property access repository against a real PostgreSQL (FIX-ID-001 D5, D6 and D11; ADR-0012
 * R14; specification section 6, invariant 2). Every test uses fresh property ids and asserts only
 * over them.
 */

describe('FIX-ID-001 PropertyAccessRepository against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const fixture = { userId: '', householdId: '' };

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
    await database.transaction(async (tx) => {
      fixture.userId = (await createActiveAccount(tx)).user.id;
      fixture.householdId = (await householdRepository.createHousehold(tx)).id;
    });
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('invariant 2: a property with no grant has no access at all', async () => {
    expect(await inTx((tx) => repository.listActiveGrants(tx, newId()))).toEqual([]);
  });

  test('R14: one property granted to a household and to a user round-trips with its grantee', async () => {
    const propertyId = newId();
    const toHousehold = await inTx((tx) =>
      repository.grantAccess(tx, {
        propertyId,
        grantee: { type: 'household', householdId: fixture.householdId },
      }),
    );
    const toUser = await inTx((tx) =>
      repository.grantAccess(tx, { propertyId, grantee: { type: 'user', userId: fixture.userId } }),
    );
    expect([toHousehold.outcome, toUser.outcome]).toEqual(['granted', 'granted']);
    const grants = await inTx((tx) => repository.listActiveGrants(tx, propertyId));
    expect(grants.map((grant) => [grant.id, grant.grantee])).toEqual([
      [toHousehold.id, { type: 'household', householdId: fixture.householdId }],
      [toUser.id, { type: 'user', userId: fixture.userId }],
    ]);
    expect(await inTx((tx) => repository.loadGrant(tx, toUser.id))).toEqual(grants[1]);
  });

  test('D11: a duplicate active grant is already-active; a revoked grant grants nothing and can be granted anew', async () => {
    const propertyId = newId();
    const input = { propertyId, grantee: { type: 'user', userId: fixture.userId } } as const;
    const first = await inTx((tx) => repository.grantAccess(tx, input));
    expect(await inTx((tx) => repository.grantAccess(tx, input))).toEqual({
      outcome: 'already-active',
      id: first.id,
    });
    expect(await inTx((tx) => repository.revokeAccess(tx, first.id))).toBe('revoked');
    expect(await inTx((tx) => repository.revokeAccess(tx, first.id))).toBe('already-revoked');
    expect(await inTx((tx) => repository.revokeAccess(tx, newId()))).toBe('not-found');
    expect(await inTx((tx) => repository.listActiveGrants(tx, propertyId))).toEqual([]);
    expect((await inTx((tx) => repository.loadGrant(tx, first.id)))?.revokedAt).toBeInstanceOf(
      Date,
    );
    const again = await inTx((tx) => repository.grantAccess(tx, input));
    expect(again.outcome).toBe('granted');
    expect(again.id).not.toBe(first.id);
  });

  test('revokeAccess revokes a grant committed after its own transaction began, at no earlier than its grant', async () => {
    const input = {
      propertyId: newId(),
      grantee: { type: 'user', userId: fixture.userId },
    } as const;
    const { olderNow, created, result } = await insideOlderTransaction(
      db(),
      () => inTx((tx) => repository.grantAccess(tx, input)),
      (tx, granted) => repository.revokeAccess(tx, granted.id),
    );
    expect(result).toBe('revoked');
    const grant = await inTx((tx) => repository.loadGrant(tx, created.id));
    // the grant is younger than the revoking transaction, so now() alone would precede it
    expect(grant?.grantedAt.getTime()).toBeGreaterThan(olderNow.getTime());
    expect(grant?.revokedAt).toEqual(grant?.grantedAt);
  });

  test('D11: two concurrent grants of one property to one household both commit; one active grant exists', async () => {
    const propertyId = newId();
    const input = {
      propertyId,
      grantee: { type: 'household', householdId: fixture.householdId },
    } as const;
    const [first, second] = await contend(
      db(),
      (tx) => repository.grantAccess(tx, input),
      (tx) => repository.grantAccess(tx, input),
      (sql) => sql === LOCK_HOME_GRANTS_SQL,
    );
    if (!first.ok || !second.ok) throw new Error('both grants must commit');
    expect(second.value).toEqual({ outcome: 'already-active', id: first.value.id });
    expect(await inTx((tx) => repository.listActiveGrants(tx, propertyId))).toHaveLength(1);
  });

  test('D9: a system grant respects a decision on the same home that commits while it waits', async () => {
    const input = {
      propertyId: newId(),
      grantee: { type: 'household', householdId: fixture.householdId },
    } as const;
    const [decision, system] = await contend(
      db(),
      async (tx) => {
        const granted = await repository.grantAccess(tx, input);
        await repository.revokeAccess(tx, granted.id);
        return granted;
      },
      (tx) => repository.grantAccess(tx, { ...input, onlyIfNeverDecided: true }),
      (sql) => sql === LOCK_HOME_GRANTS_SQL,
    );
    if (!decision.ok || !system.ok) throw new Error('both must commit');
    expect(system.value).toEqual({ outcome: 'already-decided', id: decision.value.id });
    expect(await inTx((tx) => repository.listActiveGrants(tx, input.propertyId))).toEqual([]);
  });

  test('D9: a decision taken while a system grant is being made is judged after it', async () => {
    const input = {
      propertyId: newId(),
      grantee: { type: 'household', householdId: fixture.householdId },
    } as const;
    const [system, person] = await contend(
      db(),
      (tx) => repository.grantAccess(tx, { ...input, onlyIfNeverDecided: true }),
      (tx) => repository.grantAccess(tx, input),
      (sql) => sql === LOCK_HOME_GRANTS_SQL,
    );
    if (!system.ok || !person.ok) throw new Error('both must commit');
    expect(system.value.outcome).toBe('granted');
    expect(person.value).toEqual({ outcome: 'already-active', id: system.value.id });
  });

  test('a grantee naming neither a household nor a user is a TypeError before any statement', async () => {
    for (const grantee of [
      { type: 'organization', id: newId() },
      { type: 'user', householdId: fixture.householdId },
      { type: 'household', householdId: 'not-a-uuid' },
    ]) {
      const thrown = await rejection(
        inTx((tx) =>
          repository.grantAccess(tx, { propertyId: newId(), grantee: grantee as never }),
        ),
      );
      expect(thrown).toBeInstanceOf(TypeError);
    }
  });
});
