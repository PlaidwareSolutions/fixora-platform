import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { Role } from '../../domain/aggregates/role-catalog.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  insideOlderTransaction,
  newId,
} from './identity.test-support.js';
import {
  INSERT_ASSIGNMENT_SQL,
  roleCatalogRepository as repository,
} from './role-catalog-repository.js';
import { userAccountRepository } from './user-account-repository.js';

/**
 * The Role catalog repository against a real PostgreSQL (FIX-ID-001 AC-06 round-trips, D11;
 * ADR-0012 R8, R17, R18). The exact seeded set is asserted by the read-only seeds suite; this suite
 * adds roles and permissions under fresh keys and asserts only over them.
 */

const freshKey = (prefix: string): string => `${prefix}_${newId().slice(0, 8)}`;

describe('FIX-ID-001 RoleCatalogRepository against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const createUser = async (): Promise<string> =>
    (await inTx((tx) => userAccountRepository.createAccount(tx, { status: 'ACTIVE' }))).user.id;
  const seededRole = async (key: string): Promise<Role> => {
    const role = await inTx((tx) => repository.findRoleByKey(tx, key));
    if (role === undefined) throw new Error(`the seeded role ${key} is missing`);
    return role;
  };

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

  test('a role round-trips its key, kind and scope type (R8)', async () => {
    const key = freshKey('fixture_market_role');
    const role = await inTx((tx) =>
      repository.addRole(tx, { key, kind: 'staff', scopeType: 'market' }),
    );
    expect(role).toMatchObject({ key, kind: 'staff', scopeType: 'market' });
    expect(await inTx((tx) => repository.findRoleByKey(tx, key))).toEqual(role);
    expect(await inTx((tx) => repository.findRoleByKey(tx, freshKey('absent')))).toBeUndefined();
  });

  test('a permission round-trips its resource type and recovery mark (R17, R18); links are idempotent', async () => {
    const role = await inTx((tx) =>
      repository.addRole(tx, {
        key: freshKey('fixture_role'),
        kind: 'customer',
        scopeType: 'platform',
      }),
    );
    const bound = await inTx((tx) =>
      repository.addPermission(tx, {
        key: `fixture.p${newId().slice(0, 8)}.invite`,
        resourceType: 'household',
        recoveryAllowed: true,
      }),
    );
    const unbound = await inTx((tx) =>
      repository.addPermission(tx, { key: `fixture.p${newId().slice(0, 8)}.view` }),
    );
    expect(bound).toMatchObject({ resourceType: 'household', recoveryAllowed: true });
    expect(unbound).toMatchObject({ resourceType: null, recoveryAllowed: false });
    expect(await inTx((tx) => repository.findPermissionByKey(tx, bound.key))).toEqual(bound);
    expect(await inTx((tx) => repository.linkPermission(tx, role.id, bound.id))).toBe('linked');
    expect(await inTx((tx) => repository.linkPermission(tx, role.id, bound.id))).toBe(
      'already-linked',
    );
    await inTx((tx) => repository.linkPermission(tx, role.id, unbound.id));
    expect(
      (await inTx((tx) => repository.listRolePermissions(tx, role.id))).map((p) => p.id).sort(),
    ).toEqual([bound.id, unbound.id].sort());
    const duplicate = await appRejection(
      inTx((tx) => repository.addPermission(tx, { key: bound.key })),
    );
    expect(duplicate.code).toBe('IDENTITY_WRITE_REJECTED');
    expect(constraintOf(duplicate)).toBe('permissions_key_key');
  });

  test('assignments round-trip their scope: none for platform, an id for market (R8)', async () => {
    const userId = await createUser();
    const homeowner = await seededRole('homeowner');
    const marketRole = await inTx((tx) =>
      repository.addRole(tx, {
        key: freshKey('fixture_market'),
        kind: 'staff',
        scopeType: 'market',
      }),
    );
    const marketId = newId();
    const platform = await inTx((tx) =>
      repository.assignRole(tx, { userId, roleId: homeowner.id, scope: { type: 'platform' } }),
    );
    const market = await inTx((tx) =>
      repository.assignRole(tx, {
        userId,
        roleId: marketRole.id,
        scope: { type: 'market', id: marketId },
      }),
    );
    expect([platform.outcome, market.outcome]).toEqual(['assigned', 'assigned']);
    const active = await inTx((tx) => repository.listActiveAssignments(tx, userId));
    expect(
      active.map((assignment) => [assignment.id, assignment.roleId, assignment.scope]),
    ).toEqual([
      [platform.id, homeowner.id, { type: 'platform' }],
      [market.id, marketRole.id, { type: 'market', id: marketId }],
    ]);
    expect(await inTx((tx) => repository.revokeAssignment(tx, market.id))).toBe('revoked');
    expect(await inTx((tx) => repository.revokeAssignment(tx, market.id))).toBe('already-revoked');
    expect(await inTx((tx) => repository.revokeAssignment(tx, newId()))).toBe('not-found');
    expect(
      (await inTx((tx) => repository.listActiveAssignments(tx, userId))).map((a) => a.id),
    ).toEqual([platform.id]);
  });

  test('revokeAssignment revokes an assignment committed after its own transaction began, at no earlier than its assignment', async () => {
    const userId = await createUser();
    const homeowner = await seededRole('homeowner');
    const { olderNow, created, result } = await insideOlderTransaction(
      db(),
      () =>
        inTx((tx) =>
          repository.assignRole(tx, { userId, roleId: homeowner.id, scope: { type: 'platform' } }),
        ),
      (tx, assigned) => repository.revokeAssignment(tx, assigned.id),
    );
    expect(result).toBe('revoked');
    const [row] = await adm().rows<{ assigned_at: Date; revoked_at: Date | null }>(
      'SELECT assigned_at, revoked_at FROM identity.role_assignments WHERE id = $1',
      [created.id],
    );
    // the assignment is younger than the revoking transaction, so now() alone would precede it
    expect(row?.assigned_at.getTime()).toBeGreaterThan(olderNow.getTime());
    expect(row?.revoked_at).toEqual(row?.assigned_at);
  });

  test("an assignment's scope type must be its role's (role_assignments_role_id_scope_type_fkey)", async () => {
    const userId = await createUser();
    const homeowner = await seededRole('homeowner');
    const error = await appRejection(
      inTx((tx) =>
        repository.assignRole(tx, {
          userId,
          roleId: homeowner.id,
          scope: { type: 'market', id: newId() },
        }),
      ),
    );
    expect(error.code).toBe('IDENTITY_WRITE_REJECTED');
    expect(constraintOf(error)).toBe('role_assignments_role_id_scope_type_fkey');
    expect(await inTx((tx) => repository.listActiveAssignments(tx, userId))).toEqual([]);
  });

  test('D11: a duplicate active assignment is already-active, sequentially and concurrently', async () => {
    const homeowner = await seededRole('homeowner');
    const userId = await createUser();
    const input = { userId, roleId: homeowner.id, scope: { type: 'platform' } } as const;
    const first = await inTx((tx) => repository.assignRole(tx, input));
    expect(await inTx((tx) => repository.assignRole(tx, input))).toEqual({
      outcome: 'already-active',
      id: first.id,
    });
    const racer = await createUser();
    const raced = { ...input, userId: racer };
    const [a, b] = await contend(
      db(),
      (tx) => repository.assignRole(tx, raced),
      (tx) => repository.assignRole(tx, raced),
      (sql) => sql === INSERT_ASSIGNMENT_SQL,
    );
    if (!a.ok || !b.ok) throw new Error('both assignments must commit');
    expect(b.value).toEqual({ outcome: 'already-active', id: a.value.id });
    expect(await inTx((tx) => repository.listActiveAssignments(tx, racer))).toHaveLength(1);
  });
});
