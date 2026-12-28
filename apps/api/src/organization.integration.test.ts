import { randomUUID } from 'node:crypto';

import { AppError } from '@fixora/platform-errors';
import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-ID-007 through the real pipeline and the real PostgreSQL (the real Customer & Identity
 * authoriser over current data, the Supply facade on the decision pool): the API journey of the
 * requirement (invite, copy the link, accept, act inside the company, be refused in another, be
 * removed), AC-02 (a failed or empty Supply confirmation denies), AC-05 (the link is returned once
 * and the idempotency record holds no secret), AC-06 (the lifetime unset fails closed), AC-07 (one
 * refusal for every bad link) and AC-13 (the secret is in no stored row, log line or later answer).
 * The lifetime below is a test-only fixture: OD-W3-08 has no value in code.
 */

const TEST_LIFETIME_MS = 3_600_000;
const current = new Date('2026-11-10T09:00:00.000Z');

interface Account {
  readonly principal: Principal;
  readonly userId: string;
  readonly version: number;
}

/** The address the invitations of this suite are for, unless a test names another. */
const INVITED = 'invited.person@example.test';

describe('FIX-ID-007 organization routes through the API (lifetime unset)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  beforeAll(async () => {
    api = await startIdentityApi();
  });
  afterAll(async () => {
    await api?.close();
  });

  test('AC-06: with no lifetime configured, creating an invitation fails closed with its stable code and stores nothing', async () => {
    a().authorizer.useReal();
    const staff = await activeUser(a());
    await a().database.transaction((tx) =>
      tx.query(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin'",
        [staff.userId],
      ),
    );
    const organizationId = randomUUID();
    await a().database.transaction((tx) =>
      tx.query("INSERT INTO supply.contractors (id, legal_name) VALUES ($1, 'Fixture LLC')", [
        organizationId,
      ]),
    );
    const before = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM identity.organization_invitations',
    );
    const refused = await a().call({
      operationId: 'inviteToOrganization',
      method: 'POST',
      path: `/api/v1/organizations/${organizationId}/invitations`,
      principal: staff.principal,
      body: { role_keys: ['contractor_admin'], invited_email: INVITED },
    });
    expect([refused.status, refused.code]).toEqual([
      422,
      'IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE',
    ]);
    expect(
      await a().admin.rows<{ n: string }>(
        'SELECT count(*)::text AS n FROM identity.organization_invitations',
      ),
    ).toEqual(before);
  });
});

