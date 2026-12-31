import { randomUUID } from 'node:crypto';

import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  rowCounts,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-ID-009 through the real pipeline, PostgreSQL and the real Customer & Identity `Authorizer`
 * (plan decisions D-2 to D-15; founder round 23, OD-W8-03 B, OD-W8-04 B, OD-W8-06 A):
 *
 * - every new route refuses an anonymous caller (401) and a homeowner (403), and an operations agent
 *   (403) every route but listUsers, getUser and the reveal (founder round 33, OD-ID-009-01 C),
 *   with nothing written (identity, audit, idempotency and outbox rows counted);
 * - the reveal is a power action with a required reason (founder round 33, OD-ID-009-02 point 2),
 *   for an administrator and an operations agent alike; the reason is in the audit row only;
 * - an administrator's reads answer identifiers, status and assignments only; the reveal alone
 *   answers the address and writes exactly one audit row; no audit row, request log line or
 *   idempotency record holds the address;
 * - a staff role change is refused for its proposer and applied by a second administrator; the
 *   one-person assignRole of a staff role is refused; the operations agent it creates holds the
 *   dispatch keys and none of the administration keys;
 * - account closure stays one person, with a reason and a sign-in within 15 minutes.
 */

const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  'not-recent': {
    authenticatedAt: minutes(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(20),
  },
} as const;

interface Account {
  readonly principal: Principal;
  readonly userId: string;
  readonly version: number;
}

