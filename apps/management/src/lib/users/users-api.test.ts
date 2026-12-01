import { describe, expect, it } from 'vitest';

import { keyOf, ok, problem, setup } from '../test-api';
import {
  assignRole,
  changeAccount,
  decideChange,
  findUsers,
  proposeChange,
  readAssignments,
  readProposals,
  readRoles,
  readUsers,
  revealContacts,
  revokeRole,
} from './users-api';

/**
 * The access calls through the real `@fixora/api-client` and session controller (FIX-MGMT-012 D-2,
 * D-3): the path, method, query, body and `Idempotency-Key` the server would receive.
 */
const BASE = 'https://api.example.test/api/v1/manage';
const USER = '70000000-0000-4000-8000-000000000001';
const ASSIGNMENT = '71000000-0000-4000-8000-000000000001';
const REQUEST = '72000000-0000-4000-8000-000000000001';
const AFTER = '70000000-0000-4000-8000-000000000009';
const account = { user_id: USER, account_status: 'SUSPENDED', version: 3 };

describe('the access reads (FIX-MGMT-012 D-2)', () => {
  it('sends each read with its query and no key; the email goes in a body, never in the URL', async () => {
    const { deps, seen } = await setup([
      ok({ roles: [] }),
      ok({ users: [], next_after: null }),
      ok({ users: [], next_after: null }),
      ok({ users: [] }),
      ok({ role_assignments: [], next_after: null }),
      ok({ role_change_requests: [], next_after: null }),
    ]);
    await readRoles(deps);
    await readUsers(deps, { status: '', roleKey: '' }, undefined);
    await readUsers(deps, { status: 'SUSPENDED', roleKey: 'ops_agent' }, AFTER);
    await findUsers(deps, 'Person@Example.test');
    await readAssignments(deps, USER);
    await readProposals(deps);
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['GET', `${BASE}/roles`, undefined],
      ['GET', `${BASE}/users`, undefined],
      ['GET', `${BASE}/users?status=SUSPENDED&role_key=ops_agent&after=${AFTER}`, undefined],
      ['POST', `${BASE}/user-lookups/email`, { email: 'Person@Example.test' }],
      ['GET', `${BASE}/role-assignments?user_id=${USER}&include_revoked=true`, undefined],
      ['GET', `${BASE}/role-change-requests?status=PROPOSED`, undefined],
    ]);
    expect(seen.map(keyOf)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(seen[3]?.url).not.toContain('Example');
  });

  it('a reveal refused for a fresh sign-in goes to the step-up and is never renewed and resent', async () => {
    const { deps, seen } = await setup([problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED')]);
    const result = await revealContacts(deps, USER, 'Case follow-up');
    expect(result).toMatchObject({ ok: false, refusal: { effect: 'step_up' } });
    expect(seen).toHaveLength(1);
  });

  it('the reveal is a POST with the reason and no key', async () => {
    const { deps, seen } = await setup([ok({ user_id: USER, contact_addresses: [] })]);
    await revealContacts(deps, USER, 'Case follow-up');
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${BASE}/users/${USER}/contact-details/reveal`, { reason: 'Case follow-up' }],
    ]);
    expect(keyOf(seen[0])).toBeUndefined();
  });
});

describe('the access commands (FIX-MGMT-012 D-3 to D-6)', () => {
  it('sends each command with its body and a key of its own', async () => {
    const { deps, seen } = await setup([
      ok(
        {
          role_assignment_id: ASSIGNMENT,
          user_id: USER,
          role_key: 'homeowner',
          scope: { type: 'platform' },
        },
        201,
      ),
      ok({ role_assignment_id: ASSIGNMENT, state: 'revoked' }),
      ok({}, 201),
      ok({}, 201),
      ok({}),
      ok({}),
      ok(account),
      ok({ ...account, account_status: 'ACTIVE' }),
      ok({
        ...account,
        account_status: 'CLOSED',
        ended_memberships: [],
        promotions: [],
        ended_organization_memberships: [],
      }),
    ]);
    await assignRole(deps, USER, {
      role_key: 'homeowner',
      scope: { type: 'platform' },
      reason: 'Support',
    });
    await revokeRole(deps, ASSIGNMENT, 'Left');
    await proposeChange(deps, { kind: 'assign', userId: USER, roleKey: 'ops_agent' }, 'New hire');
    await proposeChange(deps, { kind: 'revoke', assignmentId: ASSIGNMENT }, 'Left the team');
    await decideChange(deps, 'approve', REQUEST, 'Checked');
    await decideChange(deps, 'decline', REQUEST, 'Not needed');
    await changeAccount(deps, 'suspend', USER, 2, 'Abuse report');
    await changeAccount(deps, 'reinstate', USER, 3, 'Resolved');
    await changeAccount(deps, 'close', USER, 4, 'Asked by the person');
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      [
        'POST',
        `${BASE}/users/${USER}/role-assignments`,
        { role_key: 'homeowner', scope: { type: 'platform' }, reason: 'Support' },
      ],
      ['POST', `${BASE}/role-assignments/${ASSIGNMENT}/revoke`, { reason: 'Left' }],
      [
        'POST',
        `${BASE}/role-change-requests`,
        { kind: 'assign', user_id: USER, role_key: 'ops_agent', reason: 'New hire' },
      ],
      [
        'POST',
        `${BASE}/role-change-requests`,
        { kind: 'revoke', role_assignment_id: ASSIGNMENT, reason: 'Left the team' },
      ],
      ['POST', `${BASE}/role-change-requests/${REQUEST}/approve`, { reason: 'Checked' }],
      ['POST', `${BASE}/role-change-requests/${REQUEST}/decline`, { reason: 'Not needed' }],
      ['POST', `${BASE}/users/${USER}/suspend`, { expected_version: 2, reason: 'Abuse report' }],
      ['POST', `${BASE}/users/${USER}/reinstate`, { expected_version: 3, reason: 'Resolved' }],
      [
        'POST',
        `${BASE}/users/${USER}/close`,
        { expected_version: 4, reason: 'Asked by the person' },
      ],
    ]);
    const keys = seen.map(keyOf);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(keys).size).toBe(9);
  });

  it('a command refused for a fresh sign-in is sent again with the same key and body', async () => {
    const { deps, seen } = await setup([
      problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED'),
      ok({
        ...account,
        account_status: 'CLOSED',
        ended_memberships: [],
        promotions: [],
        ended_organization_memberships: [],
      }),
    ]);
    const first = await changeAccount(deps, 'close', USER, 4, 'Asked by the person');
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.refusal.effect).toBe('step_up');
    await changeAccount(deps, 'close', USER, 4, 'Asked by the person');
    expect(keyOf(seen[1])).toBe(keyOf(seen[0]));
    expect(seen[1]?.body).toEqual(seen[0]?.body);
  });

  it('a staff role given directly is refused with the second-person code, shown in plain words', async () => {
    const { deps } = await setup([problem(409, 'IDENTITY_SECOND_PERSON_REQUIRED')]);
    const result = await assignRole(deps, USER, {
      role_key: 'ops_agent',
      scope: { type: 'platform' },
      reason: 'x',
    });
    expect(result).toMatchObject({ ok: false, refusal: { id: 'second_person', effect: 'keep' } });
  });
});
