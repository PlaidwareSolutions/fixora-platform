import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { apiRoutes } from './routes/index.js';
import { stubApiDomains } from './test-support/domains.js';
import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-SEC-004 over PostgreSQL with the migrated seeds and the real Customer & Identity `Authorizer`
 * after the pipeline (Integration Tests; plan D1).
 *
 * 1. The seed half of the staff-route rule: a permission that staff roles hold and no other role or
 *    household role holds is mounted only under `/manage`, and no `/manage` route's permission is
 *    held by a customer, partner or household role (it would lock that person out). A later
 *    requirement that adds a staff-only permission outside `/manage` fails here.
 * 2. A real `platform_admin` is refused on a staff route without a second factor and with an old
 *    session, and reaches the route with both; a homeowner's one-factor 29-day session still reads
 *    its own context and creates its household (AC-06 over the real authoriser).
 */
const ROUTES = apiRoutes(
  { service_name: 'fixora-api', service_version: 'staff-routes', environment: 'development' },
  { checks: [], checkTimeoutMs: 100, draining: () => false },
  stubApiDomains(),
);
const MANAGE = '/api/v1/manage/';

const hours = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString();
const SESSIONS = {
  'one-factor': {
    authenticatedAt: hours(0),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: hours(0),
  },
  'too-old': {
    authenticatedAt: hours(0),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: hours(9),
  },
  'homeowner-29-days': {
    authenticatedAt: hours(29 * 24),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: hours(29 * 24),
  },
} as const;