describe('FIX-ID-009 staff administration reads and staff role changes through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let adminA: Account;
  let adminB: Account;
  let agent: Account;
  let homeowner: Account;
  let person: Account;
  const address = `person-${randomUUID()}@example.test`;

  const grantRole = async (userId: string, roleKey: string) =>
    a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = $2 RETURNING id",
      [userId, roleKey],
    );
  /** No verifier is composed yet (OD-ID-008-01), so the row takes the state the verifier would give. */
  const verifyAddress = async (userId: string) => {
    expect(
      await a().admin.rows(
        "UPDATE identity.contact_addresses SET state = 'VERIFIED', verified_at = now(), version = version + 1 WHERE user_id = $1 AND state = 'UNVERIFIED' RETURNING id",
        [userId],
      ),
    ).toHaveLength(1);
  };
  const snapshot = async () => rowCounts(a().admin);
  const auditCount = async () => (await snapshot()).audit;

  /** The nine FIX-ID-009 operations and the FIX-MGMT-012 role catalog, each as one call for `principal`. */
  const calls = (requestId: string, userId: string) =>
    [
      ['listUsers', 'GET', '/api/v1/manage/users', undefined],
      ['getUser', 'GET', `/api/v1/manage/users/${userId}`, undefined],
      ['findUsersByEmail', 'POST', '/api/v1/manage/user-lookups/email', { email: address }],
      [
        'revealUserContactDetails',
        'POST',
        `/api/v1/manage/users/${userId}/contact-details/reveal`,
        { reason: 'Case follow-up' },
      ],
      ['listRoleAssignments', 'GET', '/api/v1/manage/role-assignments', undefined],
      ['listRoleChangeRequests', 'GET', '/api/v1/manage/role-change-requests', undefined],
      [
        'proposeRoleChange',
        'POST',
        '/api/v1/manage/role-change-requests',
        { kind: 'assign', user_id: userId, role_key: 'ops_agent', reason: 'r' },
      ],
      [
        'approveRoleChange',
        'POST',
        `/api/v1/manage/role-change-requests/${requestId}/approve`,
        { reason: 'r' },
      ],
      [
        'declineRoleChange',
        'POST',
        `/api/v1/manage/role-change-requests/${requestId}/decline`,
        { reason: 'r' },
      ],
      ['listRoles', 'GET', '/api/v1/manage/roles', undefined],
    ] as const;
  const IDEMPOTENT = new Set(['proposeRoleChange', 'approveRoleChange', 'declineRoleChange']);
  /** Founder round 33 (OD-ID-009-01 option C): what an operations agent may call. */
  const OPS_AGENT_ALLOWED = new Set(['listUsers', 'getUser', 'revealUserContactDetails']);
  const send = (
    principal: Principal | undefined,
    [operationId, method, path, body]: ReturnType<typeof calls>[number],
  ): Promise<CallResult> =>
    a().call({
      operationId,
      method,
      path,
      ...(principal === undefined ? {} : { principal }),
      ...(body === undefined ? {} : { body }),
      ...(IDEMPOTENT.has(operationId) ? {} : { key: null }),
    });

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    adminA = await activeUser(api);
    adminB = await activeUser(api);
    agent = await activeUser(api);
    homeowner = await activeUser(api);
    person = await activeUser(api);
    await grantRole(adminA.userId, 'platform_admin');
    await grantRole(adminB.userId, 'platform_admin');
    await grantRole(agent.userId, 'ops_agent');
    // the person's own address, set through their own command (FIX-ID-008)
    const started = api;
    await runWithContext({ correlation_id: randomUUID() }, () =>
      started.database.transaction((tx) =>
        started.application.commands.setContactAddress(tx, {
          actor: { type: 'user', userId: person.userId },
          channel: 'email',
          body: { address },
        }),
      ),
    );
    api.authorizer.useReal();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('D-4, D-5: every new route refuses anonymous (401) and a homeowner (403), an operations agent (403) all but the three of option C, and writes nothing', async () => {
    const before = await snapshot();
    for (const entry of calls(randomUUID(), person.userId)) {
      expect((await send(undefined, entry)).status, `${entry[0]} anonymous`).toBe(401);
      for (const [who, account] of [
        ['homeowner', homeowner],
        ['ops_agent', agent],
      ] as const) {
        if (who === 'ops_agent' && OPS_AGENT_ALLOWED.has(entry[0])) continue;
        const answered = await send(account.principal, entry);
        expect([answered.status, answered.code], `${entry[0]} ${who}`).toEqual([
          403,
          'AUTH_FORBIDDEN',
        ]);
      }
    }
    expect(await snapshot()).toEqual(before);
  });

  test('D-6 to D-9: an administrator reads identifiers only; the reveal alone answers the address and writes one audit row; no log line, audit row or stored response holds it', async () => {
    a().sink.clear();
    const run = calls(randomUUID(), person.userId);
    const listed = await send(adminA.principal, run[0]);
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain(address);
    const read = await send(adminA.principal, run[1]);
    expect(read.status).toBe(200);
    expect(read.data).toMatchObject({ user_id: person.userId, status: 'ACTIVE' });
    expect(JSON.stringify(read.body)).not.toContain(address);
    // G-ID-009-6
    const notYet = await send(adminA.principal, run[2]);
    expect([notYet.status, notYet.data.users]).toEqual([200, []]);
    const shown = await send(adminA.principal, run[3]);
    expect(shown.data.contact_addresses).toEqual([
      { channel: 'email', address, state: 'UNVERIFIED', verified_at: null },
    ]);
    await verifyAddress(person.userId);
    const found = await send(adminA.principal, run[2]);
    expect(found.status).toBe(200);
    expect((found.data.users as { user_id: string }[]).map((user) => user.user_id)).toEqual([
      person.userId,
    ]);
    expect(JSON.stringify(found.body)).not.toContain(address);

    const before = await auditCount();
    const revealed = await send(adminA.principal, run[3]);
    expect(revealed.status).toBe(200);
    expect(revealed.data).toEqual({
      user_id: person.userId,
      contact_addresses: [
        { channel: 'email', address, state: 'VERIFIED', verified_at: expect.any(String) as string },
      ],
    });
    expect(await auditCount()).toBe(before + 1);
    const [entry] = await a().admin.rows<{
      action: string;
      actor_id: string;
      resource_id: string;
      reason: string;
    }>(
      'SELECT action, actor_id, resource_id, reason FROM platform.audit_events ORDER BY occurred_at DESC, audit_id DESC LIMIT 1',
    );
    expect(entry).toEqual({
      action: 'identity.user.contact_reveal',
      actor_id: adminA.userId,
      resource_id: person.userId,
      reason: 'Case follow-up',
    });

    const audits = await a().admin.rows('SELECT * FROM platform.audit_events');
    expect(JSON.stringify(audits)).not.toContain(address);
    const stored = await a().admin.rows('SELECT * FROM platform.idempotency_records');
    expect(JSON.stringify(stored)).not.toContain(address);
    const outbox = await a().admin.rows('SELECT * FROM platform.outbox_events');
    expect(JSON.stringify(outbox)).not.toContain(address);
    expect(JSON.stringify(a().sink.records)).not.toContain(address);
  });

  test('D-10 to D-14: a staff role change is refused for its proposer and applied by a second administrator; one-person assignRole of a staff role is refused', async () => {
    const subject = await activeUser(a());
    const direct = await a().call({
      operationId: 'assignRole',
      method: 'POST',
      path: `/api/v1/manage/users/${subject.userId}/role-assignments`,
      principal: adminA.principal,
      body: { role_key: 'ops_agent', scope: { type: 'platform' }, reason: 'One person' },
    });
    expect([direct.status, direct.code]).toEqual([409, 'IDENTITY_SECOND_PERSON_REQUIRED']);

    const proposed = await a().call({
      operationId: 'proposeRoleChange',
      method: 'POST',
      path: '/api/v1/manage/role-change-requests',
      principal: adminA.principal,
      body: { kind: 'assign', user_id: subject.userId, role_key: 'ops_agent', reason: 'Joins' },
    });
    expect(proposed.status).toBe(201);
    const requestId = proposed.data.role_change_request_id as string;
    const approve = (principal: Principal) =>
      a().call({
        operationId: 'approveRoleChange',
        method: 'POST',
        path: `/api/v1/manage/role-change-requests/${requestId}/approve`,
        principal,
        body: { reason: 'Second person' },
      });
    const before = await snapshot();
    const self = await approve(adminA.principal);
    expect([self.status, self.code]).toEqual([409, 'IDENTITY_SECOND_PERSON_REQUIRED']);
    // a power action: the second person must have signed in within 15 minutes
    const stale = await approve(sessionAs(adminB.principal, 'not-recent'));
    expect([stale.status, stale.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    expect(await snapshot()).toEqual(before);

    const approved = await approve(adminB.principal);
    expect(approved.status).toBe(200);
    expect(approved.data).toMatchObject({
      status: 'APPROVED',
      proposed_by: adminA.userId,
      decided_by: adminB.userId,
    });
    // the new operations agent holds the dispatch keys and, of the administration reads, only the
    // two of founder round 33 (OD-ID-009-01 C): no email lookup, no role-assignment read
    const listed = await a().call({
      operationId: 'listRoleAssignments',
      method: 'GET',
      path: '/api/v1/manage/role-assignments',
      principal: subject.principal,
    });
    expect([listed.status, listed.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const permissions = await a().call({
      operationId: 'getPermissions',
      method: 'GET',
      path: '/api/v1/me/permissions',
      principal: subject.principal,
    });
    const keys = JSON.stringify(permissions.data);
    expect(keys).toContain('dispatch.assign');
    expect(keys).toContain('credential.verify');
    expect(keys).not.toContain('role.assign');
    expect(keys).not.toContain('user.close');
    // the money keys are staff ones; the homeowner's own payment keys come with registration
    for (const key of [
      'payment.capture',
      'payment.refund',
      'payment.reconcile',
      'policy-version.',
    ]) {
      expect(keys).not.toContain(key);
    }
  });

  test('founder round 33 (OD-ID-009-02 point 2): the reveal needs a reason and a sign-in within 15 minutes, for an administrator and an operations agent; the reason is in the audit row only', async () => {
    const reveal = (principal: Principal, body: unknown) =>
      a().call({
        operationId: 'revealUserContactDetails',
        method: 'POST',
        path: `/api/v1/manage/users/${person.userId}/contact-details/reveal`,
        principal,
        key: null,
        ...(body === undefined ? {} : { body }),
      });
    const reason = `Reveal reason ${randomUUID()}`;
    for (const [who, account] of [
      ['platform_admin', adminA],
      ['ops_agent', agent],
    ] as const) {
      const before = await snapshot();
      a().sink.clear();
      // a JSON body is required at all (the pipeline's 400), and in it a reason (422)
      const noBody = await reveal(account.principal, undefined);
      expect([noBody.status, noBody.code], `${who} no body`).toEqual([
        400,
        'API_BODY_INVALID_JSON',
      ]);
      const noReason = await reveal(account.principal, {});
      expect([noReason.status, noReason.code], `${who} no reason`).toEqual([
        422,
        'IDENTITY_REASON_REQUIRED',
      ]);
      const blank = await reveal(account.principal, { reason: ' ' });
      expect([blank.status, blank.code], `${who} blank`).toEqual([422, 'IDENTITY_REASON_REQUIRED']);
      const stale = await reveal(sessionAs(account.principal, 'not-recent'), { reason });
      expect([stale.status, stale.code], `${who} stale`).toEqual([
        401,
        'AUTH_RECENT_SIGN_IN_REQUIRED',
      ]);
      expect(await snapshot(), who).toEqual(before);
      expect(JSON.stringify([noBody.body, noReason.body, blank.body, stale.body])).not.toContain(
        reason,
      );
      // a refused request's reason (the stale sign-in sent one) reaches no log line either
      expect(JSON.stringify(a().sink.records), `${who} refused`).not.toContain(reason);

      a().sink.clear();
      const revealed = await reveal(account.principal, { reason });
      expect(revealed.status, who).toBe(200);
      expect(revealed.data, who).toMatchObject({ user_id: person.userId });
      expect(await auditCount(), who).toBe(before.audit + 1);
      const [entry] = await a().admin.rows<{ action: string; actor_id: string; reason: string }>(
        'SELECT action, actor_id, reason FROM platform.audit_events ORDER BY occurred_at DESC, audit_id DESC LIMIT 1',
      );
      expect(entry, who).toEqual({
        action: 'identity.user.contact_reveal',
        actor_id: account.userId,
        reason,
      });
      // never in a log line, an error, an event or a stored response
      expect(JSON.stringify(a().sink.records), who).not.toContain(reason);
      expect(
        JSON.stringify(await a().admin.rows('SELECT * FROM platform.outbox_events')),
      ).not.toContain(reason);
      expect(
        JSON.stringify(await a().admin.rows('SELECT * FROM platform.idempotency_records')),
      ).not.toContain(reason);
    }
  });

  test('FIX-MGMT-012 D-2: an administrator reads the role catalog (key, kind, scope type) and one audit row naming the count only', async () => {
    const before = await auditCount();
    const listed = await a().call({
      operationId: 'listRoles',
      method: 'GET',
      path: '/api/v1/manage/roles',
      principal: adminA.principal,
      key: null,
    });
    expect(listed.status).toBe(200);
    const roles = listed.data.roles as {
      role_key: string;
      role_kind: string;
      scope_type: string;
    }[];
    expect(roles).toContainEqual({
      role_key: 'platform_admin',
      role_kind: 'staff',
      scope_type: 'platform',
    });
    expect(roles).toContainEqual({
      role_key: 'ops_agent',
      role_kind: 'staff',
      scope_type: 'platform',
    });
    expect(roles.map((role) => role.role_key)).toEqual(
      [...roles.map((role) => role.role_key)].sort(),
    );
    for (const role of roles)
      expect(Object.keys(role).sort()).toEqual(['role_key', 'role_kind', 'scope_type']);
    expect(await auditCount()).toBe(before + 1);
    const [entry] = await a().admin.rows<{
      action: string;
      actor_id: string;
      after_summary: unknown;
    }>(
      'SELECT action, actor_id, after_summary FROM platform.audit_events ORDER BY occurred_at DESC, audit_id DESC LIMIT 1',
    );
    expect(entry).toEqual({
      action: 'identity.role.list',
      actor_id: adminA.userId,
      after_summary: { count: roles.length },
    });
  });

  test('D-15 (OD-W8-04 B): account closure is one person, with a reason and a sign-in within 15 minutes', async () => {
    const target = await activeUser(a());
    const close = (principal: Principal, body: unknown) =>
      a().call({
        operationId: 'closeUserAccount',
        method: 'POST',
        path: `/api/v1/manage/users/${target.userId}/close`,
        principal,
        body,
      });
    const before = await snapshot();
    const noReason = await close(adminA.principal, { expected_version: target.version });
    expect([noReason.status, noReason.code]).toEqual([422, 'IDENTITY_REASON_REQUIRED']);
    const stale = await close(sessionAs(adminA.principal, 'not-recent'), {
      expected_version: target.version,
      reason: 'Requested by the person',
    });
    expect([stale.status, stale.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    const agentClose = await close(agent.principal, {
      expected_version: target.version,
      reason: 'Requested by the person',
    });
    expect([agentClose.status, agentClose.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(await snapshot()).toEqual(before);
    const closed = await close(adminA.principal, {
      expected_version: target.version,
      reason: 'Requested by the person',
    });
    expect(closed.status).toBe(200);
    expect(closed.data).toMatchObject({ account_status: 'CLOSED' });
  });
});
