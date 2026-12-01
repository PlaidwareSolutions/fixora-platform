import { randomUUID } from 'node:crypto';

import { IDENTITY_PERMISSIONS } from '@fixora/domain-customer-identity/application';
import { authenticatedPrincipal, definePermission } from '@fixora/platform-auth';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { homeRoutes } from './routes/home.js';
import { identityRoutes } from './routes/identity.js';
import { stubApiDomains } from './test-support/domains.js';
import {
  ADDRESS,
  createPropertyCall,
  grantHousehold,
  homeRowCounts,
} from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  rowCounts,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-ID-005 through the real pipeline with the real Customer & Identity `Authorizer` (decisions
 * D2 to D7, D14, D15; AC-02, AC-04, AC-05, AC-08, AC-09, AC-16, AC-17): anonymous callers are 401
 * on every identity route; a homeowner is 403 on every privileged route with nothing written; a
 * household outside the caller's relationships is 404 with the body of an unknown household; the
 * owner and member cells; a suspended account keeps only its recovery keys; an authoriser that
 * cannot read its data answers 503. Actors are set up through grants: registration (the automatic
 * homeowner assignment), the platform role found by the permission it holds, household creation,
 * the household role found by the permissions it holds and the privileged grant. No role key is
 * written here. "Nothing written" counts the `identity` tables, the audit and idempotency rows and
 * `platform.outbox_events` (reading R-F; a real proof since FIX-ID-004 appends events: the test "a denied
 * request writes no outbox row" shows the same counter rising for allowed commands).
 */

interface Account {
  readonly principal: Principal;
  readonly userId: string;
  readonly version: number;
}

describe('FIX-ID-005 authorisation through the API with the real Authorizer', () => {
  let api: IdentityApi | undefined;
  let admin: Account | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const root = (): Account => {
    if (admin === undefined) throw new Error('no administrator');
    return admin;
  };
  const outboxRows = async (): Promise<number> =>
    Number(
      (
        await a().admin.rows<{ n: string }>(
          'SELECT count(*)::text AS n FROM platform.outbox_events',
        )
      )[0]?.n ?? '0',
    );
  const snapshot = async () => ({ ...(await rowCounts(a().admin)), outbox: await outboxRows() });

  const get = (principal: Principal | undefined, path: string, operationId: string) =>
    a().call({
      operationId,
      method: 'GET',
      path,
      ...(principal === undefined ? {} : { principal }),
    });
  const post = (
    principal: Principal | undefined,
    path: string,
    operationId: string,
    body?: unknown,
  ) =>
    a().call({
      operationId,
      method: 'POST',
      path,
      ...(principal === undefined ? {} : { principal }),
      ...(body === undefined ? {} : { body }),
    });
  const codeAndStatus = (result: CallResult) => [result.status, result.code];

  const householdOf = async (owner: Account): Promise<string> => {
    const created = await post(owner.principal, '/api/v1/households', 'createHousehold');
    expect(created.status).toBe(201);
    return created.data.household_id as string;
  };
  /** Adds `member` with the household role that may read but not invite (FIX-ID-002 AC-19 pattern). */
  const addMember = async (householdId: string, member: Account): Promise<void> => {
    const [role] = await a().admin.rows<{ household_role: string }>(
      `SELECT h.household_role FROM identity.household_role_permissions h JOIN identity.permissions p ON p.id = h.permission_id
       GROUP BY h.household_role
       HAVING bool_or(p.key = 'household.read') AND NOT bool_or(p.key = 'household.invite')`,
    );
    if (role === undefined) throw new Error('no reading household role');
    await a().admin.rows(
      'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3) RETURNING id',
      [householdId, member.userId, role.household_role],
    );
  };
  const grantToHousehold = async (
    householdId: string,
    propertyId = randomUUID(),
  ): Promise<string> => {
    const granted = await post(
      root().principal,
      '/api/v1/manage/property-access-grants',
      'grantPropertyAccess',
      { property_id: propertyId, grantee_type: 'household', grantee_id: householdId },
    );
    expect(granted.status).toBe(201);
    return granted.data.property_access_grant_id as string;
  };
  /** The real authoriser's decision for `account` (the provider label of the suites is `fake`). */
  const decision = async (account: Account, key: string, resource: { type: string; id: string }) =>
    (
      await a().authorizer.decide({
        principal: authenticatedPrincipal({ provider: 'fake', subject: account.principal.subject }),
        permission: definePermission({ key, owner: 'fix-id-005-test', description: 'Probe.' }),
        resource,
      })
    ).kind;

  beforeAll(async () => {
    api = await startIdentityApi();
    admin = await activeUser(api);
    // the first administrator is a fixture: the platform role holding user.reinstate
    await api.admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r JOIN identity.role_permissions rp ON rp.role_id = r.id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key = 'user.reinstate' AND r.kind = 'staff' RETURNING id",
      [admin.userId],
    );
  });

  afterAll(async () => {
    await api?.close();
  });

  beforeEach(() => {
    a().authorizer.useReal();
    a().faults.onStatement(undefined);
  });

  test('AC-02: every identity route answers 401 to an anonymous caller, with nothing written', async () => {
    const before = await snapshot();
    const decisions = a().authorizer.decisions;
    for (const route of identityRoutes(stubApiDomains().customerIdentity)) {
      const path = route.path.replace(/:[A-Za-z]+/g, () => randomUUID());
      const result = await a().call({
        operationId: route.operationId,
        method: route.method as 'GET' | 'POST' | 'PUT',
        path,
        ...(route.method === 'GET' ? {} : { body: {} }),
      });
      expect([route.operationId, ...codeAndStatus(result)]).toEqual([
        route.operationId,
        401,
        'AUTH_REQUIRED',
      ]);
    }
    expect(a().authorizer.decisions).toBe(decisions);
    expect(await snapshot()).toEqual(before);
  });

  /**
   * The privileged routes, derived from the route table (AC-02): a route whose permission key no
   * customer role, no household role and no own-context declaration holds can be used by a
   * homeowner, a household owner or a member never, so each of them is 403. A route added later
   * with such a key joins the list by itself; one without a request body here fails the test.
   */
  const privilegedRoutes = async () => {
    const held = new Set(
      (
        await a().admin.rows<{ key: string }>(
          `SELECT p.key FROM identity.role_permissions l JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id WHERE r.kind = 'customer'
           UNION SELECT p.key FROM identity.household_role_permissions h JOIN identity.permissions p ON p.id = h.permission_id`,
        )
      ).map((row) => row.key),
    );
    for (const declared of IDENTITY_PERMISSIONS) {
      if (declared.ownContext) held.add(declared.permission.key);
    }
    return identityRoutes(stubApiDomains().customerIdentity).filter(
      (route) =>
        route.access !== undefined &&
        !route.access.allowUnregistered &&
        !held.has(route.access.permission.key),
    );
  };
  const PROBE_BODIES: Record<string, (householdId: string, target: Account) => unknown> = {
    suspendUser: (_h, target) => ({ expected_version: target.version, reason: 'Probe' }),
    reinstateUser: (_h, target) => ({ expected_version: target.version, reason: 'Probe' }),
    closeUserAccount: (_h, target) => ({ expected_version: target.version, reason: 'Probe' }),
    assignRole: () => ({ role_key: 'any_role', scope: { type: 'platform' }, reason: 'Probe' }),
    revokeRole: () => ({ reason: 'Probe' }),
    grantPropertyAccess: (householdId) => ({
      property_id: randomUUID(),
      grantee_type: 'household',
      grantee_id: householdId,
    }),
    // FIX-ID-009: the staff administration reads and the staff role change
    listUsers: () => undefined,
    getUser: () => undefined,
    findUsersByEmail: () => ({ email: 'probe@example.test' }),
    revealUserContactDetails: () => ({ reason: 'Probe' }),
    listRoleAssignments: () => undefined,
    listRoleChangeRequests: () => undefined,
    // FIX-MGMT-012: the role catalog
    listRoles: () => undefined,
    proposeRoleChange: (_h, target) => ({
      kind: 'assign',
      user_id: target.userId,
      role_key: 'ops_agent',
      reason: 'Probe',
    }),
    approveRoleChange: () => ({ reason: 'Probe' }),
    declineRoleChange: () => ({ reason: 'Probe' }),
  };

  test('AC-02, AC-17: a homeowner, a household owner and a member are 403 on every privileged route, with nothing written', async () => {
    const owner = await activeUser(a());
    const member = await activeUser(a());
    const target = await activeUser(a());
    const householdId = await householdOf(owner);
    await addMember(householdId, member);
    const plain = await activeUser(a());
    const privileged = await privilegedRoutes();
    // the derivation finds the fifteen administrator routes (six, and FIX-ID-009's nine) and a new privileged route cannot be skipped
    expect(privileged.map((route) => route.operationId).sort()).toEqual(
      Object.keys(PROBE_BODIES).sort(),
    );
    const before = await snapshot();
    for (const caller of [plain, owner, member]) {
      for (const route of privileged) {
        const probe = PROBE_BODIES[route.operationId];
        if (probe === undefined) throw new Error(`no probe body for ${route.operationId}`);
        const path = route.path
          .replace(':userId', target.userId)
          .replace(/:[A-Za-z]+/g, () => randomUUID());
        const result = await a().call({
          operationId: route.operationId,
          method: route.method as 'GET' | 'POST' | 'PUT',
          path,
          principal: caller.principal,
          ...(route.method === 'GET' ? {} : { body: probe(householdId, target) }),
          ...(route.method !== 'GET' && route.idempotency !== 'required' ? { key: null } : {}),
        });
        expect([route.operationId, ...codeAndStatus(result)]).toEqual([
          route.operationId,
          403,
          'AUTH_FORBIDDEN',
        ]);
      }
    }
    expect(await snapshot()).toEqual(before);
  });

  test('AC-02 (R-F): a denied request writes no outbox row, while the same counter rises for allowed commands', async () => {
    const outboxTypes = async (): Promise<string[]> =>
      (
        await a().admin.rows<{ event_type: string }>(
          'SELECT event_type FROM platform.outbox_events ORDER BY event_type, id',
        )
      ).map((row) => row.event_type);
    // the counter is live: an allowed command (CreateHousehold) and a registration append events
    const rowsBeforeRegistration = await outboxRows();
    const owner = await activeUser(a());
    expect(await outboxRows()).toBeGreaterThan(rowsBeforeRegistration);
    const allowedBefore = await outboxTypes();
    const householdId = await householdOf(owner);
    const allowedAfter = await outboxTypes();
    expect(allowedAfter.length).toBe(allowedBefore.length + 1);
    const created = (types: string[]) =>
      types.filter((type) => type.endsWith('.household_created')).length;
    expect(created(allowedAfter)).toBe(created(allowedBefore) + 1);
    // a platform administrator's allowed mutation also appends
    const target = await activeUser(a());
    const beforeSuspend = await outboxRows();
    const suspended = await post(
      root().principal,
      `/api/v1/manage/users/${target.userId}/suspend`,
      'suspendUser',
      { expected_version: target.version, reason: 'Outbox proof' },
    );
    expect(suspended.status).toBe(200);
    expect(await outboxRows()).toBe(beforeSuspend + 1);

    // denied: 401, 403 and 404 each leave the outbox exactly as it was
    const stranger = await activeUser(a());
    const before = await outboxTypes();
    const denied = [
      await post(undefined, `/api/v1/manage/users/${target.userId}/reinstate`, 'reinstateUser', {
        expected_version: 1,
        reason: 'Probe',
      }),
      await post(
        owner.principal,
        `/api/v1/manage/users/${target.userId}/reinstate`,
        'reinstateUser',
        { expected_version: 1, reason: 'Probe' },
      ),
      await post(
        stranger.principal,
        `/api/v1/households/${householdId}/members/invitations`,
        'inviteHouseholdMember',
        { household_role: 'member' },
      ),
    ];
    expect(denied.map((result) => result.status)).toEqual([401, 403, 404]);
    expect(await outboxTypes()).toEqual(before);
  });

  test('AC-17: platform_admin suspends and reinstates through platform scope (R17 (b))', async () => {
    const target = await activeUser(a());
    const suspended = await post(
      root().principal,
      `/api/v1/manage/users/${target.userId}/suspend`,
      'suspendUser',
      { expected_version: target.version, reason: 'Support check' },
    );
    expect([suspended.status, suspended.data.account_status]).toEqual([200, 'SUSPENDED']);
    const reinstated = await post(
      root().principal,
      `/api/v1/manage/users/${target.userId}/reinstate`,
      'reinstateUser',
      { expected_version: suspended.data.version, reason: 'Support check done' },
    );
    expect([reinstated.status, reinstated.data.account_status]).toEqual([200, 'ACTIVE']);
  });

  test("AC-02, AC-04, D7: a household outside the caller's relationships is 404 with the body of an unknown household; nothing written", async () => {
    const owner = await activeUser(a());
    const stranger = await activeUser(a());
    const householdId = await householdOf(owner);
    const unknownId = randomUUID();
    const before = await snapshot();
    const cases: [string, string, 'GET' | 'POST'][] = [
      ['getHousehold', '', 'GET'],
      ['listHouseholdMembers', '/members', 'GET'],
      ['inviteHouseholdMember', '/members/invitations', 'POST'],
    ];
    for (const [operationId, suffix, method] of cases) {
      const call = (id: string) =>
        method === 'GET'
          ? get(stranger.principal, `/api/v1/households/${id}${suffix}`, operationId)
          : post(stranger.principal, `/api/v1/households/${id}${suffix}`, operationId, {
              household_role: 'member',
            });
      const existing = await call(householdId);
      const unknown = await call(unknownId);
      expect(codeAndStatus(existing)).toEqual([404, 'IDENTITY_HOUSEHOLD_NOT_FOUND']);
      expect(codeAndStatus(unknown)).toEqual(codeAndStatus(existing));
      const error = (result: CallResult) => result.body.error;
      expect(error(existing)).toEqual(error(unknown));
    }
    // nothing was written by the 404s, the outbox included (the grant below is an allowed command)
    expect(await snapshot()).toEqual(before);
    // the owner's grant is invisible to the stranger as well
    const grantId = await grantToHousehold(householdId);
    const afterGrant = await snapshot();
    const revoke = await post(
      stranger.principal,
      `/api/v1/property-access-grants/${grantId}/revoke`,
      'revokePropertyAccess',
    );
    expect(codeAndStatus(revoke)).toEqual([404, 'IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND']);
    expect(await snapshot()).toEqual(afterGrant);
  });

  test('AC-16, AC-05: the owner invites and revokes; a member reads but is 403 on invite and revoke; two fresh decisions per household route', async () => {
    const owner = await activeUser(a());
    const member = await activeUser(a());
    const householdId = await householdOf(owner);
    await addMember(householdId, member);
    const propertyId = randomUUID();
    const grantId = await grantToHousehold(householdId, propertyId);
    const property = { type: 'property', id: propertyId };
    expect(await decision(member, 'property.update', property)).toBe('allow');

    const decisions = a().authorizer.decisions;
    const read = await get(member.principal, `/api/v1/households/${householdId}`, 'getHousehold');
    expect([read.status, read.data.active_member_count]).toEqual([200, 2]);
    // the visibility step and the route's own key, each decided afresh (no cache)
    expect(a().authorizer.decisions).toBe(decisions + 2);
    const members = await get(
      member.principal,
      `/api/v1/households/${householdId}/members`,
      'listHouseholdMembers',
    );
    expect((members.data.members as unknown[]).length).toBe(2);

    const before = await snapshot();
    const memberInvite = await post(
      member.principal,
      `/api/v1/households/${householdId}/members/invitations`,
      'inviteHouseholdMember',
      { household_role: 'member' },
    );
    expect(codeAndStatus(memberInvite)).toEqual([403, 'AUTH_FORBIDDEN']);
    const memberRevoke = await post(
      member.principal,
      `/api/v1/property-access-grants/${grantId}/revoke`,
      'revokePropertyAccess',
    );
    expect(codeAndStatus(memberRevoke)).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(await snapshot()).toEqual(before);

    // the owner passes authorisation; the invitation itself waits for OD-ID-002-01 and OD-ID-003-01
    const ownerInvite = await post(
      owner.principal,
      `/api/v1/households/${householdId}/members/invitations`,
      'inviteHouseholdMember',
      { household_role: 'member' },
    );
    expect(codeAndStatus(ownerInvite)).toEqual([422, 'IDENTITY_INVITATIONS_UNAVAILABLE']);
    const ownerRevoke = await post(
      owner.principal,
      `/api/v1/property-access-grants/${grantId}/revoke`,
      'revokePropertyAccess',
    );
    expect([ownerRevoke.status, ownerRevoke.data.state]).toEqual([200, 'revoked']);
    // AC-05: the committed RevokePropertyAccess applies to the very next decision
    expect(await decision(member, 'property.update', property)).toBe('deny');
    expect(await decision(owner, 'property.read', property)).toBe('deny');
  });

  /** A household with an owner and a member, and one property it holds (created by its owner). */
  const householdWithProperty = async () => {
    const owner = await activeUser(a());
    const member = await activeUser(a());
    const householdId = await householdOf(owner);
    await addMember(householdId, member);
    const created = await createPropertyCall(a(), owner.principal, householdId);
    expect(created.status).toBe(201);
    const propertyId = created.data.property_id as string;
    // the grant the PROPERTY_CREATED consumer makes (FIX-ID-004), as the existing helper does it
    await grantHousehold(a(), propertyId, householdId);
    return { owner, member, householdId, propertyId, version: created.data.version as number };
  };
  const homeSnapshot = async () => ({
    ...(await snapshot()),
    home: await homeRowCounts(a().admin),
  });

  test("AC-04: a member of H1 gets 404 on H2 and on H2's property, the body of an unknown id, nothing written; no household role holds a payer permission", async () => {
    const h1 = await householdWithProperty();
    const h2 = await householdWithProperty();
    const member = h1.member.principal;
    const before = await homeSnapshot();
    // the control: the same member reaches what H1 holds
    expect((await get(member, `/api/v1/households/${h1.householdId}`, 'getHousehold')).status).toBe(
      200,
    );
    expect((await get(member, `/api/v1/properties/${h1.propertyId}`, 'getProperty')).status).toBe(
      200,
    );
    const before404 = await homeSnapshot();
    expect(before404).toEqual(before);

    const unknownId = randomUUID();
    const refusals: { operationId: string; existing: CallResult; unknown: CallResult }[] = [];
    for (const [operationId, suffix] of [
      ['getHousehold', ''],
      ['listHouseholdMembers', '/members'],
    ] as const) {
      refusals.push({
        operationId,
        existing: await get(member, `/api/v1/households/${h2.householdId}${suffix}`, operationId),
        unknown: await get(member, `/api/v1/households/${unknownId}${suffix}`, operationId),
      });
    }
    refusals.push({
      operationId: 'getProperty',
      existing: await get(member, `/api/v1/properties/${h2.propertyId}`, 'getProperty'),
      unknown: await get(member, `/api/v1/properties/${unknownId}`, 'getProperty'),
    });
    const edit = (id: string) =>
      post(member, `/api/v1/properties/${id}/address`, 'updatePropertyAddress', {
        expected_version: h2.version,
        address: { ...ADDRESS, line1: '1 Other Street' },
      });
    refusals.push({
      operationId: 'updatePropertyAddress',
      existing: await edit(h2.propertyId),
      unknown: await edit(unknownId),
    });
    for (const { operationId, existing, unknown } of refusals) {
      expect([operationId, existing.status]).toEqual([operationId, 404]);
      expect([operationId, ...codeAndStatus(unknown)]).toEqual([
        operationId,
        ...codeAndStatus(existing),
      ]);
      expect([operationId, existing.body.error]).toEqual([operationId, unknown.body.error]);
    }
    expect(await homeSnapshot()).toEqual(before);

    // ADR-0012 R15 says no HOUSEHOLD role implies payment authority; the household join below
    // checks exactly that, blanket. This first sweep is a wider tripwire of this suite's own:
    // technician.payment-readiness.confirm (FIX-SUP-002, founder round 8 W3-C5) is the one
    // allowed match - a platform-typed staff key that records the manual PAYMENT_PENDING
    // confirmation and moves no money. FIX-COM-002's seven payment.* keys are the others allowed:
    // the payer keys are the homeowner ROLE's on the caller's own user resource (each command
    // narrows them to the request's creator) and the rest platform_admin's, so the household join
    // below stays empty (R15). Any other payment-shaped key still trips it.
    const payerKeys = await a().admin.rows<{ key: string }>(
      "SELECT key FROM identity.permissions WHERE key ~* '(payer|payment|billing|invoice|charge)' AND key <> 'technician.payment-readiness.confirm' AND key NOT IN ('payment.read', 'payment.create', 'payment.authorize', 'payment.capture', 'payment.refund', 'payment.reconcile', 'payment.staff-read')",
    );
    expect(payerKeys).toEqual([]);
    const payerLinks = await a().admin.rows<{ household_role: string; key: string }>(
      "SELECT h.household_role, p.key FROM identity.household_role_permissions h JOIN identity.permissions p ON p.id = h.permission_id WHERE p.key ~* '(payer|payment|billing|invoice|charge)'",
    );
    expect(payerLinks).toEqual([]);
  });

  test('AC-16: the owner and member cells over HTTP, driven by the route table', async () => {
    const { owner, member, householdId, propertyId, version } = await householdWithProperty();
    const grantId = await (async () => {
      const [row] = await a().admin.rows<{ id: string }>(
        'SELECT id FROM identity.property_access_grants WHERE property_id = $1',
        [propertyId],
      );
      if (row === undefined) throw new Error('no grant for the property');
      return row.id;
    })();
    const domains = stubApiDomains();
    const table = [
      ...identityRoutes(domains.customerIdentity),
      ...homeRoutes(domains.homeIntelligence),
    ];
    interface Cell {
      operationId: string;
      permission: string;
      path: string;
      body?: unknown;
      /** `[status, code or state]` per caller. */
      owner: [number, string | undefined];
      member: [number, string | undefined];
    }
    const cells: Cell[] = [
      {
        operationId: 'inviteHouseholdMember',
        permission: 'household.invite',
        path: `/api/v1/households/${householdId}/members/invitations`,
        body: { household_role: 'member' },
        // the owner passes authorisation and meets the invitation's own 422 while invitations are off
        owner: [422, 'IDENTITY_INVITATIONS_UNAVAILABLE'],
        member: [403, 'AUTH_FORBIDDEN'],
      },
      {
        operationId: 'getHousehold',
        permission: 'household.read',
        path: `/api/v1/households/${householdId}`,
        owner: [200, undefined],
        member: [200, undefined],
      },
      {
        operationId: 'getProperty',
        permission: 'property.read',
        path: `/api/v1/properties/${propertyId}`,
        owner: [200, undefined],
        member: [200, undefined],
      },
      {
        operationId: 'updatePropertyAddress',
        permission: 'property.update',
        path: `/api/v1/properties/${propertyId}/address`,
        body: {},
        owner: [200, undefined],
        member: [200, undefined],
      },
      {
        operationId: 'revokePropertyAccess',
        permission: 'property-access.revoke',
        path: `/api/v1/property-access-grants/${grantId}/revoke`,
        owner: [200, undefined],
        member: [403, 'AUTH_FORBIDDEN'],
      },
    ];
    // every cell names a route of the table, with the permission the cell is about
    for (const cell of cells) {
      const route = table.find((candidate) => candidate.operationId === cell.operationId);
      expect(route?.access?.permission.key, cell.operationId).toBe(cell.permission);
    }
    let currentVersion = version;
    const run = async (caller: Account, cell: Cell, expected: [number, string | undefined]) => {
      const route = table.find((candidate) => candidate.operationId === cell.operationId);
      const body =
        cell.operationId === 'updatePropertyAddress'
          ? {
              expected_version: currentVersion,
              address: { ...ADDRESS, line1: `${String(currentVersion)} Cell Street` },
            }
          : cell.body;
      const result = await a().call({
        operationId: cell.operationId,
        method: route?.method as 'GET' | 'POST' | 'PUT',
        path: cell.path,
        principal: caller.principal,
        ...(route?.method === 'GET' || body === undefined ? {} : { body }),
      });
      expect([cell.operationId, result.status, result.code]).toEqual([
        cell.operationId,
        ...expected,
      ]);
      if (cell.operationId === 'updatePropertyAddress' && result.status === 200) {
        currentVersion = result.data.version as number;
      }
      return result;
    };

    // the member first: refusals write nothing; its allowed cells are the household and the property
    for (const cell of cells) {
      const before = await homeSnapshot();
      await run(member, cell, cell.member);
      if (cell.member[0] === 403) expect(await homeSnapshot()).toEqual(before);
    }
    // the owner last, since its revocation closes the household's access to the property
    for (const cell of cells) await run(owner, cell, cell.owner);
    // the property edits were real: the member's and the owner's, two new versions
    expect(currentVersion).toBe(version + 2);
  });

  // FIX-SEC-004 HIGH review M-C (interim) is retired by H-S1: a platform_admin revokes a household's
  // grant through R17 (b) again, with the staff factors the pool signs in with (the refusal for a
  // weak session is `staff-routes.integration.test.ts`)
  test('H-S1: an admin revocation is allowed through the staff grant; the probes are counted apart', async () => {
    const owner = await activeUser(a());
    const householdId = await householdOf(owner);
    const grantId = await grantToHousehold(householdId);
    const decisionsOf = () =>
      a().identityMetrics.filter(
        (record) => record.kind === 'metric' && record.name === 'identity.authorization.decisions',
      ) as unknown as { labels: Record<string, string> }[];
    const from = decisionsOf().length;
    const revoked = await post(
      root().principal,
      `/api/v1/property-access-grants/${grantId}/revoke`,
      'revokePropertyAccess',
    );
    expect([revoked.status, revoked.data.state]).toEqual([200, 'revoked']);
    expect(
      decisionsOf()
        .slice(from)
        .map((record) => record.labels),
    ).toEqual([{ permission: 'property-access.revoke', result: 'allow' }]);
  });

  test('review R2, D14: the 404-rule visibility probes are not counted as decisions; a successful owner revocation adds no deny', async () => {
    const owner = await activeUser(a());
    const householdId = await householdOf(owner);
    const grantId = await grantToHousehold(householdId);
    const decisionsOf = () =>
      a().identityMetrics.filter(
        (record) => record.kind === 'metric' && record.name === 'identity.authorization.decisions',
      ) as unknown as { labels: Record<string, string> }[];
    const probesOf = () =>
      a()
        .identityMetrics.filter(
          (record) =>
            record.kind === 'metric' && record.name === 'identity.authorization.visibility_checks',
        )
        .map((record) => (record as unknown as { labels: Record<string, string> }).labels);
    const from = decisionsOf().length;
    const fromProbes = probesOf().length;
    const revoked = await post(
      owner.principal,
      `/api/v1/property-access-grants/${grantId}/revoke`,
      'revokePropertyAccess',
    );
    expect([revoked.status, revoked.data.state]).toEqual([200, 'revoked']);
    // only the pipeline's own decision is counted: property-access.revoke, allowed
    expect(
      decisionsOf()
        .slice(from)
        .map((record) => record.labels),
    ).toEqual([{ permission: 'property-access.revoke', result: 'allow' }]);
    // the probes are observable on their own instrument: the owner may see the household
    expect(probesOf().slice(fromProbes)).toEqual([
      { permission: 'household.read', result: 'allow' },
    ]);
  });

  test('AC-08: a SUSPENDED homeowner keeps its context, closure and consent withdrawal and is 403 elsewhere', async () => {
    const user = await activeUser(a());
    const householdId = await householdOf(user);
    // review R1: a consent the user holds, so the recovery withdrawal has something to withdraw
    const granted = await post(
      user.principal,
      '/api/v1/me/consents/marketing/grant',
      'grantConsent',
      {
        policy_or_terms_version: 'privacy-2026-11',
      },
    );
    expect([granted.status, granted.data.status]).toEqual([200, 'GRANTED']);
    const suspended = await post(
      root().principal,
      `/api/v1/manage/users/${user.userId}/suspend`,
      'suspendUser',
      { expected_version: user.version, reason: 'Recovery check' },
    );
    expect(suspended.status).toBe(200);
    const context = await get(user.principal, '/api/v1/me', 'getCurrentUserContext');
    expect([context.status, context.data.account_status]).toEqual([200, 'SUSPENDED']);
    const before = await snapshot();
    for (const [operationId, path] of [
      ['getPermissions', '/api/v1/me/permissions'],
      ['getEffectiveConsent', '/api/v1/me/consents'],
      ['getPropertyAccess', '/api/v1/me/property-access'],
    ] as const) {
      expect(codeAndStatus(await get(user.principal, path, operationId))).toEqual([
        403,
        'AUTH_FORBIDDEN',
      ]);
    }
    expect(
      codeAndStatus(await post(user.principal, '/api/v1/households', 'createHousehold')),
    ).toEqual([403, 'AUTH_FORBIDDEN']);
    // a suspended owner no longer sees its household (the 404 rule)
    expect(
      codeAndStatus(await get(user.principal, `/api/v1/households/${householdId}`, 'getHousehold')),
    ).toEqual([404, 'IDENTITY_HOUSEHOLD_NOT_FOUND']);
    expect(await snapshot()).toEqual(before);
    // the recovery keys pass authorisation (R18)
    const withdrawn = await post(
      user.principal,
      '/api/v1/me/consents/marketing/withdraw',
      'withdrawConsent',
      {},
    );
    // review R1: the withdrawal is authorised and applied, end to end through the real authoriser
    expect([withdrawn.status, withdrawn.data.status]).toEqual([200, 'WITHDRAWN']);
    const marketing = await a().application.queries.getEffectiveConsent(user.userId);
    expect(JSON.stringify(marketing)).toContain('WITHDRAWN');
    const closed = await post(user.principal, '/api/v1/me/close', 'closeOwnAccount', {
      expected_version: suspended.data.version,
    });
    expect([closed.status, closed.data.account_status]).toEqual([200, 'CLOSED']);
    // CLOSED keeps only its own context
    const after = await get(user.principal, '/api/v1/me', 'getCurrentUserContext');
    expect([after.status, after.data.account_status]).toEqual([200, 'CLOSED']);
  });

  test('AC-09, D14: an authoriser that cannot read its data answers 503 AUTH_AUTHORIZER_UNAVAILABLE, counted, with nothing written', async () => {
    const user = await activeUser(a());
    a().faults.onStatement((sql) => {
      if (sql.includes('FROM identity.permissions WHERE key = $1')) {
        throw new Error('injected permission lookup failure');
      }
    });
    const before = await snapshot();
    const failed = await get(user.principal, '/api/v1/me/consents', 'getEffectiveConsent');
    expect(codeAndStatus(failed)).toEqual([503, 'AUTH_AUTHORIZER_UNAVAILABLE']);
    expect(failed.body.error).toMatchObject({ retryable: true });
    const mutation = await post(user.principal, '/api/v1/households', 'createHousehold');
    expect(codeAndStatus(mutation)).toEqual([503, 'AUTH_AUTHORIZER_UNAVAILABLE']);
    a().faults.onStatement(undefined);
    expect(await snapshot()).toEqual(before);
    const unavailable = a().identityMetrics.filter(
      (record) =>
        record.kind === 'metric' &&
        record.name === 'identity.authorization.decisions' &&
        (record as { labels?: Record<string, string> }).labels?.result === 'unavailable',
    );
    expect(unavailable.length).toBeGreaterThanOrEqual(2);
    // the next request is decided from current data again
    const recovered = await get(user.principal, '/api/v1/me/consents', 'getEffectiveConsent');
    expect(recovered.status).toBe(200);
  });
});