describe('FIX-SEC-004 staff routes against the seeds and the real authoriser', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let admin: Principal;
  let homeowner: Principal;

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    a().authorizer.useReal();
    const staff = await activeUser(a());
    admin = staff.principal;
    const [role] = await a().admin.rows<{ id: string }>(
      "SELECT id FROM identity.roles WHERE key = 'platform_admin' AND kind = 'staff'",
    );
    if (role === undefined) throw new Error('no platform_admin role');
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id",
      [staff.userId, role.id],
    );
    homeowner = (await activeUser(a())).principal;
  });

  afterAll(async () => {
    await api?.close();
  });

  test('a permission only staff roles hold is mounted only under /manage, and the reverse', async () => {
    const holders = await a().admin.rows<{
      key: string;
      staff: boolean;
      other: boolean;
      household: boolean;
    }>(
      `SELECT p.key,
              EXISTS (SELECT 1 FROM identity.role_permissions rp JOIN identity.roles r ON r.id = rp.role_id
                      WHERE rp.permission_id = p.id AND r.kind = 'staff') AS staff,
              EXISTS (SELECT 1 FROM identity.role_permissions rp JOIN identity.roles r ON r.id = rp.role_id
                      WHERE rp.permission_id = p.id AND r.kind <> 'staff') AS other,
              EXISTS (SELECT 1 FROM identity.household_role_permissions h
                      WHERE h.permission_id = p.id) AS household
         FROM identity.permissions p`,
    );
    const staffOnly = new Set(
      holders.filter((row) => row.staff && !row.other && !row.household).map((row) => row.key),
    );
    const nonStaff = new Set(
      holders.filter((row) => row.other || row.household).map((row) => row.key),
    );
    expect(staffOnly.size).toBeGreaterThan(20);
    for (const route of ROUTES) {
      const key = route.access?.permission.key;
      if (key === undefined) continue;
      if (staffOnly.has(key)) {
        expect(route.path.startsWith(MANAGE), `${route.operationId} (${key})`).toBe(true);
      }
      if (route.path.startsWith(MANAGE)) {
        expect(nonStaff.has(key), `${route.operationId} (${key}) is held by a non-staff role`).toBe(
          false,
        );
      }
    }
  });

  const queue = (principal: Principal) =>
    a().call({
      operationId: 'listHumanReviewQueue',
      method: 'GET',
      path: '/api/v1/manage/diagnostic-reviews',
      principal,
    });

  test('a platform_admin needs two factors and a young session; with both the real authoriser allows', async () => {
    expect((await queue(sessionAs(admin, 'one-factor'))).code).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    expect((await queue(sessionAs(admin, 'too-old'))).code).toBe('AUTH_SESSION_TOO_OLD');
    const allowed = await queue(admin);
    expect(allowed.status).toBe(200);
  });

  test('a homeowner with two factors is still refused by the authoriser (the rules grant nothing)', async () => {
    expect((await queue(homeowner)).code).toBe('AUTH_FORBIDDEN');
  });

  test('a homeowner one-factor 29-day session still uses the homeowner routes (AC-06)', async () => {
    const old = sessionAs(homeowner, 'homeowner-29-days');
    const me = await a().call({
      operationId: 'getCurrentUserContext',
      method: 'GET',
      path: '/api/v1/me',
      principal: old,
    });
    expect(me.status).toBe(200);
    const created = await a().call({
      operationId: 'createHousehold',
      method: 'POST',
      path: '/api/v1/households',
      principal: old,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
  });

  test('H-S1: a platform_admin on a key the homeowner also holds needs the staff factors and age, on a homeowner route', async () => {
    const owner = await activeUser(a());
    const created = await a().call({
      operationId: 'createHousehold',
      method: 'POST',
      path: '/api/v1/households',
      principal: sessionAs(owner.principal, 'homeowner-29-days'),
    });
    expect(created.status).toBe(201);
    const householdId = (created.body as { data: { household_id: string } }).data.household_id;
    const grant = async (): Promise<string> => {
      const granted = await a().call({
        operationId: 'grantPropertyAccess',
        method: 'POST',
        path: '/api/v1/manage/property-access-grants',
        principal: admin,
        body: {
          property_id: randomUUID(),
          grantee_type: 'household',
          grantee_id: householdId,
        },
      });
      expect(granted.status, JSON.stringify(granted.body)).toBe(201);
      return (granted.body as { data: { property_access_grant_id: string } }).data
        .property_access_grant_id;
    };
    const revoke = (principal: Principal, grantId: string) =>
      a().call({
        operationId: 'revokePropertyAccess',
        method: 'POST',
        path: `/api/v1/property-access-grants/${grantId}/revoke`,
        principal,
      });
    const grantId = await grant();
    // property-access.revoke is a homeowner-route key the staff role shares: never withheld now,
    // and never single-factor
    expect((await revoke(sessionAs(admin, 'one-factor'), grantId)).code).toBe(
      'AUTH_MULTI_FACTOR_REQUIRED',
    );
    expect((await revoke(sessionAs(admin, 'too-old'), grantId)).code).toBe('AUTH_SESSION_TOO_OLD');
    const revoked = await revoke(admin, grantId);
    expect([revoked.status, (revoked.body as { data: { state: string } }).data.state]).toEqual([
      200,
      'revoked',
    ]);
    // the household owner revokes with one factor and a 29-day session: no staff rule lands on it
    const second = await grant();
    const byOwner = await revoke(sessionAs(owner.principal, 'homeowner-29-days'), second);
    expect(byOwner.status, JSON.stringify(byOwner.body)).toBe(200);
    // /me/permissions lists the key again (the withholding is retired)
    const listed = await a().call({
      operationId: 'getPermissions',
      method: 'GET',
      path: '/api/v1/me/permissions',
      principal: admin,
    });
    expect((listed.body as { data: { permissions: string[] } }).data.permissions).toContain(
      'property-access.revoke',
    );
  });

  const makeHousehold = async (principal: Principal): Promise<string> => {
    const created = await a().call({
      operationId: 'createHousehold',
      method: 'POST',
      path: '/api/v1/households',
      principal,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return (created.body as { data: { household_id: string } }).data.household_id;
  };
  const grantTo = (principal: Principal, householdId: string, propertyId: string) =>
    a().call({
      operationId: 'grantPropertyAccess',
      method: 'POST',
      path: '/api/v1/manage/property-access-grants',
      principal,
      body: { property_id: propertyId, grantee_type: 'household', grantee_id: householdId },
    });
  const grantRows = (propertyId: string) =>
    a().admin.rows<{ id: string }>(
      'SELECT id FROM identity.property_access_grants WHERE property_id = $1',
      [propertyId],
    );
  const revokeBy = (principal: Principal, grantId: string) =>
    a().call({
      operationId: 'revokePropertyAccess',
      method: 'POST',
      path: `/api/v1/property-access-grants/${grantId}/revoke`,
      principal,
    });

  test('H-S1 review M-1: a staff member cannot grant themselves their own household access (the reviewer chain), and unrelated grants still work', async () => {
    const victim = await activeUser(a());
    const victimHousehold = await makeHousehold(victim.principal);
    const victimProperty = randomUUID();
    const victimGrant = await grantTo(admin, victimHousehold, victimProperty);
    expect(victimGrant.status).toBe(201);
    const victimGrantId = (victimGrant.body as { data: { property_access_grant_id: string } }).data
      .property_access_grant_id;
    // 1. the one-factor staff session is refused on the victim's property
    const weak = sessionAs(admin, 'one-factor');
    expect((await revokeBy(weak, victimGrantId)).code).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    // 2. the staff member makes their own household (a homeowner act)
    const ownHousehold = await makeHousehold(weak);
    // 3. the strong session grants the victim's property to that household: refused, nothing written
    const before = (await grantRows(victimProperty)).length;
    const bootstrap = await grantTo(admin, ownHousehold, victimProperty);
    expect([bootstrap.status, bootstrap.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect((await grantRows(victimProperty)).length).toBe(before);
    // 4. the one-factor session is still refused on the victim's property
    expect((await revokeBy(weak, victimGrantId)).code).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    // an unrelated household still receives a grant
    const other = await activeUser(a());
    const otherHousehold = await makeHousehold(other.principal);
    expect((await grantTo(admin, otherHousehold, victimProperty)).status).toBe(201);
  });

  test('H-S1 review M-1: the refusal keys on the actor, not on the household: another staff member grants to a household the first one belongs to', async () => {
    const [role] = await a().admin.rows<{ id: string }>(
      "SELECT id FROM identity.roles WHERE key = 'platform_admin' AND kind = 'staff'",
    );
    const second = await activeUser(a());
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id",
      [second.userId, role?.id ?? ''],
    );
    const household = await makeHousehold(admin);
    expect((await grantTo(second.principal, household, randomUUID())).status).toBe(201);
    expect((await grantTo(admin, household, randomUUID())).code).toBe('AUTH_FORBIDDEN');
  });

  test('H-S1 review n-3: a new staff role is covered by the rule with no code change', async () => {
    const roleKey = `zz_support_agent_${randomUUID().slice(0, 6)}`;
    const [role] = await a().admin.rows<{ id: string }>(
      "INSERT INTO identity.roles (key, kind, scope_type) VALUES ($1, 'staff', 'platform') RETURNING id",
      [roleKey],
    );
    await a().admin.rows(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT $1, id FROM identity.permissions WHERE key = 'property-access.revoke'",
      [role?.id ?? ''],
    );
    const agent = await activeUser(a());
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id",
      [agent.userId, role?.id ?? ''],
    );
    const victim = await activeUser(a());
    const household = await makeHousehold(victim.principal);
    const mint = async (): Promise<string> =>
      (
        (await grantTo(admin, household, randomUUID())).body as {
          data: { property_access_grant_id: string };
        }
      ).data.property_access_grant_id;
    expect((await revokeBy(sessionAs(agent.principal, 'one-factor'), await mint())).code).toBe(
      'AUTH_MULTI_FACTOR_REQUIRED',
    );
    expect((await revokeBy(sessionAs(agent.principal, 'too-old'), await mint())).code).toBe(
      'AUTH_SESSION_TOO_OLD',
    );
    expect((await revokeBy(agent.principal, await mint())).status).toBe(200);
  });
});