describe('FIX-ID-007 organization routes through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  beforeAll(async () => {
    api = await startIdentityApi({
      organizationInvitationLifetimeMs: TEST_LIFETIME_MS,
      clock: () => current,
      // a sign-in whose email the provider reports verified (the invitee-registers-on-the-page test)
      sessions: {
        'email-verified': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code'],
          emailVerified: true,
          verifiedEmail: INVITED,
          sessionStartedAt: new Date().toISOString(),
        },
        // somebody else, and somebody for whom the provider names no address
        'other-address': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code'],
          emailVerified: true,
          verifiedEmail: 'somebody.else@example.test',
        },
        'no-address': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code'],
          emailVerified: true,
        },
        // signed in 20 minutes ago, with both factors
        'twenty-minutes': {
          authenticatedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
          factors: ['email_code', 'totp'],
          emailVerified: false,
          sessionStartedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
        },
      },
    });
    a().authorizer.useReal();
  });
  afterAll(async () => {
    await api?.close();
  });

  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => a().database.transaction(async (tx) => [...(await tx.query<Row>(text, params)).rows]);

  const newOrganization = async (): Promise<string> => {
    const id = randomUUID();
    await sql("INSERT INTO supply.contractors (id, legal_name) VALUES ($1, 'Fixture LLC')", [id]);
    return id;
  };
  const platformAdmin = async (): Promise<Account> => {
    const staff = await activeUser(a());
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin'",
      [staff.userId],
    );
    return staff;
  };
  const invite = (
    who: Account,
    organizationId: string,
    roleKeys: string[],
    key?: string,
    invitedEmail = INVITED,
  ): Promise<CallResult> =>
    a().call({
      operationId: 'inviteToOrganization',
      method: 'POST',
      path: `/api/v1/organizations/${organizationId}/invitations`,
      principal: who.principal,
      body: { role_keys: roleKeys, invited_email: invitedEmail },
      ...(key === undefined ? {} : { key }),
    });
  const tokenOf = (created: CallResult): string => {
    const link = created.data.acceptance_link as string;
    expect(link.startsWith('/organization-invitations/accept#token=')).toBe(true);
    return link.slice(link.indexOf('#token=') + '#token='.length);
  };
  /** Accepts, signed in with the invited address, or in the named way. */
  const accept = (
    who: Account,
    token: unknown,
    key?: string,
    session = 'email-verified',
  ): Promise<CallResult> =>
    a().call({
      operationId: 'acceptOrganizationInvitation',
      method: 'POST',
      path: '/api/v1/organization-invitations/accept',
      principal: sessionAs(who.principal, session),
      body: { token },
      ...(key === undefined ? {} : { key }),
    });
  const members = (who: Account, organizationId: string): Promise<CallResult> =>
    a().call({
      operationId: 'listOrganizationMembers',
      method: 'GET',
      path: `/api/v1/organizations/${organizationId}/members`,
      principal: who.principal,
    });

  /** An organization with its administrator, joined through the whole link journey. */
  const company = async () => {
    const organizationId = await newOrganization();
    const staff = await platformAdmin();
    const administrator = await activeUser(a());
    const created = await invite(staff, organizationId, ['contractor_admin']);
    expect(created.status).toBe(201);
    const accepted = await accept(administrator, tokenOf(created));
    expect(accepted.status).toBe(200);
    return { organizationId, staff, administrator, accepted };
  };

  test('FIX-CON-004 G-4: an unregistered invitee is refused, registers, and the same acceptance with the SAME idempotency key joins', async () => {
    const mine = await company();
    const created = await invite(mine.administrator, mine.organizationId, ['technician']);
    expect(created.status).toBe(201);
    const token = tokenOf(created);
    // a verified, not-yet-registered principal (the technician app's "register on the page" path)
    const invitee = a().principal();
    const person = invitee;
    const key = randomUUID();
    const asPerson: Account = { principal: person, userId: '', version: 0 };
    const idempotencyRows = () =>
      sql<{ n: string }>('SELECT count(*)::text AS n FROM platform.idempotency_records');

    const before = await idempotencyRows();
    const refused = await accept(asPerson, token, key);
    expect([refused.status, refused.code]).toEqual([403, 'API_ACTOR_NOT_REGISTERED']);
    // the refusal came before any idempotency record: nothing was stored under the key
    expect(await idempotencyRows()).toEqual(before);

    const registered = await a().call({
      operationId: 'registerUser',
      method: 'POST',
      path: '/api/v1/registrations',
      principal: sessionAs(person, 'email-verified'),
    });
    expect(registered.status).toBe(201);
    const userId = registered.data.user_id as string;
    expect(registered.data.account_status).toBe('PENDING_VERIFICATION');

    // the same acceptance, the same key: the per-request verification makes the account ACTIVE
    // first, then the invitation binds the partner role
    const joined = await accept(asPerson, token, key);
    expect([joined.status, joined.code]).toEqual([200, undefined]);
    expect(joined.data).toMatchObject({ role_keys: ['technician'], status: 'ACCEPTED' });
    expect(
      await sql<{ status: string }>('SELECT status FROM identity.users WHERE id = $1', [userId]),
    ).toEqual([{ status: 'ACTIVE' }]);
    const list = await members(mine.administrator, mine.organizationId);
    expect(
      (list.data.members as { user_id: string; role_keys: string[] }[])
        .filter((m) => m.user_id === userId)
        .map((m) => [m.user_id, m.role_keys]),
    ).toEqual([[userId, ['technician']]]);
    // and the key now replays that one result, not a second membership
    const replay = await accept(asPerson, token, key);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
  });

  test('G-OPSW-007-6: inviting an administrator needs a sign-in within 15 minutes, for staff and for the company; a technician does not', async () => {
    const mine = await company();
    const stored = async () =>
      (
        await sql<{ n: string }>(
          `SELECT (SELECT count(*) FROM identity.organization_invitations)
                + (SELECT count(*) FROM platform.idempotency_records) AS n`,
        )
      )[0]?.n;
    for (const who of [mine.staff, mine.administrator]) {
      const earlier: Account = { ...who, principal: sessionAs(who.principal, 'twenty-minutes') };
      const before = await stored();
      for (const roles of [['contractor_admin'], ['technician', 'contractor_admin']]) {
        // the same answer for a company nobody knows: nothing was looked at
        for (const organizationId of [mine.organizationId, randomUUID()]) {
          const refused = await invite(earlier, organizationId, roles);
          expect([refused.status, refused.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
        }
      }
      expect(await stored()).toEqual(before);
      expect((await invite(earlier, mine.organizationId, ['technician'])).status).toBe(201);
      // signed in again, the same key goes through, and its stored answer is not shown to an old session
      const key = randomUUID();
      expect((await invite(earlier, mine.organizationId, ['contractor_admin'], key)).code).toBe(
        'AUTH_RECENT_SIGN_IN_REQUIRED',
      );
      expect((await invite(who, mine.organizationId, ['contractor_admin'], key)).status).toBe(201);
      expect((await invite(earlier, mine.organizationId, ['contractor_admin'], key)).code).toBe(
        'AUTH_RECENT_SIGN_IN_REQUIRED',
      );
    }
  });

  test('the journey: invite, copy the link, accept, act inside the company, be refused in another, be removed', async () => {
    const mine = await company();
    const other = await company();
    // the administrator acts inside the company and is refused in another (AC-03)
    expect((await members(mine.administrator, mine.organizationId)).status).toBe(200);
    const refusedElsewhere = await members(mine.administrator, other.organizationId);
    expect([refusedElsewhere.status, refusedElsewhere.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    // an organization Supply does not know answers exactly like one the caller does not belong to
    const unknown = await members(mine.administrator, randomUUID());
    expect([unknown.status, unknown.body.error]).toEqual([
      refusedElsewhere.status,
      refusedElsewhere.body.error,
    ]);
    // the administrator invites a technician, who joins
    const technician = await activeUser(a());
    const created = await invite(mine.administrator, mine.organizationId, ['technician']);
    expect(created.status).toBe(201);
    expect(created.data).toMatchObject({
      organization_id: mine.organizationId,
      role_keys: ['technician'],
      status: 'SENT',
    });
    const joined = await accept(technician, tokenOf(created));
    expect(joined.status).toBe(200);
    expect(joined.data).toMatchObject({ role_keys: ['technician'], status: 'ACCEPTED' });
    const list = await members(mine.administrator, mine.organizationId);
    expect(
      (list.data.members as { user_id: string; role_keys: string[] }[]).map((m) => [
        m.user_id,
        m.role_keys,
      ]),
    ).toEqual([
      [mine.administrator.userId, ['contractor_admin']],
      [technician.userId, ['technician']],
    ]);
    // a technician cannot invite or list members
    expect((await invite(technician, mine.organizationId, ['technician'])).code).toBe(
      'AUTH_FORBIDDEN',
    );
    expect((await members(technician, mine.organizationId)).code).toBe('AUTH_FORBIDDEN');
    // the person sees their own membership
    const own = await a().call({
      operationId: 'getOrganizationMemberships',
      method: 'GET',
      path: '/api/v1/me/organization-memberships',
      principal: technician.principal,
    });
    expect(own.data.memberships).toEqual([
      expect.objectContaining({ organization_id: mine.organizationId, role_keys: ['technician'] }),
    ]);
    // the administrator of another company cannot remove this member (404 in their own company)
    const membershipId = joined.data.organization_membership_id as string;
    const foreign = await a().call({
      operationId: 'removeOrganizationMember',
      method: 'POST',
      path: `/api/v1/organizations/${other.organizationId}/members/${membershipId}/remove`,
      principal: other.administrator.principal,
      body: {},
    });
    expect([foreign.status, foreign.code]).toEqual([404, 'IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND']);
    // removed by their own administrator, the technician has nothing on the next request
    await sql(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p WHERE r.key = 'technician' AND p.key = 'organization-member.list' ON CONFLICT DO NOTHING",
    );
    expect((await members(technician, mine.organizationId)).status).toBe(200);
    const removed = await a().call({
      operationId: 'removeOrganizationMember',
      method: 'POST',
      path: `/api/v1/organizations/${mine.organizationId}/members/${membershipId}/remove`,
      principal: mine.administrator.principal,
      body: { reason: 'Left the company' },
    });
    expect(removed.status).toBe(200);
    expect(removed.data).toMatchObject({ state: 'ended', revoked_role_keys: ['technician'] });
    expect((await members(technician, mine.organizationId)).code).toBe('AUTH_FORBIDDEN');
    await sql(
      "DELETE FROM identity.role_permissions WHERE role_id = (SELECT id FROM identity.roles WHERE key = 'technician') AND permission_id = (SELECT id FROM identity.permissions WHERE key = 'organization-member.list')",
    );
    // the last administrator cannot be removed
    const adminMembership = mine.accepted.data.organization_membership_id as string;
    const lastAdmin = await a().call({
      operationId: 'removeOrganizationMember',
      method: 'POST',
      path: `/api/v1/organizations/${mine.organizationId}/members/${adminMembership}/remove`,
      principal: mine.staff.principal,
      body: {},
    });
    expect([lastAdmin.status, lastAdmin.code]).toEqual([
      409,
      'IDENTITY_ORGANIZATION_ADMIN_REQUIRED',
    ]);
  });

  const changeRoles = (
    who: Account,
    organizationId: string,
    membershipId: string,
    body: Record<string, unknown>,
    key?: string,
  ): Promise<CallResult> =>
    a().call({
      operationId: 'changeOrganizationMemberRoles',
      method: 'POST',
      path: `/api/v1/organizations/${organizationId}/members/${membershipId}/roles`,
      principal: who.principal,
      body,
      ...(key === undefined ? {} : { key }),
    });

  test('G-OPSW-007-8: making a member an administrator needs a sign-in within 15 minutes; making one a technician does not', async () => {
    const mine = await company();
    const technician = await activeUser(a());
    const joined = await accept(
      technician,
      tokenOf(await invite(mine.administrator, mine.organizationId, ['technician'])),
    );
    const membershipId = joined.data.organization_membership_id as string;
    const promotion = { role_keys: ['technician', 'contractor_admin'] };
    const refusal = [401, 'AUTH_RECENT_SIGN_IN_REQUIRED'];
    for (const who of [mine.staff, mine.administrator]) {
      const earlier: Account = { ...who, principal: sessionAs(who.principal, 'twenty-minutes') };
      // the same answer for a company or a member nobody knows: nothing was looked at
      for (const [organizationId, member] of [
        [mine.organizationId, membershipId],
        [mine.organizationId, randomUUID()],
        [randomUUID(), membershipId],
      ] as const) {
        const refused = await changeRoles(earlier, organizationId, member, promotion);
        expect([refused.status, refused.code]).toEqual(refusal);
      }
      expect((await members(technician, mine.organizationId)).code).toBe('AUTH_FORBIDDEN');
      // signed in again, the same request goes through; its stored answer is not for an old session
      const key = randomUUID();
      await changeRoles(earlier, mine.organizationId, membershipId, promotion, key);
      const made = await changeRoles(who, mine.organizationId, membershipId, promotion, key);
      expect(made.data).toMatchObject({ granted_role_keys: ['contractor_admin'] });
      expect((await members(technician, mine.organizationId)).status).toBe(200);
      const again = await changeRoles(earlier, mine.organizationId, membershipId, promotion, key);
      expect([again.status, again.code]).toEqual(refusal);
      // the older session may still take the role away
      const back = await changeRoles(earlier, mine.organizationId, membershipId, {
        role_keys: ['technician'],
      });
      expect([back.status, back.data.revoked_role_keys]).toEqual([200, ['contractor_admin']]);
    }
  });

  test('FIX-CON-011: an administrator changes a member role and it applies on the very next request; a technician and another company are refused', async () => {
    const mine = await company();
    const other = await company();
    const technician = await activeUser(a());
    const created = await invite(mine.administrator, mine.organizationId, ['technician']);
    const joined = await accept(technician, tokenOf(created));
    const membershipId = joined.data.organization_membership_id as string;
    // a technician holds no administrator key: refused, and cannot promote themselves
    expect((await members(technician, mine.organizationId)).code).toBe('AUTH_FORBIDDEN');
    const selfPromote = await changeRoles(technician, mine.organizationId, membershipId, {
      role_keys: ['contractor_admin'],
    });
    expect([selfPromote.status, selfPromote.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    // the administrator of another company is refused in this one (403), never allowed by role alone
    const foreign = await changeRoles(other.administrator, mine.organizationId, membershipId, {
      role_keys: ['contractor_admin'],
    });
    expect([foreign.status, foreign.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    // and cannot reach it through its own company either: the membership is not its own (404)
    const wrongCompany = await changeRoles(
      other.administrator,
      other.organizationId,
      membershipId,
      {
        role_keys: ['contractor_admin'],
      },
    );
    expect([wrongCompany.status, wrongCompany.code]).toEqual([
      404,
      'IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND',
    ]);
    // the promotion takes effect on the next request
    const key = `key-${randomUUID()}`;
    const promoted = await changeRoles(
      mine.administrator,
      mine.organizationId,
      membershipId,
      { role_keys: ['contractor_admin'], reason: 'Runs the office' },
      key,
    );
    expect(promoted.status).toBe(200);
    expect(promoted.data).toMatchObject({
      role_keys: ['contractor_admin'],
      granted_role_keys: ['contractor_admin'],
      revoked_role_keys: ['technician'],
    });
    expect((await members(technician, mine.organizationId)).status).toBe(200);
    // a replay with the same key answers the same, once
    const replay = await changeRoles(
      mine.administrator,
      mine.organizationId,
      membershipId,
      { role_keys: ['contractor_admin'], reason: 'Runs the office' },
      key,
    );
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.data).toEqual(promoted.data);
    // several administrators exist now: the first steps down and loses access on the next request
    const firstMembership = mine.accepted.data.organization_membership_id as string;
    const stepDown = await changeRoles(technician, mine.organizationId, firstMembership, {
      role_keys: ['technician'],
    });
    expect(stepDown.status).toBe(200);
    expect((await members(mine.administrator, mine.organizationId)).code).toBe('AUTH_FORBIDDEN');
    // the one who remains is the last administrator: not demotable (409), not removable (409)
    const last = await changeRoles(technician, mine.organizationId, membershipId, {
      role_keys: ['technician'],
    });
    expect([last.status, last.code]).toEqual([409, 'IDENTITY_ORGANIZATION_ADMIN_REQUIRED']);
    expect((await members(technician, mine.organizationId)).status).toBe(200);
    // platform staff may repair a company, and the same refusal protects its last administrator
    const byStaff = await changeRoles(mine.staff, mine.organizationId, membershipId, {
      role_keys: ['technician'],
    });
    expect([byStaff.status, byStaff.code]).toEqual([409, 'IDENTITY_ORGANIZATION_ADMIN_REQUIRED']);
    // bad bodies and unknown roles are stable refusals
    expect(
      (await changeRoles(technician, mine.organizationId, membershipId, { role_keys: [] })).code,
    ).toBe('IDENTITY_REQUEST_INVALID');
    expect(
      (await changeRoles(technician, mine.organizationId, membershipId, { role_keys: ['nope'] }))
        .code,
    ).toBe('IDENTITY_ROLE_NOT_FOUND');
    expect(
      (
        await changeRoles(technician, mine.organizationId, membershipId, {
          role_keys: ['homeowner'],
        })
      ).code,
    ).toBe('IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
    // an organization Supply does not know answers like one the caller does not belong to
    const unknownOrg = await changeRoles(technician, randomUUID(), membershipId, {
      role_keys: ['technician'],
    });
    expect([unknownOrg.status, unknownOrg.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });

  test('FIX-CON-011: platform staff change a member role (200) and the audit actor is the staff user', async () => {
    const mine = await company();
    const technician = await activeUser(a());
    const joined = await accept(
      technician,
      tokenOf(await invite(mine.administrator, mine.organizationId, ['technician'])),
    );
    const membershipId = joined.data.organization_membership_id as string;
    const changed = await changeRoles(mine.staff, mine.organizationId, membershipId, {
      role_keys: ['contractor_admin'],
      reason: 'Staff repair',
    });
    expect(changed.status).toBe(200);
    expect(changed.data).toMatchObject({
      role_keys: ['contractor_admin'],
      granted_role_keys: ['contractor_admin'],
      revoked_role_keys: ['technician'],
    });
    const rows = await a().admin.rows<{ actor_id: string; action: string }>(
      "SELECT actor_id, action FROM platform.audit_events WHERE resource_type = 'role_assignment' AND reason = 'Staff repair'",
    );
    expect(rows.map((row) => row.action).sort()).toEqual([
      'identity.role_assignment.assign',
      'identity.role_assignment.revoke',
    ]);
    expect(rows.every((row) => row.actor_id === mine.staff.userId)).toBe(true);
  });

  test('AC-05, AC-13: the link is returned once; the idempotency record, the audit trail, the events and the log hold no secret', async () => {
    const organizationId = await newOrganization();
    const staff = await platformAdmin();
    a().sink.clear();
    const key = `key-${randomUUID()}`;
    const first = await invite(staff, organizationId, ['contractor_admin'], key);
    expect(first.status).toBe(201);
    const token = tokenOf(first);
    // a replay with the same key answers the same invitation and no second link
    const replay = await invite(staff, organizationId, ['contractor_admin'], key);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.status).toBe(201);
    expect('acceptance_link' in replay.data).toBe(false);
    expect(replay.data.organization_invitation_id).toBe(first.data.organization_invitation_id);
    expect(
      await sql(
        'SELECT count(*)::text AS n FROM identity.organization_invitations WHERE organization_id = $1',
        [organizationId],
      ),
    ).toEqual([{ n: '1' }]);
    // accept (with a key), replay the acceptance, and also fail a few attempts
    const person = await activeUser(a());
    const acceptKey = `key-${randomUUID()}`;
    expect((await accept(person, token, acceptKey)).status).toBe(200);
    const acceptReplay = await accept(person, token, acceptKey);
    expect(acceptReplay.headers.get('idempotency-replayed')).toBe('true');
    expect((await accept(await activeUser(a()), token)).code).toBe('IDENTITY_INVITATION_NOT_VALID');
    expect((await accept(await activeUser(a()), 'x'.repeat(43))).code).toBe(
      'IDENTITY_INVITATION_NOT_VALID',
    );
    // the secret is in no stored row (platform tables included) and no log line
    const stored = (
      await Promise.all([
        a().admin.rows('SELECT to_jsonb(r)::text AS t FROM platform.idempotency_records r'),
        a().admin.rows('SELECT to_jsonb(r)::text AS t FROM platform.audit_events r'),
        a().admin.rows('SELECT to_jsonb(r)::text AS t FROM platform.outbox_events r'),
        a().admin.rows('SELECT to_jsonb(r)::text AS t FROM identity.organization_invitations r'),
        a().admin.rows('SELECT to_jsonb(r)::text AS t FROM identity.organization_memberships r'),
        a().admin.rows('SELECT to_jsonb(r)::text AS t FROM identity.role_assignments r'),
      ])
    )
      .flat()
      .map((row) => (row as { t: string }).t)
      .join('\n');
    expect(stored).not.toContain(token);
    const logged = a()
      .sink.records.map((record) => JSON.stringify(record))
      .join('\n');
    expect(logged).not.toContain(token);
    expect(logged).not.toContain('token=');
    // nor the address the invitation is for
    expect(stored + logged).not.toContain('invited.person');
    expect(JSON.stringify([first.body, replay.body, acceptReplay.body])).not.toContain(
      'invited.person',
    );
    // later answers (the replay, the refusals) never carry it either
    expect(JSON.stringify([replay.body, acceptReplay.body])).not.toContain(token);
  });

  test('the invited address leaves no trace in the stored request: the same key with another address answers the first invitation, without a link', async () => {
    const organizationId = await newOrganization();
    const staff = await platformAdmin();
    const key = `key-${randomUUID()}`;
    const otherKey = `key-${randomUUID()}`;
    const first = await invite(staff, organizationId, ['contractor_admin'], key);
    const second = await invite(
      staff,
      organizationId,
      ['contractor_admin'],
      key,
      'typed.wrong@example.test',
    );
    expect(second.headers.get('idempotency-replayed')).toBe('true');
    expect(second.data.organization_invitation_id).toBe(first.data.organization_invitation_id);
    expect('acceptance_link' in second.data).toBe(false);
    // the same request with another key and another address has the same fingerprint
    await invite(staff, organizationId, ['contractor_admin'], otherKey, 'third@example.test');
    const stored = await sql<{ request_hash: string; record: string }>(
      `SELECT request_hash, row_to_json(r)::text AS record FROM platform.idempotency_records r
        WHERE idempotency_key LIKE '%' || $1 OR idempotency_key LIKE '%' || $2`,
      [key, otherKey],
    );
    expect(stored).toHaveLength(2);
    expect(new Set(stored.map((row) => row.request_hash)).size).toBe(1);
    for (const { record } of stored) expect(record).not.toContain('example.test');
    // everything else of the request still counts
    expect((await invite(staff, organizationId, ['technician'], key)).code).toBe(
      'IDEMPOTENCY_KEY_REUSED',
    );
  });

  test('AC-07: a wrong, malformed, used or revoked link is one indistinguishable refusal over HTTP', async () => {
    const organizationId = await newOrganization();
    const staff = await platformAdmin();
    const valid = await invite(staff, organizationId, ['contractor_admin']);
    const used = tokenOf(valid);
    expect((await accept(await activeUser(a()), used)).status).toBe(200);
    const toRevoke = await invite(staff, organizationId, ['technician']);
    const revoke = await a().call({
      operationId: 'revokeOrganizationInvitation',
      method: 'POST',
      path: `/api/v1/organizations/${organizationId}/invitations/${toRevoke.data.organization_invitation_id as string}/revoke`,
      principal: staff.principal,
    });
    expect(revoke.status).toBe(200);
    expect(revoke.data.status).toBe('REVOKED');
    const outsider = await activeUser(a());
    const answers = [];
    for (const token of [used, tokenOf(toRevoke), 'A'.repeat(43), 'short', 12, null]) {
      const refused = await accept(outsider, token);
      answers.push([refused.status, refused.body.error]);
    }
    expect(new Set(answers.map((entry) => JSON.stringify(entry))).size).toBe(1);
    expect(answers[0]?.[0]).toBe(422);
    // OD-SEC-H-S1-01: the person who issued an invitation gets the same refusal for it, and the
    // link still works for somebody else
    const issued = await invite(staff, organizationId, ['technician']);
    const own = await accept(staff, tokenOf(issued));
    expect([own.status, own.body.error]).toEqual(answers[0]);
    expect((await accept(await activeUser(a()), tokenOf(issued))).status).toBe(200);
    // so is a link for somebody else, and for a person whose address the provider does not name
    const forAnother = await invite(staff, organizationId, ['technician']);
    for (const session of ['other-address', 'no-address']) {
      const refused = await accept(outsider, tokenOf(forAnother), undefined, session);
      expect([refused.status, refused.body.error]).toEqual(answers[0]);
    }
    expect((await accept(await activeUser(a()), tokenOf(forAnother))).status).toBe(200);
    // a link whose organization Supply no longer knows is the same refusal
    const orphanOrg = await newOrganization();
    const orphan = await invite(staff, orphanOrg, ['technician']);
    await sql('DELETE FROM supply.contractors WHERE id = $1', [orphanOrg]);
    const orphaned = await accept(outsider, tokenOf(orphan));
    expect([orphaned.status, orphaned.body.error]).toEqual(answers[0]);
  });

  test('AC-02: a failed Supply confirmation fails the request without a grant and writes nothing; an unknown organization denies', async () => {
    const organizationId = await newOrganization();
    const staff = await platformAdmin();
    const before = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM identity.organization_invitations',
    );
    a().organizations.fail(new AppError(DATABASE_UNAVAILABLE));
    try {
      const down = await invite(staff, organizationId, ['technician']);
      expect([down.status, down.code]).toEqual([503, 'DATABASE_UNAVAILABLE']);
    } finally {
      a().organizations.fail(undefined);
    }
    // an unknown organization is denied even to platform staff (nothing was confirmed)
    const unknown = await invite(staff, randomUUID(), ['technician']);
    expect([unknown.status, unknown.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(
      await sql<{ n: string }>('SELECT count(*)::text AS n FROM identity.organization_invitations'),
    ).toEqual(before);
  });

  test('a suspended administrator is denied on the next request; request bodies with unknown fields are refused', async () => {
    const mine = await company();
    const stricter = await a().call({
      operationId: 'inviteToOrganization',
      method: 'POST',
      path: `/api/v1/organizations/${mine.organizationId}/invitations`,
      principal: mine.staff.principal,
      body: { role_keys: ['technician'], invited_email: INVITED, email: 'someone@example.com' },
    });
    expect([stricter.status, stricter.code]).toEqual([400, 'IDENTITY_REQUEST_INVALID']);
    await sql("UPDATE identity.users SET status = 'SUSPENDED' WHERE id = $1", [
      mine.administrator.userId,
    ]);
    expect((await members(mine.administrator, mine.organizationId)).code).toBe('AUTH_FORBIDDEN');
  });
});
