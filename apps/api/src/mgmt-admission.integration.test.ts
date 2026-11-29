import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  rowCounts,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-MGMT-001 (plan D2 to D4, D10; AC-1a to AC-1c at the server end): the reads the Management
 * access gate sends, exactly as `apps/management/src/lib/load-access.ts` and `recent-sign-in.ts` send
 * them, through the real pipeline, PostgreSQL with the migrated seeds and the real Customer &
 * Identity `Authorizer`. The browser suite of `apps/management` proves the screens against stubs;
 * this suite proves that the server gives the answers those stubs give.
 *
 * 1. `GET /me` admits a `platform_admin` whatever the session (it declares no staff rule), which is
 *    why the gate reads a staff route second.
 * 2. `GET /manage/policies` refuses one factor (`AUTH_MULTI_FACTOR_REQUIRED`), a session past the
 *    staff limit (`AUTH_SESSION_TOO_OLD`) and a homeowner (`AUTH_FORBIDDEN`), and admits a
 *    `platform_admin` with both; it writes nothing.
 * 3. The entry permission is in the administrator's `/me` list and not in the homeowner's.
 * 4. `GET /me/recent-sign-in` answers 200 for a fresh sign-in and `AUTH_RECENT_SIGN_IN_REQUIRED` for
 *    one older than 15 minutes.
 */
const ENTRY = 'policy-version.read';

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const SESSIONS = {
  'one-factor': {
    authenticatedAt: ago(0),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: ago(0),
  },
  'too-old': {
    authenticatedAt: ago(0),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: ago(9 * 60),
  },
  'signed-in-20-minutes-ago': {
    authenticatedAt: ago(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: ago(20),
  },
} as const;

describe('FIX-MGMT-001: the Management gate reads against the real authoriser', () => {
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

  // the three reads, as the client sends them
  const me = (principal: Principal) =>
    a().call({
      operationId: 'getCurrentUserContext',
      method: 'GET',
      path: '/api/v1/me',
      principal,
    });
  const policies = (principal: Principal) =>
    a().call({
      operationId: 'listPolicies',
      method: 'GET',
      path: '/api/v1/manage/policies',
      principal,
    });
  const recent = (principal: Principal) =>
    a().call({
      operationId: 'confirmRecentSignIn',
      method: 'GET',
      path: '/api/v1/me/recent-sign-in',
      principal,
    });
  const permissionsOf = (body: Record<string, unknown>): string[] =>
    (body as { data: { permissions: string[] } }).data.permissions;

  test('D2: in the migrated seed, exactly platform_admin holds the entry key, and no household role does', async () => {
    // read from the database, not the migration text, so a grant written any way (a LIKE pattern,
    // a join, a later migration) is counted
    const roles = await a().admin.rows<{ key: string }>(
      `SELECT DISTINCT r.key FROM identity.role_permissions rp
         JOIN identity.roles r ON r.id = rp.role_id
         JOIN identity.permissions p ON p.id = rp.permission_id
        WHERE p.key = $1 ORDER BY r.key`,
      [ENTRY],
    );
    expect(roles.map((row) => row.key)).toEqual(['platform_admin']);
    const households = await a().admin.rows<{ household_role: string }>(
      `SELECT h.household_role FROM identity.household_role_permissions h
         JOIN identity.permissions p ON p.id = h.permission_id
        WHERE p.key = $1`,
      [ENTRY],
    );
    expect(households).toEqual([]);
  });

  test('read 1: /me lists the entry permission for a platform_admin, even on one factor or an old session', async () => {
    for (const principal of [admin, sessionAs(admin, 'one-factor'), sessionAs(admin, 'too-old')]) {
      const answer = await me(principal);
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      expect(permissionsOf(answer.body)).toContain(ENTRY);
    }
  });

  test('read 1: a homeowner is registered and ACTIVE but does not hold the entry permission', async () => {
    const answer = await me(homeowner);
    expect(answer.status).toBe(200);
    expect((answer.body as { data: { account_status: string } }).data.account_status).toBe(
      'ACTIVE',
    );
    expect(permissionsOf(answer.body)).not.toContain(ENTRY);
  });

  test('read 2 (AC-1b, AC-1c): one factor and an old session are refused with the two staff codes', async () => {
    const oneFactor = await policies(sessionAs(admin, 'one-factor'));
    expect([oneFactor.status, oneFactor.code]).toEqual([401, 'AUTH_MULTI_FACTOR_REQUIRED']);
    const tooOld = await policies(sessionAs(admin, 'too-old'));
    expect([tooOld.status, tooOld.code]).toEqual([401, 'AUTH_SESSION_TOO_OLD']);
  });

  test('read 2 (AC-1a): a homeowner with two factors is refused by the authoriser', async () => {
    const answer = await policies(homeowner);
    expect([answer.status, answer.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });

  test('read 2: a platform_admin with two factors and a young session is admitted, and nothing is written', async () => {
    const before = await rowCounts(a().admin);
    const answer = await policies(admin);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(Array.isArray((answer.body as { data: { policies: unknown } }).data.policies)).toBe(
      true,
    );
    // refusals write nothing either
    await policies(sessionAs(admin, 'one-factor'));
    await policies(homeowner);
    expect(await rowCounts(a().admin)).toEqual(before);
  });

  test('D10: the recent sign-in check answers 200 for a fresh sign-in and the step-up code after 15 minutes', async () => {
    const fresh = await recent(admin);
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
    const stale = await recent(sessionAs(admin, 'signed-in-20-minutes-ago'));
    expect([stale.status, stale.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
  });
});
