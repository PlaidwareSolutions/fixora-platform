import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  assertSingleDomainWrites,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Harness,
  TEST_SYSTEM,
  codeOf,
  createHarness,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import { TEST_SYSTEM_ACTOR_ID } from './application.test-support.js';
import { createCustomerIdentityFacade } from '../../contracts/public.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';
import { roleCatalogRepository } from '../../infrastructure/repositories/role-catalog-repository.js';

/**
 * FIX-ID-002 household, invitation, role and property access commands and their queries against a
 * real PostgreSQL (decisions D2, D7, D9, D15, D16; AC-08, AC-09, AC-10, AC-13): the creator owns the
 * new household; invitations are refused with nothing written; role assignment refuses unknown keys
 * and disallowed scopes, and a revocation shows in `GetPermissions` on the next read; property
 * access grants and revocations show at once through the query and the facade. Ordered text
 * comparisons use COLLATE "C".
 */

describe('FIX-ID-002 household, role and property access commands against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
  let harness: Harness | undefined;
  let operator = '';
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const t1 = (): void => {
    assertSingleDomainWrites(recording?.writes ?? [], { domain: 'identity' });
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const count = async (sql: string, params: readonly string[] = []): Promise<number> =>
    db().transaction(async (tx) =>
      Number((await tx.query<{ n: string }>(sql, params)).rows[0]?.n ?? '0'),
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
    recording = recordTransactionWrites(database);
    harness = createHarness(recording);
    operator = (await userAt(harness, 'ACTIVE')).userId;
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('CreateHousehold: the creator is its owner; GetHousehold and ListHouseholdMembers read it; GET /me lists it', async () => {
    const creator = await userAt(h(), 'ACTIVE');
    const ran = await h().run((tx) =>
      h().app.commands.createHousehold(tx, { actor: as(creator.userId), body: {} }),
    );
    const created = valueOf(ran).data;
    expect(created).toMatchObject({ version: 1, household_role: 'owner' });
    expect(ran.tables).toEqual([
      'identity.household_members',
      'identity.households',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    t1();
    expect(await h().app.queries.getHousehold(created.household_id)).toMatchObject({
      household_id: created.household_id,
      version: 1,
      active_member_count: 1,
    });
    expect((await h().app.queries.listHouseholdMembers(created.household_id)).members).toEqual([
      expect.objectContaining({
        household_member_id: created.household_member_id,
        user_id: creator.userId,
        household_role: 'owner',
      }),
    ]);
    expect((await h().app.queries.getCurrentUserContext(creator.identity)).households).toEqual([
      { household_id: created.household_id, household_role: 'owner' },
    ]);
    const missing = await h()
      .app.queries.getHousehold(randomUUID())
      .catch((error: unknown) => error);
    expect((missing as { code?: string }).code).toBe('IDENTITY_HOUSEHOLD_NOT_FOUND');
  });

  test('AC-13: invitation and acceptance are refused and write nothing', async () => {
    const creator = await userAt(h(), 'ACTIVE');
    const householdId = valueOf(
      await h().run((tx) => h().app.commands.createHousehold(tx, { actor: as(creator.userId) })),
    ).data.household_id;
    const invitations = () =>
      count('SELECT count(*)::text AS n FROM identity.household_invitations');
    const before = await invitations();
    const audit = await readAuditEvents(db(), { actorId: creator.userId });
    const results = await Promise.all([
      h().run((tx) =>
        h().app.commands.inviteHouseholdMember(tx, {
          actor: as(creator.userId),
          householdId,
          body: { household_role: 'member' },
        }),
      ),
      h().run((tx) =>
        h().app.commands.acceptHouseholdInvitation(tx, {
          actor: as(creator.userId),
          invitationId: randomUUID(),
        }),
      ),
      h().run((tx) =>
        h().app.commands.acceptHouseholdInvitation(tx, {
          actor: as(creator.userId),
          invitationId: randomUUID(),
        }),
      ),
    ]);
    expect(results.map(codeOf)).toEqual([
      'IDENTITY_INVITATIONS_UNAVAILABLE',
      'IDENTITY_INVITATIONS_UNAVAILABLE',
      'IDENTITY_INVITATIONS_UNAVAILABLE',
    ]);
    expect(await invitations()).toBe(before);
    expect(await readAuditEvents(db(), { actorId: creator.userId })).toEqual(audit);
  });

  test('AC-09: AssignRole refuses an unknown key, a market scope on a platform role and an organization scope', async () => {
    const target = await userAt(h(), 'ACTIVE');
    const assign = (body: unknown) =>
      h().run((tx) =>
        h().app.commands.assignRole(tx, { actor: as(operator), userId: target.userId, body }),
      );
    expect(
      codeOf(await assign({ role_key: 'ghost_role', scope: { type: 'platform' }, reason: 'r' })),
    ).toBe('IDENTITY_ROLE_NOT_FOUND');
    expect(
      codeOf(
        await assign({
          role_key: 'platform_admin',
          scope: { type: 'organization', id: randomUUID() },
          reason: 'r',
        }),
      ),
    ).toBe('IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
    expect(
      codeOf(await assign({ role_key: 'platform_admin', scope: { type: 'market' }, reason: 'r' })),
    ).toBe('IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
    expect(
      codeOf(
        await assign({
          // FIX-ID-009: a customer role, so the second-person rule of a staff role does not answer first
          role_key: 'homeowner',
          scope: { type: 'platform', id: randomUUID() },
          reason: 'r',
        }),
      ),
    ).toBe('IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
    // only the automatic assignment of registration (FIX-ID-005 D8, OD-ID-002-03) exists
    expect(
      await count('SELECT count(*)::text AS n FROM identity.role_assignments WHERE user_id = $1', [
        target.userId,
      ]),
    ).toBe(1);
  });

  test('AC-09, D16: an assignment reaches GetPermissions through RolePermission; its revocation shows on the next read', async () => {
    const target = await userAt(h(), 'ACTIVE');
    // what registration's automatic assignment already lists (FIX-ID-005 D8)
    const { permissions: registered } = await h().app.queries.getPermissions(target.userId);
    const withFixture = [...new Set([...registered, 'consent.read', 'household.read'])].sort();
    // a test-only role linked to two declared permissions: FIX-ID-005 seeds the real matrix
    const roleKey = `fixture_role_${randomUUID().slice(0, 8)}`;
    await db().transaction(async (tx) => {
      const role = await roleCatalogRepository.addRole(tx, {
        key: roleKey,
        // FIX-ID-009: a customer role (a staff role needs a proposal and a second person)
        kind: 'customer',
        scopeType: 'platform',
      });
      for (const key of ['household.read', 'consent.read']) {
        const permission = await roleCatalogRepository.findPermissionByKey(tx, key);
        if (permission === undefined)
          throw new Error(`the identity-application migration lacks ${key}`);
        await roleCatalogRepository.linkPermission(tx, role.id, permission.id);
      }
    });
    const assigned = await h().run((tx) =>
      h().app.commands.assignRole(tx, {
        actor: as(operator),
        userId: target.userId,
        body: { role_key: roleKey, scope: { type: 'platform' }, reason: 'Fixture access' },
      }),
    );
    expect(assigned.tables).toEqual([
      'identity.role_assignments',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    t1();
    const assignmentId = valueOf(assigned).data.role_assignment_id;
    expect(await h().app.queries.getPermissions(target.userId)).toEqual({
      permissions: withFixture,
    });
    const repeat = await h().run((tx) =>
      h().app.commands.assignRole(tx, {
        actor: as(operator),
        userId: target.userId,
        body: { role_key: roleKey, scope: { type: 'platform' }, reason: 'Again' },
      }),
    );
    expect(codeOf(repeat)).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
    const revoked = await h().run((tx) =>
      h().app.commands.revokeRole(tx, {
        actor: as(operator),
        assignmentId,
        body: { reason: 'Fixture done' },
      }),
    );
    expect(valueOf(revoked).data).toEqual({ role_assignment_id: assignmentId, state: 'revoked' });
    t1();
    expect(await h().app.queries.getPermissions(target.userId)).toEqual({
      permissions: registered,
    });
    const audit = (await readAuditEvents(db(), { actorId: operator })).filter(
      (row) => row.resource_id === assignmentId,
    );
    expect(audit.map((row) => [row.action, row.reason])).toEqual([
      ['identity.role_assignment.assign', 'Fixture access'],
      ['identity.role_assignment.revoke', 'Fixture done'],
    ]);
    // the permission keys come back in bytewise order whatever the server collation
    const keys = await db().transaction(async (tx) =>
      (
        await tx.query<{ key: string }>(
          'SELECT key FROM identity.permissions ORDER BY key COLLATE "C"',
        )
      ).rows.map((row) => row.key),
    );
    expect(keys).toEqual([...keys].sort());
  });

  test('property access: a household grant shows for its members at once, the holder lookup names the household, a revocation ends it', async () => {
    const owner = await userAt(h(), 'ACTIVE');
    const householdId = valueOf(
      await h().run((tx) => h().app.commands.createHousehold(tx, { actor: as(owner.userId) })),
    ).data.household_id;
    const propertyId = randomUUID();
    const granted = await h().run((tx) =>
      h().app.commands.grantPropertyAccess(tx, {
        actor: as(operator),
        body: { property_id: propertyId, grantee_type: 'household', grantee_id: householdId },
      }),
    );
    expect(granted.tables).toEqual([
      'identity.property_access_grants',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    t1();
    const grantId = valueOf(granted).data.property_access_grant_id;
    const facade = createCustomerIdentityFacade({ database: db() });
    expect(await facade.getPropertyAccess(owner.userId)).toEqual({
      userId: owner.userId,
      propertyIds: [propertyId],
    });
    expect(await h().app.queries.getPropertyAccess(owner.userId)).toEqual({
      property_ids: [propertyId],
      grants: [
        {
          property_access_grant_id: grantId,
          property_id: propertyId,
          grantee_type: 'household',
          household_id: householdId,
        },
      ],
    });
    expect(await h().app.resources.propertyAccessGrantHolder(grantId)).toEqual({
      type: 'household',
      id: householdId,
    });
    const repeat = await h().run((tx) =>
      h().app.commands.grantPropertyAccess(tx, {
        actor: as(operator),
        body: { property_id: propertyId, grantee_type: 'household', grantee_id: householdId },
      }),
    );
    expect(codeOf(repeat)).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
    const unknownHousehold = await h().run((tx) =>
      h().app.commands.grantPropertyAccess(tx, {
        actor: as(operator),
        body: { property_id: propertyId, grantee_type: 'household', grantee_id: randomUUID() },
      }),
    );
    expect(codeOf(unknownHousehold)).toBe('IDENTITY_HOUSEHOLD_NOT_FOUND');
    const revoked = await h().run((tx) =>
      h().app.commands.revokePropertyAccess(tx, { actor: as(owner.userId), grantId }),
    );
    expect(valueOf(revoked).data).toEqual({
      property_access_grant_id: grantId,
      property_id: propertyId,
      state: 'revoked',
    });
    t1();
    expect(await facade.getPropertyAccess(owner.userId)).toEqual({
      userId: owner.userId,
      propertyIds: [],
    });
    const again = await h().run((tx) =>
      h().app.commands.revokePropertyAccess(tx, { actor: as(owner.userId), grantId }),
    );
    expect(codeOf(again)).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
    // an unknown grant has no holder: the route then names no resource, so the authoriser decides
    // (R17 denies an omitted resource) and nobody learns whether the id exists (review finding)
    expect(await h().app.resources.propertyAccessGrantHolder(randomUUID())).toBeUndefined();
  });

  test('R14: a grant to a user directly is refused on both paths until the user-grant wave, with nothing written (review finding: no permission could revoke it)', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const propertyId = randomUUID();
    const privileged = await h().run((tx) =>
      h().app.commands.grantPropertyAccess(tx, {
        actor: as(operator),
        body: { property_id: propertyId, grantee_type: 'user', grantee_id: user.userId },
      }),
    );
    const system = await h().run((tx) =>
      h().app.commands.grantPropertyAccessAsSystem(tx, {
        actor: TEST_SYSTEM,
        propertyId,
        grantee: { type: 'user', userId: user.userId },
      }),
    );
    for (const refused of [privileged, system]) {
      expect(codeOf(refused)).toBe('IDENTITY_REQUEST_INVALID');
      expect(refused.tables).toEqual([]);
    }
    expect((await h().app.queries.getPropertyAccess(user.userId)).property_ids).toEqual([]);
  });

  test('D10: the system grant by the listed test actor, to a household, with its audit row', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const householdId = valueOf(
      await h().run((tx) => h().app.commands.createHousehold(tx, { actor: as(user.userId) })),
    ).data.household_id;
    const propertyId = randomUUID();
    const ran = await h().run((tx) =>
      h().app.commands.grantPropertyAccessAsSystem(tx, {
        actor: TEST_SYSTEM,
        propertyId,
        grantee: { type: 'household', householdId },
      }),
    );
    expect(valueOf(ran).data).toMatchObject({ grantee_type: 'household', grantee_id: householdId });
    t1();
    expect((await h().app.queries.getPropertyAccess(user.userId)).property_ids).toEqual([
      propertyId,
    ]);
    const audit = (await readAuditEvents(db(), { actorId: TEST_SYSTEM_ACTOR_ID })).filter(
      (row) => row.action === 'identity.property_access_grant.grant',
    );
    expect(audit.at(-1)?.after_summary).toMatchObject({ property_id: propertyId });
  });

  describe('D9: a system grant respects an earlier decision on the same home', () => {
    const ownedHousehold = async () => {
      const owner = await userAt(h(), 'ACTIVE');
      const created = await h().run((tx) =>
        h().app.commands.createHousehold(tx, { actor: as(owner.userId) }),
      );
      return { owner, householdId: valueOf(created).data.household_id, propertyId: randomUUID() };
    };
    type Home = Awaited<ReturnType<typeof ownedHousehold>>;
    const bySystem = (home: Home, propertyId = home.propertyId) =>
      h().run((tx) =>
        h().app.commands.grantPropertyAccessAsSystem(tx, {
          actor: TEST_SYSTEM,
          propertyId,
          grantee: { type: 'household', householdId: home.householdId },
        }),
      );
    const byStaff = (home: Home) =>
      h().run((tx) =>
        h().app.commands.grantPropertyAccess(tx, {
          actor: as(operator),
          body: {
            property_id: home.propertyId,
            grantee_type: 'household',
            grantee_id: home.householdId,
          },
        }),
      );
    const revoke = (home: Home, grantId: string) =>
      h().run((tx) =>
        h().app.commands.revokePropertyAccess(tx, { actor: as(home.owner.userId), grantId }),
      );
    const homesOf = async (home: Home) =>
      (await h().app.queries.getPropertyAccess(home.owner.userId)).property_ids;
    const rowsOf = async (home: Home) =>
      (
        await db().transaction((tx) =>
          tx.query<{ id: string }>(
            'SELECT id FROM identity.property_access_grants WHERE property_id = $1',
            [home.propertyId],
          ),
        )
      ).rows.map((row) => row.id);

    test('a decision that stands is kept: nothing is written, and a person can decide anew', async () => {
      const home = await ownedHousehold();
      const first = valueOf(await byStaff(home)).data.property_access_grant_id;
      valueOf(await revoke(home, first));
      for (let time = 0; time < 2; time += 1) {
        const ran = await bySystem(home);
        expect(valueOf(ran)).toMatchObject({
          outcome: 'unchanged',
          aggregateId: first,
          event: null,
        });
        expect(ran.tables).toEqual([]);
      }
      expect(await homesOf(home)).toEqual([]);
      expect(await rowsOf(home)).toEqual([first]);
      const anew = valueOf(await byStaff(home));
      expect(anew.outcome).toBe('created');
      expect(await homesOf(home)).toEqual([home.propertyId]);
      // the active grant is the one the system then names
      expect(valueOf(await bySystem(home))).toMatchObject({
        outcome: 'unchanged',
        aggregateId: anew.aggregateId,
      });
    });

    test('a home with no decision is granted once; another home and another household are judged alone', async () => {
      const home = await ownedHousehold();
      expect(valueOf(await bySystem(home)).outcome).toBe('created');
      expect(valueOf(await bySystem(home)).outcome).toBe('unchanged');
      const second = randomUUID();
      expect(valueOf(await bySystem(home, second)).outcome).toBe('created');
      expect([...(await homesOf(home))].sort()).toEqual([home.propertyId, second].sort());
      const other = { ...(await ownedHousehold()), propertyId: home.propertyId };
      expect(valueOf(await bySystem(other)).outcome).toBe('created');
      expect(await homesOf(other)).toEqual([home.propertyId]);
    });

    test('two at once grant once', async () => {
      const home = await ownedHousehold();
      const both = await Promise.all([bySystem(home), bySystem(home)]);
      expect(both.map((ran) => valueOf(ran).outcome).sort()).toEqual(['created', 'unchanged']);
      expect(await rowsOf(home)).toHaveLength(1);
    });
  });
});
