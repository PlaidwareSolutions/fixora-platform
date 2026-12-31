import { randomUUID } from 'node:crypto';

import {
  type AuthIdentity,
  type AuthorizationRequest,
  type AuthorizationResource,
  type Authorizer,
  authenticatedPrincipal,
  authorize,
  definePermission,
} from '@fixora/platform-auth';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { NOOP_TELEMETRY } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createIdentityAuthorizer } from './authorizer.js';
import { listOrganizationAdministrators } from './organization.js';
import {
  type Harness,
  createHarness,
  userAt,
  valueOf,
} from '../commands/application-integration.test-support.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-007 AC-01, AC-02, AC-03 and AC-11 against a real PostgreSQL: the Authorizer's
 * organization scope (ADR-0012 R8 and the R9 amendment of 2026-11-07, mechanism (a)). Companies A
 * and B each have an administrator and a technician who joined by invitation. The permissions are
 * the four organization keys of migration 0030; no role key is written here except in the SQL that
 * reads the catalog by key. The lifetime is a test-only fixture (OD-W3-08 has no value in code).
 */

const perm = (key: string) =>
  definePermission({ key, owner: 'fix-id-007-test', description: 'A permission under test.' });
const ORG_KEYS = [
  'organization-invitation.create',
  'organization-invitation.revoke',
  'organization-member.list',
  'organization-member.remove',
] as const;

