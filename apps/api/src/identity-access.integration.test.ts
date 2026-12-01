import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { FakeAuthorizationGrant } from '@fixora/platform-auth/testing';
import { assertSingleDomainWrites } from '@fixora/platform-database/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type CallResult,
  type IdentityApi,
  type Principal,
  SELF_SERVICE_KEYS,
  activeUser,
  grant,
  rowCounts,
  selfGrants,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-ID-002 households, invitations, property access and roles through the real pipeline and the
 * real PostgreSQL: the household routes authorised against the household (D2), the invitation
 * routes failing closed while OD-ID-002-01 and OD-ID-003-01 are open (AC-13, with the concurrent
 * acceptances), the revoke route's resource lookup (an unknown grant is its 404 code), and, under
 * the AC-09 reading authoriser over current data, `AssignRole`'s refusals, a revocation that takes
 * effect on the next request, and an owner of one household unable to revoke another household's
 * grant on the same property (reading R-2).
 */
interface Account {
  readonly principal: Principal;
  readonly userId: string;
  readonly version: number;
}

describe('FIX-ID-002 households, property access and roles through the API', () => {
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

  beforeEach(() => {
    a().authorizer.allow([]);
    a().recording.clearWrites();
  });

  const allow = (...lists: FakeAuthorizationGrant[][]): void => {
    a().authorizer.allow(lists.flat());
  };
  const self = (account: Account): FakeAuthorizationGrant[] =>
    selfGrants(account.principal, account.userId, SELF_SERVICE_KEYS);
  const committedOneDomain = (): void => {
    const writes = a().recording.writes.at(-1);
    expect(writes?.tables).toContain('platform.audit_events');
    if (writes !== undefined) assertSingleDomainWrites(writes, { domain: 'identity' });
  };
  const createHousehold = async (account: Account): Promise<string> => {
    const created = await a().call({
      operationId: 'createHousehold',
      method: 'POST',
      path: '/api/v1/households',
      principal: account.principal,
    });
    expect(created.status).toBe(201);
    return created.data.household_id as string;
  };
  const grantAccess = (
    admin: Account,
    propertyId: string,
    granteeType: 'household' | 'user',
    granteeId: string,
  ): Promise<CallResult> =>
    a().call({
      operationId: 'grantPropertyAccess',
      method: 'POST',
      path: '/api/v1/manage/property-access-grants',
      principal: admin.principal,
      body: { property_id: propertyId, grantee_type: granteeType, grantee_id: granteeId },
    });
  const revokeAccess = (account: Account, grantId: string): Promise<CallResult> =>
    a().call({
      operationId: 'revokePropertyAccess',
      method: 'POST',
      path: `/api/v1/property-access-grants/${grantId}/revoke`,
      principal: account.principal,
    });
  const assign = (admin: Account, userId: string, body: unknown): Promise<CallResult> =>
    a().call({
      operationId: 'assignRole',
      method: 'POST',
      path: `/api/v1/manage/users/${userId}/role-assignments`,
      principal: admin.principal,
      body,
    });

  test('D2: the household routes are authorised against the household; the creator owns it; members are listed', async () => {
    const owner = await activeUser(a());
    const outsider = await activeUser(a());
    allow(self(owner));
    const householdId = await createHousehold(owner);
    committedOneDomain();
    allow(
      self(owner),
      ['household.read', 'household-member.list'].map((key) =>
        grant(owner.principal, key, { type: 'household', id: householdId }),
      ),
    );
    const read = await a().call({
      operationId: 'getHousehold',
      method: 'GET',
      path: `/api/v1/households/${householdId}`,
      principal: owner.principal,
    });
    expect(read.data).toMatchObject({
      household_id: householdId,
      version: 1,
      active_member_count: 1,
    });
    const members = await a().call({
      operationId: 'listHouseholdMembers',
      method: 'GET',
      path: `/api/v1/households/${householdId}/members`,
      principal: owner.principal,
    });
    expect(
      (members.data.members as { user_id: string; household_role: string }[]).map((m) => [
        m.user_id,
        m.household_role,
      ]),
    ).toEqual([[owner.userId, 'owner']]);
    const denied = await a().call({
      operationId: 'getHousehold',
      method: 'GET',
      path: `/api/v1/households/${householdId}`,
      principal: outsider.principal,
    });
    // FIX-ID-005 D7: a household the caller may not see answers as unknown, never 403
    expect([denied.status, denied.code]).toEqual([404, 'IDENTITY_HOUSEHOLD_NOT_FOUND']);
    const malformed = await a().call({
      operationId: 'getHousehold',
      method: 'GET',
      path: '/api/v1/households/not-a-uuid',
      principal: owner.principal,
    });
    expect([malformed.status, malformed.code]).toEqual([400, 'IDENTITY_REQUEST_INVALID']);
  });

  test('AC-13: invite and accept fail closed with IDENTITY_INVITATIONS_UNAVAILABLE and write nothing; two concurrent acceptances are both refused', async () => {
    const owner = await activeUser(a());
    const invitee = await activeUser(a());
    allow(self(owner));
    const householdId = await createHousehold(owner);
    allow(self(invitee), [
      grant(owner.principal, 'household.invite', { type: 'household', id: householdId }),
    ]);
    const before = await rowCounts(a().admin);
    const invited = await a().call({
      operationId: 'inviteHouseholdMember',
      method: 'POST',
      path: `/api/v1/households/${householdId}/members/invitations`,
      principal: owner.principal,
      body: { household_role: 'member' },
    });
    expect([invited.status, invited.code]).toEqual([422, 'IDENTITY_INVITATIONS_UNAVAILABLE']);
    expect((invited.body.error as { details?: unknown }).details).toBeUndefined();
    const invitationId = '0f2d7c1e-3b4a-4c5d-8e6f-7a8b9c0d1e2f';
    const accepts = await Promise.all(
      [1, 2].map(() =>
        a().call({
          operationId: 'acceptHouseholdInvitation',
          method: 'POST',
          path: `/api/v1/household-invitations/${invitationId}/accept`,
          principal: invitee.principal,
        }),
      ),
    );
    for (const accepted of accepts) {
      expect([accepted.status, accepted.code]).toEqual([422, 'IDENTITY_INVITATIONS_UNAVAILABLE']);
    }
    const after = await rowCounts(a().admin);
    expect([after.identity, after.audit]).toEqual([before.identity, before.audit]);
    expect(
      await a().admin.rows(
        'SELECT id FROM identity.household_invitations WHERE household_id = $1',
        [householdId],
      ),
    ).toEqual([]);
  });

  test("D3: the revoke route never tells an unauthorised caller whether a grant exists: an unknown grant and another household's grant both answer 404 with one body (FIX-ID-005 D7), with nothing written (review finding)", async () => {
    const admin = await activeUser(a());
    const owner = await activeUser(a());
    const prober = await activeUser(a());
    allow(self(owner));
    const householdId = await createHousehold(owner);
    const propertyId = '6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e';
    allow(self(owner), [
      grant(admin.principal, 'property-access.grant', { type: 'property', id: propertyId }),
    ]);
    const granted = await grantAccess(admin, propertyId, 'household', householdId);
    expect(granted.status).toBe(201);
    const grantId = granted.data.property_access_grant_id as string;
    allow(self(prober));
    const before = await rowCounts(a().admin);
    const decisions = a().authorizer.decisions;
    const existing = await revokeAccess(prober, grantId);
    const unknown = await revokeAccess(prober, '9e8d7c6b-5a49-4382-9716-05f4e3d2c1b0');
    expect([existing.status, existing.code]).toEqual([
      404,
      'IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND',
    ]);
    expect([unknown.status, unknown.code]).toEqual([existing.status, existing.code]);
    expect(unknown.body).toMatchObject({
      error: { code: 'IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND' },
    });
    // the existing grant: household.read, then the route's own key, both denied; the unknown one
    // names no household, so nothing is asked
    expect(a().authorizer.decisions).toBe(decisions + 2);
    expect(await rowCounts(a().admin)).toEqual(before);
  });

  test('R14: a privileged grant to a user directly is refused until the user-grant wave, with nothing written (review finding: such a grant could never be revoked)', async () => {
    const admin = await activeUser(a());
    const grantee = await activeUser(a());
    const propertyId = '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
    allow(self(grantee), [
      grant(admin.principal, 'property-access.grant', { type: 'property', id: propertyId }),
    ]);
    const before = await rowCounts(a().admin);
    const refused = await grantAccess(admin, propertyId, 'user', grantee.userId);
    expect([refused.status, refused.code]).toEqual([400, 'IDENTITY_REQUEST_INVALID']);
    expect((refused.body.error as { details?: unknown }).details).toEqual({
      fields: ['grantee_type'],
    });
    expect(await rowCounts(a().admin)).toEqual(before);
  });

  test("property access: a privileged grant to a household, the members' GET /me/property-access, and the owner's revocation on the household resource", async () => {
    const admin = await activeUser(a());
    const owner = await activeUser(a());
    allow(self(owner));
    const householdId = await createHousehold(owner);
    const propertyId = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
    allow(self(owner), [
      grant(admin.principal, 'property-access.grant', { type: 'property', id: propertyId }),
    ]);
    const granted = await grantAccess(admin, propertyId, 'household', householdId);
    expect([granted.status, granted.data.property_id, granted.data.grantee_id]).toEqual([
      201,
      propertyId,
      householdId,
    ]);
    committedOneDomain();
    const grantId = granted.data.property_access_grant_id as string;
    const access = await a().call({
      operationId: 'getPropertyAccess',
      method: 'GET',
      path: '/api/v1/me/property-access',
      principal: owner.principal,
    });
    expect(access.data.property_ids).toEqual([propertyId]);
    // the fake authoriser receives the household that holds the grant (reading R-2); without a
    // grant on it the household is not visible, so the grant answers as unknown (FIX-ID-005 D7)
    const wrongResource = await revokeAccess(owner, grantId);
    expect([wrongResource.status, wrongResource.code]).toEqual([
      404,
      'IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND',
    ]);
    allow(self(owner), [
      grant(owner.principal, 'property-access.revoke', { type: 'household', id: householdId }),
    ]);
    const revoked = await revokeAccess(owner, grantId);
    expect([revoked.status, revoked.data]).toEqual([
      200,
      { property_access_grant_id: grantId, property_id: propertyId, state: 'revoked' },
    ]);
    committedOneDomain();
    const afterRevoke = await a().call({
      operationId: 'getPropertyAccess',
      method: 'GET',
      path: '/api/v1/me/property-access',
      principal: owner.principal,
    });
    expect(afterRevoke.data.property_ids).toEqual([]);
  });

  describe('under the real Customer & Identity authoriser (FIX-ID-005 D15; AC-09: current data, no cache)', () => {
    let root: Account | undefined;
    const r = (): Account => {
      if (root === undefined) throw new Error('no root administrator');
      return root;
    };

    beforeAll(async () => {
      // the matrix is FIX-ID-005's migration; the first administrator is a fixture holding the
      // platform role that carries user.reinstate: no one could assign it through the API
      root = await activeUser(a());
      await a().admin.rows(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r JOIN identity.role_permissions rp ON rp.role_id = r.id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key = 'user.reinstate' AND r.kind = 'staff' RETURNING id",
        [root.userId],
      );
    });

    /** Switches to the real authoriser (it replaced the FIX-ID-002 reading stand-in). */
    const reading = (): void => {
      a().authorizer.useReal();
    };

    /** The operator holds no `permission.list` (not a homeowner): read through the query itself. */
    const permissionsOf = async (account: Account): Promise<readonly string[]> =>
      (await a().application.queries.getPermissions(account.userId)).permissions;

    test('AC-09: AssignRole refuses an unknown role key, a scope the role does not have and an organization scope', async () => {
      const target = await activeUser(a());
      reading();
      const before = await rowCounts(a().admin);
      const unknown = await assign(r(), target.userId, {
        role_key: 'chief_wizard',
        scope: { type: 'platform' },
        reason: 'Unknown role',
      });
      expect([unknown.status, unknown.code]).toEqual([422, 'IDENTITY_ROLE_NOT_FOUND']);
      const market = await assign(r(), target.userId, {
        role_key: 'platform_admin',
        scope: { type: 'market' },
        reason: 'Market without an id',
      });
      expect([market.status, market.code]).toEqual([422, 'IDENTITY_ROLE_SCOPE_NOT_ALLOWED']);
      const organization = await assign(r(), target.userId, {
        role_key: 'homeowner',
        scope: { type: 'organization', id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d' },
        reason: 'Organization scope',
      });
      expect([organization.status, organization.code]).toEqual([
        422,
        'IDENTITY_ROLE_SCOPE_NOT_ALLOWED',
      ]);
      const after = await rowCounts(a().admin);
      expect([after.identity, after.audit]).toEqual([before.identity, before.audit]);
    });

    test('AC-09: an assigned role grants on the next request and its revocation takes effect on the next request (since FIX-ID-009 a staff role through a proposal and a second person)', async () => {
      const operator = await activeUser(a());
      const first = await activeUser(a());
      const second = await activeUser(a());
      // FIX-ID-009 (OD-W8-04 B): the second administrator who approves what root proposes
      const approver = await activeUser(a());
      await a().admin.rows(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin' RETURNING id",
        [approver.userId],
      );
      reading();
      const suspend = (target: Account): Promise<CallResult> =>
        a().call({
          operationId: 'suspendUser',
          method: 'POST',
          path: `/api/v1/manage/users/${target.userId}/suspend`,
          principal: operator.principal,
          body: { expected_version: target.version, reason: 'Operator check' },
        });
      const propose = (body: unknown): Promise<CallResult> =>
        a().call({
          operationId: 'proposeRoleChange',
          method: 'POST',
          path: '/api/v1/manage/role-change-requests',
          principal: r().principal,
          body,
        });
      const approve = (requestId: unknown, reason: string): Promise<CallResult> =>
        a().call({
          operationId: 'approveRoleChange',
          method: 'POST',
          path: `/api/v1/manage/role-change-requests/${requestId as string}/approve`,
          principal: approver.principal,
          body: { reason },
        });
      const deniedBefore = await suspend(first);
      expect([deniedBefore.status, deniedBefore.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      const direct = await assign(r(), operator.userId, {
        role_key: 'platform_admin',
        scope: { type: 'platform' },
        reason: 'New operator',
      });
      expect([direct.status, direct.code]).toEqual([409, 'IDENTITY_SECOND_PERSON_REQUIRED']);
      const proposed = await propose({
        kind: 'assign',
        user_id: operator.userId,
        role_key: 'platform_admin',
        reason: 'New operator',
      });
      expect(proposed.status).toBe(201);
      const assigned = await approve(proposed.data.role_change_request_id, 'Confirmed');
      expect(assigned.status).toBe(200);
      committedOneDomain();
      expect(await permissionsOf(operator)).toContain('user.suspend');
      expect((await suspend(first)).data.account_status).toBe('SUSPENDED');
      const assignmentId = assigned.data.role_assignment_id as string;
      const revocation = await propose({
        kind: 'revoke',
        role_assignment_id: assignmentId,
        reason: 'Operator left',
      });
      expect(revocation.status).toBe(201);
      const revoked = await approve(revocation.data.role_change_request_id, 'Operator left');
      expect([revoked.status, revoked.data.status]).toEqual([200, 'APPROVED']);
      committedOneDomain();
      const before = await rowCounts(a().admin);
      const deniedAfter = await suspend(second);
      expect([deniedAfter.status, deniedAfter.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      expect(await rowCounts(a().admin)).toEqual(before);
      expect(await permissionsOf(operator)).not.toContain('user.suspend');
      const audit = (await readAuditEvents(a().database, { actorId: approver.userId })).filter(
        (row) => row.resource_id === assignmentId,
      );
      expect(audit.map((row) => [row.action, row.reason])).toEqual([
        ['identity.role_assignment.assign', 'Confirmed'],
        ['identity.role_assignment.revoke', 'Operator left'],
      ]);
    });

    test("reading R-2: an owner of one household cannot revoke another household's grant on the same property; the owner of that household can", async () => {
      const ownerOne = await activeUser(a());
      const ownerTwo = await activeUser(a());
      reading();
      // both hold the homeowner role since registration (FIX-ID-005 D8, OD-ID-002-03)
      const householdOne = await createHousehold(ownerOne);
      const householdTwo = await createHousehold(ownerTwo);
      const propertyId = '6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e';
      const grantOne = await grantAccess(r(), propertyId, 'household', householdOne);
      const grantTwo = await grantAccess(r(), propertyId, 'household', householdTwo);
      expect([grantOne.status, grantTwo.status]).toEqual([201, 201]);
      const grantTwoId = grantTwo.data.property_access_grant_id as string;
      const before = await rowCounts(a().admin);
      const crossHousehold = await revokeAccess(ownerOne, grantTwoId);
      // FIX-ID-005 D7: another household's grant answers as unknown
      expect([crossHousehold.status, crossHousehold.code]).toEqual([
        404,
        'IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND',
      ]);
      expect(await rowCounts(a().admin)).toEqual(before);
      const own = await revokeAccess(ownerTwo, grantTwoId);
      expect([own.status, own.data.state]).toEqual([200, 'revoked']);
      const accessOne = await a().call({
        operationId: 'getPropertyAccess',
        method: 'GET',
        path: '/api/v1/me/property-access',
        principal: ownerOne.principal,
      });
      expect(accessOne.data.property_ids).toEqual([propertyId]);
    });
  });
});
