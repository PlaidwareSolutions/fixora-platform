import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { RoleScope } from '../../domain/aggregates/role-catalog.js';
import {
  runAssignRole,
  runGrantPropertyAccess,
  runRevokePropertyAccess,
  runRevokeRole,
} from './access-transitions.js';
import { runCloseAccount } from './account-transitions.js';
import {
  SYSTEM_ACTOR,
  appRejection,
  connectTestDatabase,
  constraintOf,
  createActiveAccount,
  householdOwnedBy,
  newId,
  recordingTransaction,
  userActor,
} from './identity.test-support.js';
import { propertyAccessRepository } from './property-access-repository.js';
import { roleCatalogRepository as roles } from './role-catalog-repository.js';
import { write } from './sql.js';

/**
 * FIX-ID-003 role assignment and property access runners against a real PostgreSQL (decisions
 * D3, D8, D10): AC-09 and the AC-02 subject rule. Every test creates its own rows.
 */

describe('FIX-ID-003 Access runners against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const newUser = async (): Promise<string> =>
    (await inTx((tx) => createActiveAccount(tx))).user.id;
  const roleOf = (scopeType: 'platform' | 'market' | 'organization') =>
    inTx((tx) =>
      roles.addRole(tx, {
        key: `fixture_${newId().slice(0, 8)}`,
        kind: scopeType === 'organization' ? 'partner' : 'staff',
        scopeType,
      }),
    );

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

  test('AC-09: organization and market without an id are refused by the runner before any statement; an organization id with no membership is refused with its own code (FIX-ID-007)', async () => {
    const userId = await newUser();
    const organizationRole = await roleOf('organization');
    const marketRole = await roleOf('market');
    const noMembership = await inTx((tx) =>
      runAssignRole(tx, {
        actor: SYSTEM_ACTOR,
        userId,
        roleId: organizationRole.id,
        scope: { type: 'organization', id: newId() },
      }),
    );
    expect(noMembership.outcome === 'refused' && noMembership.error.code).toBe(
      'IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED',
    );
    for (const [roleId, scope] of [
      [organizationRole.id, { type: 'organization' } as unknown as RoleScope],
      [marketRole.id, { type: 'market' } as unknown as RoleScope],
    ] as const) {
      const statements: string[] = [];
      const result = await inTx((tx) =>
        runAssignRole(recordingTransaction(tx, statements), {
          actor: SYSTEM_ACTOR,
          userId,
          roleId,
          scope,
        }),
      );
      expect(result.outcome === 'refused' && result.error.code).toBe(
        'IDENTITY_ROLE_SCOPE_NOT_ALLOWED',
      );
      expect(statements).toEqual([]);
    }
    const market = await inTx((tx) =>
      runAssignRole(tx, {
        actor: SYSTEM_ACTOR,
        userId,
        roleId: marketRole.id,
        scope: { type: 'market', id: newId() },
      }),
    );
    expect(market.outcome).toBe('changed');
  });

  test('AC-09: the database refusals are translated to the same code, by repository call and by direct SQL', async () => {
    const userId = await newUser();
    const organizationRole = await roleOf('organization');
    const byRepository = await appRejection(
      inTx((tx) =>
        roles.assignRole(tx, {
          userId,
          roleId: organizationRole.id,
          scope: { type: 'organization', id: newId() },
        }),
      ),
    );
    expect([byRepository.code, byRepository.details, constraintOf(byRepository)]).toEqual([
      'IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED',
      undefined,
      'role_assignments_organization_membership_check',
    ]);
    const marketRole = await roleOf('market');
    const bySql = await appRejection(
      inTx((tx) =>
        write(
          tx,
          "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) VALUES ($1, $2, 'market', NULL)",
          [userId, marketRole.id],
        ),
      ),
    );
    expect([bySql.code, constraintOf(bySql)]).toEqual([
      'IDENTITY_ROLE_SCOPE_NOT_ALLOWED',
      'role_assignments_scope_id_check',
    ]);
  });

  test('AC-02: assignments and user grants to a CLOSED user are refused; revocations against it pass', async () => {
    const userId = await newUser();
    const platformRole = await roleOf('platform');
    const assigned = await inTx((tx) =>
      runAssignRole(tx, {
        actor: SYSTEM_ACTOR,
        userId,
        roleId: platformRole.id,
        scope: { type: 'platform' },
      }),
    );
    const propertyId = newId();
    const granted = await inTx((tx) =>
      runGrantPropertyAccess(tx, {
        actor: SYSTEM_ACTOR,
        propertyId,
        grantee: { type: 'user', userId },
      }),
    );
    if (assigned.outcome !== 'changed' || granted.outcome !== 'changed')
      throw new Error('fixture refused');
    await inTx((tx) => runCloseAccount(tx, { actor: SYSTEM_ACTOR, userId, expectedVersion: 2 }));

    const otherRole = await roleOf('platform');
    const reassign = await inTx((tx) =>
      runAssignRole(tx, {
        actor: SYSTEM_ACTOR,
        userId,
        roleId: otherRole.id,
        scope: { type: 'platform' },
      }),
    );
    expect(reassign.outcome === 'refused' && reassign.error.details).toEqual({
      operation: 'AssignRole',
      account_status: 'CLOSED',
    });
    const regrant = await inTx((tx) =>
      runGrantPropertyAccess(tx, {
        actor: SYSTEM_ACTOR,
        propertyId: newId(),
        grantee: { type: 'user', userId },
      }),
    );
    expect(regrant.outcome === 'refused' && regrant.error.code).toBe('IDENTITY_ACCOUNT_RESTRICTED');
    // a CLOSED actor performs nothing, a revocation included
    const byClosed = await inTx((tx) =>
      runRevokePropertyAccess(tx, { actor: userActor(userId), grantId: granted.state.id }),
    );
    expect(byClosed.outcome === 'refused' && byClosed.error.code).toBe(
      'IDENTITY_ACCOUNT_RESTRICTED',
    );
    expect(
      (
        await inTx((tx) =>
          runRevokeRole(tx, { actor: SYSTEM_ACTOR, assignmentId: assigned.state.id }),
        )
      ).outcome,
    ).toBe('changed');
    expect(
      (
        await inTx((tx) =>
          runRevokePropertyAccess(tx, { actor: SYSTEM_ACTOR, grantId: granted.state.id }),
        )
      ).outcome,
    ).toBe('changed');
    expect(await inTx((tx) => propertyAccessRepository.listActiveGrants(tx, propertyId))).toEqual(
      [],
    );
  });

  test('D1 streams: a repeat grant or assignment, and a repeat or unknown revocation, are alreadyInState or refused', async () => {
    const userId = await newUser();
    const platformRole = await roleOf('platform');
    const assign = () =>
      inTx((tx) =>
        runAssignRole(tx, {
          actor: userActor(userId),
          userId,
          roleId: platformRole.id,
          scope: { type: 'platform' },
        }),
      );
    const first = await assign();
    expect(first.outcome).toBe('changed');
    const repeat = await assign();
    expect(repeat.outcome === 'refused' && [repeat.error.details, repeat.alreadyInState]).toEqual([
      { machine: 'role_assignment', operation: 'AssignRole', current_state: 'active' },
      true,
    ]);
    if (first.outcome !== 'changed') return;
    await inTx((tx) => runRevokeRole(tx, { actor: SYSTEM_ACTOR, assignmentId: first.state.id }));
    const again = await inTx((tx) =>
      runRevokeRole(tx, { actor: SYSTEM_ACTOR, assignmentId: first.state.id }),
    );
    expect(again.outcome === 'refused' && again.alreadyInState).toBe(true);
    const unknown = await inTx((tx) =>
      runRevokeRole(tx, { actor: SYSTEM_ACTOR, assignmentId: newId() }),
    );
    expect(
      unknown.outcome === 'refused' && [unknown.error.details, unknown.alreadyInState],
    ).toEqual([
      { machine: 'role_assignment', operation: 'RevokeRole', current_state: 'none' },
      false,
    ]);
    // a household grantee needs no user lock and takes no subject rule
    const owner = await newUser();
    const householdId = await inTx((tx) => householdOwnedBy(tx, owner));
    const propertyId = newId();
    const grant = () =>
      inTx((tx) =>
        runGrantPropertyAccess(tx, {
          actor: SYSTEM_ACTOR,
          propertyId,
          grantee: { type: 'household', householdId },
        }),
      );
    expect((await grant()).outcome).toBe('changed');
    const twice = await grant();
    expect(twice.outcome === 'refused' && twice.alreadyInState).toBe(true);
  });
});