describe('FIX-ID-007 the Authorizer decides inside an organization against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
  let harness: Harness | undefined;
  let authorizer: Authorizer | undefined;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const az = (): Authorizer => {
    if (authorizer === undefined) throw new Error('authorizer not initialised');
    return authorizer;
  };
  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => db().transaction(async (tx) => (await tx.query<Row>(text, params)).rows);

  const decide = async (
    identity: AuthIdentity,
    key: string,
    options: { organizationId?: string; resource?: AuthorizationResource } = {},
  ): Promise<string> => {
    const request: AuthorizationRequest = {
      principal: authenticatedPrincipal(identity),
      permission: perm(key),
      ...(options.organizationId === undefined ? {} : { organizationId: options.organizationId }),
      ...(options.resource === undefined ? {} : { resource: options.resource }),
    };
    return (await az().decide(request)).kind;
  };

  interface Company {
    readonly organizationId: string;
    readonly administrator: Awaited<ReturnType<typeof userAt>>;
    readonly technician: Awaited<ReturnType<typeof userAt>>;
    readonly technicianMembership: string;
  }

  const company = async (): Promise<Company> => {
    const organizationId = randomUUID();
    const operator = await userAt(h(), 'ACTIVE');
    const administrator = await userAt(h(), 'ACTIVE');
    const technician = await userAt(h(), 'ACTIVE');
    const as = (userId: string) => ({ type: 'user' as const, userId });
    const adminInvitation = valueOf(
      await h().run((tx) =>
        h().app.commands.inviteToOrganization(tx, {
          actor: as(operator.userId),
          organizationId,
          body: { role_keys: ['contractor_admin'] },
        }),
      ),
    ).data;
    valueOf(
      await h().run((tx) =>
        h().app.commands.acceptOrganizationInvitation(tx, {
          actor: as(administrator.userId),
          body: { token: adminInvitation.acceptance_secret },
        }),
      ),
    );
    const techInvitation = valueOf(
      await h().run((tx) =>
        h().app.commands.inviteToOrganization(tx, {
          actor: as(administrator.userId),
          organizationId,
          body: { role_keys: ['technician'] },
        }),
      ),
    ).data;
    const accepted = valueOf(
      await h().run((tx) =>
        h().app.commands.acceptOrganizationInvitation(tx, {
          actor: as(technician.userId),
          body: { token: techInvitation.acceptance_secret },
        }),
      ),
    ).data;
    return {
      organizationId,
      administrator,
      technician,
      technicianMembership: accepted.organization_membership_id,
    };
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
    recording = recordTransactionWrites(database);
    harness = createHarness(recording, { organizationInvitationLifetimeMs: 3_600_000 });
    authorizer = createIdentityAuthorizer({ database, telemetry: NOOP_TELEMETRY });
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-01, AC-03: an administrator is allowed the four organization keys in their own company and refused in another; a technician is refused all four', async () => {
    const a = await company();
    const b = await company();
    for (const key of ORG_KEYS) {
      expect(
        await decide(a.administrator.identity, key, { organizationId: a.organizationId }),
        key,
      ).toBe('allow');
      expect(
        await decide(a.administrator.identity, key, { organizationId: b.organizationId }),
        key,
      ).toBe('deny');
      expect(
        await decide(b.administrator.identity, key, { organizationId: a.organizationId }),
        key,
      ).toBe('deny');
      expect(
        await decide(a.technician.identity, key, { organizationId: a.organizationId }),
        key,
      ).toBe('deny');
      // the organization named by a matching resource gives the same answer
      expect(
        await decide(a.administrator.identity, key, {
          organizationId: a.organizationId,
          resource: { type: 'organization', id: a.organizationId },
        }),
      ).toBe('allow');
    }
  });

  test('AC-02: no organization, a malformed one, an unknown one, or a resource naming another organization all deny', async () => {
    const a = await company();
    const b = await company();
    const key = 'organization-member.list';
    expect(await decide(a.administrator.identity, key)).toBe('deny');
    expect(await decide(a.administrator.identity, key, { organizationId: 'not-a-uuid' })).toBe(
      'deny',
    );
    expect(await decide(a.administrator.identity, key, { organizationId: randomUUID() })).toBe(
      'deny',
    );
    expect(
      await decide(a.administrator.identity, key, {
        organizationId: a.organizationId,
        resource: { type: 'organization', id: b.organizationId },
      }),
    ).toBe('deny');
    expect(
      await decide(a.administrator.identity, key, {
        organizationId: a.organizationId,
        resource: { type: 'household', id: a.organizationId },
      }),
    ).toBe('deny');
    // a resource alone, without the organization the route resolved, is never enough
    expect(
      await decide(a.administrator.identity, key, {
        resource: { type: 'organization', id: a.organizationId },
      }),
    ).toBe('deny');
  });

  test('AC-03: a removed member is refused on the next request; a suspended or closed user is denied', async () => {
    const a = await company();
    const key = 'organization-member.list';
    const before = await decide(a.technician.identity, 'organization-membership.list');
    expect(before).toBe('allow'); // the own-list key is held through the homeowner role
    const operator = await userAt(h(), 'ACTIVE');
    // give the technician an administrator-like key by a fixture link, so removal is observable
    await sql(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p WHERE r.key = 'technician' AND p.key = $1",
      [key],
    );
    expect(await decide(a.technician.identity, key, { organizationId: a.organizationId })).toBe(
      'allow',
    );
    valueOf(
      await h().run((tx) =>
        h().app.commands.removeOrganizationMember(tx, {
          actor: { type: 'user', userId: a.administrator.userId },
          organizationId: a.organizationId,
          membershipId: a.technicianMembership,
        }),
      ),
    );
    expect(await decide(a.technician.identity, key, { organizationId: a.organizationId })).toBe(
      'deny',
    );
    await sql(
      "DELETE FROM identity.role_permissions WHERE role_id = (SELECT id FROM identity.roles WHERE key = 'technician') AND permission_id = (SELECT id FROM identity.permissions WHERE key = $1)",
      [key],
    );
    // suspended and closed administrators
    const suspendedAdmin = await company();
    valueOf(
      await h().run((tx) =>
        h().app.commands.suspendUser(tx, {
          actor: { type: 'user', userId: operator.userId },
          userId: suspendedAdmin.administrator.userId,
          body: { expected_version: suspendedAdmin.administrator.version, reason: 'Fixture' },
        }),
      ),
    );
    expect(
      await decide(suspendedAdmin.administrator.identity, 'organization-invitation.create', {
        organizationId: suspendedAdmin.organizationId,
      }),
    ).toBe('deny');
    const closedAdmin = await company();
    valueOf(
      await h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: { type: 'user', userId: closedAdmin.administrator.userId },
          body: { expected_version: closedAdmin.administrator.version },
        }),
      ),
    );
    expect(
      await decide(closedAdmin.administrator.identity, 'organization-invitation.create', {
        organizationId: closedAdmin.organizationId,
      }),
    ).toBe('deny');
  });

  test('platform staff holding the key are allowed on any organization the route confirmed, and denied without one', async () => {
    const a = await company();
    const staff = await userAt(h(), 'ACTIVE');
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin'",
      [staff.userId],
    );
    for (const key of ORG_KEYS) {
      expect(await decide(staff.identity, key, { organizationId: a.organizationId }), key).toBe(
        'allow',
      );
      expect(await decide(staff.identity, key), key).toBe('deny');
    }
    // an ordinary person with no membership
    const stranger = await userAt(h(), 'ACTIVE');
    expect(
      await decide(stranger.identity, 'organization-member.list', {
        organizationId: a.organizationId,
      }),
    ).toBe('deny');
  });

  test('R9: an organization assignment grants nothing for a key without the organization resource type, and a market assignment holds nothing', async () => {
    const a = await company();
    // a key with no resource type, linked (by a fixture) to the administrator role only
    await sql(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p WHERE r.key = 'contractor_admin' AND p.key = 'permission.list'",
    );
    // the administrator also holds the homeowner role, so use a user that holds only the partner role
    const [{ id: onlyAdmin } = { id: '' }] = await sql<{ id: string }>(
      'SELECT m.user_id AS id FROM identity.organization_memberships m WHERE m.organization_id = $1 AND m.user_id = $2',
      [a.organizationId, a.administrator.userId],
    );
    await sql(
      "UPDATE identity.role_assignments SET revoked_at = now() + interval '1 second' WHERE user_id = $1 AND scope_type = 'platform' AND revoked_at IS NULL",
      [onlyAdmin],
    );
    expect(await decide(a.administrator.identity, 'permission.list')).toBe('deny');
    expect(
      await decide(a.administrator.identity, 'permission.list', {
        organizationId: a.organizationId,
      }),
    ).toBe('deny');
    await sql(
      "DELETE FROM identity.role_permissions WHERE role_id = (SELECT id FROM identity.roles WHERE key = 'contractor_admin') AND permission_id = (SELECT id FROM identity.permissions WHERE key = 'permission.list')",
    );
    // a market-scope assignment of a role that holds an organization key still grants nothing
    const stranger = await userAt(h(), 'ACTIVE');
    await sql(
      "INSERT INTO identity.roles (key, kind, scope_type) VALUES ('fixture_market_role', 'staff', 'market')",
    );
    await sql(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p WHERE r.key = 'fixture_market_role' AND p.key = 'organization-member.list'",
    );
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'market', $2 FROM identity.roles WHERE key = 'fixture_market_role'",
      [stranger.userId, a.organizationId],
    );
    expect(
      await decide(stranger.identity, 'organization-member.list', {
        organizationId: a.organizationId,
      }),
    ).toBe('deny');
  });

  test("AC-11: the pipeline primitive passes the route's organization to the Authorizer and a deny is the usual 403", async () => {
    const a = await company();
    const b = await company();
    const permission = perm('organization-member.list');
    const principal = authenticatedPrincipal(a.administrator.identity);
    const action = await authorize(
      { principal, permission, organizationId: a.organizationId },
      { authorizer: az() },
    );
    expect(action.organizationId).toBe(a.organizationId);
    await expect(
      authorize({ principal, permission, organizationId: b.organizationId }, { authorizer: az() }),
    ).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN' });
    await expect(authorize({ principal, permission }, { authorizer: az() })).rejects.toMatchObject({
      code: 'AUTH_FORBIDDEN',
    });
  });

  test('review: an organization id beside a key that is not organization-typed denies, and an organization-scoped role of a non-partner kind grants nothing', async () => {
    const a = await company();
    // permission.list has no resource type and is held through homeowner: allowed alone, denied with an organization id
    expect(await decide(a.administrator.identity, 'permission.list')).toBe('allow');
    expect(
      await decide(a.administrator.identity, 'permission.list', {
        organizationId: a.organizationId,
      }),
    ).toBe('deny');
    // an organization-scoped role of kind staff (a fixture) linked to an organization key: the membership path requires a partner role
    const user = await userAt(h(), 'ACTIVE');
    const as = (userId: string) => ({ type: 'user' as const, userId });
    const invitation = valueOf(
      await h().run((tx) =>
        h().app.commands.inviteToOrganization(tx, {
          actor: as(a.administrator.userId),
          organizationId: a.organizationId,
          body: { role_keys: ['technician'] },
        }),
      ),
    ).data;
    valueOf(
      await h().run((tx) =>
        h().app.commands.acceptOrganizationInvitation(tx, {
          actor: as(user.userId),
          body: { token: invitation.acceptance_secret },
        }),
      ),
    );
    await sql(
      "INSERT INTO identity.roles (key, kind, scope_type) VALUES ('fixture_org_staff', 'staff', 'organization')",
    );
    await sql(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p WHERE r.key = 'fixture_org_staff' AND p.key = 'organization-member.list'",
    );
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = 'fixture_org_staff'",
      [user.userId, a.organizationId],
    );
    expect(
      await decide(user.identity, 'organization-member.list', { organizationId: a.organizationId }),
    ).toBe('deny');
  });

  test('FIX-CON-013 Part 3: who administers a company now: its own active administrators; never a technician, a former or suspended one, or another company', async () => {
    const [a, b] = [await company(), await company()];
    const list = () => listOrganizationAdministrators(db(), a.organizationId);
    expect(await list()).toEqual([a.administrator.userId]);
    expect(await listOrganizationAdministrators(db(), b.organizationId)).toEqual([
      b.administrator.userId,
    ]);
    expect(await listOrganizationAdministrators(db(), randomUUID())).toEqual([]);
    await expect(listOrganizationAdministrators(db(), 'nope')).rejects.toThrow(TypeError);
    const as = (userId: string) => ({ type: 'user' as const, userId });
    const another = async () => {
      const user = await userAt(h(), 'ACTIVE');
      const invitation = valueOf(
        await h().run((tx) =>
          h().app.commands.inviteToOrganization(tx, {
            actor: as(a.administrator.userId),
            organizationId: a.organizationId,
            body: { role_keys: ['contractor_admin'] },
          }),
        ),
      ).data;
      valueOf(
        await h().run((tx) =>
          h().app.commands.acceptOrganizationInvitation(tx, {
            actor: as(user.userId),
            body: { token: invitation.acceptance_secret },
          }),
        ),
      );
      return user.userId;
    };
    const [second, roleTaken, left, suspended] = [
      await another(),
      await another(),
      await another(),
      await another(),
    ];
    expect(await list()).toEqual(
      [a.administrator.userId, second, roleTaken, left, suspended].sort(),
    );
    await sql(
      "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_type = 'organization'",
      [roleTaken],
    );
    const [membership] = await sql<{ id: string }>(
      'SELECT id FROM identity.organization_memberships WHERE user_id = $1',
      [left],
    );
    valueOf(
      await h().run((tx) =>
        h().app.commands.removeOrganizationMember(tx, {
          actor: as(a.administrator.userId),
          organizationId: a.organizationId,
          membershipId: membership?.id ?? '',
          body: {},
        }),
      ),
    );
    const [{ version } = { version: 0 }] = await sql<{ version: number }>(
      'SELECT version FROM identity.users WHERE id = $1',
      [suspended],
    );
    valueOf(
      await h().run((tx) =>
        h().app.commands.suspendUser(tx, {
          actor: as(a.administrator.userId),
          userId: suspended,
          body: { expected_version: version, reason: 'Fixture suspension' },
        }),
      ),
    );
    expect(await list()).toEqual([a.administrator.userId, second].sort());
  });
});
