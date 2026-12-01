import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-OPS-002 Part 2 over the real pipeline, PostgreSQL, the real Customer & Identity `Authorizer`
 * and the real manual-action ports over the real Fulfillment and Service Execution applications
 * (plan section 10):
 *
 * - a `platform_admin` proposes, authorizes and executes a takeover; the claim answers 202
 *   `EXECUTING`, and the owning domain's refusal (the request does not exist) leaves it `REJECTED`
 *   with the owning code, nothing written in Fulfillment;
 * - an idempotent replay of the execute answers the stored 202 and calls nothing again;
 * - D-26: a person holding the three manual-action keys but not the kind's owning key is refused
 *   the execute (403) before any transaction, and the action stays `AUTHORIZED`;
 * - D-28: the execute needs a sign-in within 15 minutes;
 * - an `ops_agent` holds the three manual-action keys (founder round 34, G-OPS-002-5 option B): it
 *   proposes, authorizes and executes a takeover (it holds `dispatch.assign`), and is refused the
 *   execute of a kind whose owning key it does not hold.
 */
const BASE = '/api/v1/manage/ops';

describe('FIX-OPS-002 Part 2: the manual-action routes', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let admin: Principal;
  let adminId = '';
  let partial: Principal;
  let opsAgent: Principal;

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 AND NOT EXISTS (SELECT 1 FROM identity.role_assignments x WHERE x.user_id = $1 AND x.role_id = r.id AND x.revoked_at IS NULL) RETURNING id",
      [userId, roleKey],
    );
  }

  const call = (
    principal: Principal,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    key?: string,
  ) =>
    a().call({
      operationId,
      method,
      path: `${BASE}${path}`,
      principal,
      ...(body === undefined ? {} : { body }),
      ...(key === undefined ? {} : { key }),
    });

  interface View {
    id: string;
    state: string;
    version: number;
    outcome_code: string | null;
  }
  const actionOf = (data: Record<string, unknown>) => data.manual_action as View;
  const caseOf = (data: Record<string, unknown>) => data.case as { id: string; version: number };

  async function openCase(principal: Principal) {
    const created = await call(principal, 'createOpsCase', 'POST', '/cases', {
      case_kind: 'DISPATCH',
      subject_type: 'SERVICE_REQUEST',
      subject_id: randomUUID(),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return caseOf(created.data);
  }

  async function proposeAndAuthorize(
    principal: Principal,
    kind = 'DISPATCH_TAKEOVER',
    targetType = 'SERVICE_REQUEST',
    reason = 'CUSTOMER_REQUEST',
  ) {
    const opened = await openCase(principal);
    const proposed = await call(
      principal,
      'proposeOpsManualAction',
      'POST',
      `/cases/${opened.id}/manual-actions`,
      {
        action_kind: kind,
        target_type: targetType,
        target_id: randomUUID(),
        reason_code: reason,
        expected_version: opened.version,
      },
    );
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    const action = actionOf(proposed.data);
    expect(action.state).toBe('PROPOSED');
    expect(caseOf(proposed.data).version).toBe(opened.version + 1);
    const authorized = await call(
      principal,
      'authorizeOpsManualAction',
      'POST',
      `/manual-actions/${action.id}/authorization`,
      { expected_version: action.version },
    );
    expect(authorized.status, JSON.stringify(authorized.body)).toBe(200);
    return { caseId: opened.id, action: actionOf(authorized.data) };
  }

  const actionRow = async (id: string) =>
    (
      await a().admin.rows<{ state: string; version: number; outcome_code: string | null }>(
        'SELECT state, version, outcome_code FROM operations.manual_actions WHERE id = $1',
        [id],
      )
    )[0];

  /** The after-commit step runs after the answer: wait until the action leaves EXECUTING. */
  async function settled(id: string) {
    for (let i = 0; i < 100; i += 1) {
      const row = await actionRow(id);
      if (row?.state !== 'EXECUTING') return row;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return actionRow(id);
  }

  const auditActions = async (actionId: string) =>
    (
      await a().admin.rows<{ action: string }>(
        "SELECT action FROM platform.audit_events WHERE resource_type = 'manual_action' AND resource_id = $1 ORDER BY occurred_at, audit_id",
        [actionId],
      )
    ).map((r) => r.action);

  beforeAll(async () => {
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    api = await startIdentityApi({
      sessions: {
        // two factors and a staff session within 8 hours, but no sign-in within 15 minutes
        stale: {
          authenticatedAt: hourAgo,
          factors: ['email_code', 'totp'],
          emailVerified: false,
          sessionStartedAt: hourAgo,
        },
      },
    });
    const first = await activeUser(a());
    admin = first.principal;
    adminId = first.userId;
    await assignRole(adminId, 'platform_admin');
    // a staff role holding the case keys and the three manual-action keys, and no owning key
    await a().admin.rows(
      "INSERT INTO identity.roles (key, kind, scope_type) VALUES ('test_manual_actions', 'staff', 'platform') ON CONFLICT (key) DO NOTHING RETURNING id",
    );
    await a().admin.rows(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p WHERE r.key = 'test_manual_actions' AND (p.key LIKE 'ops-manual-action.%' OR p.key LIKE 'ops-case.%') ON CONFLICT DO NOTHING RETURNING role_id",
    );
    const second = await activeUser(a());
    partial = second.principal;
    await assignRole(second.userId, 'test_manual_actions');
    const third = await activeUser(a());
    opsAgent = third.principal;
    await assignRole(third.userId, 'ops_agent');
    a().authorizer.useReal();
  }, 120_000);

  afterAll(async () => {
    await api?.close();
  });

  test('propose, authorize, execute: the claim answers 202 EXECUTING, the owning refusal leaves it REJECTED, and a replay calls nothing', async () => {
    const { caseId, action } = await proposeAndAuthorize(admin);
    expect(action).toMatchObject({ state: 'AUTHORIZED', version: 2 });
    const key = randomUUID();
    const executed = await call(
      admin,
      'executeOpsManualAction',
      'POST',
      `/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
      key,
    );
    expect(executed.status, JSON.stringify(executed.body)).toBe(202);
    expect(actionOf(executed.data)).toMatchObject({ state: 'EXECUTING', version: 3 });

    // the takeover names a request Fulfillment does not hold: its refusal, nothing committed there
    const row = await settled(action.id);
    expect(row).toMatchObject({
      state: 'REJECTED',
      outcome_code: 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND',
    });
    const history = await call(
      admin,
      'getOpsCaseManualActions',
      'GET',
      `/cases/${caseId}/manual-actions`,
    );
    expect((history.data.manual_actions as View[]).map((v) => v.state)).toEqual(['REJECTED']);
    expect(await auditActions(action.id)).toEqual([
      'operations.manual-action.proposed',
      'operations.manual-action.authorized',
      'operations.manual-action.execution-started',
      'operations.manual-action.rejected',
    ]);

    // the same key replays the stored 202 and runs neither the claim nor the call again
    const replay = await call(
      admin,
      'executeOpsManualAction',
      'POST',
      `/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
      key,
    );
    expect(replay.status).toBe(202);
    expect(actionOf(replay.data).state).toBe('EXECUTING');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await auditActions(action.id)).length).toBe(4);
    expect((await actionRow(action.id))?.state).toBe('REJECTED');
  });

  test('a second execute with a new key meets the moved action and calls nothing', async () => {
    const { action } = await proposeAndAuthorize(admin);
    const first = await call(
      admin,
      'executeOpsManualAction',
      'POST',
      `/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
    );
    expect(first.status).toBe(202);
    await settled(action.id);
    const current = await actionRow(action.id);
    const again = await call(
      admin,
      'executeOpsManualAction',
      'POST',
      `/manual-actions/${action.id}/execution`,
      { expected_version: current?.version ?? 0 },
    );
    expect([again.status, again.code]).toEqual([409, 'OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED']);
    expect(
      (await auditActions(action.id)).filter(
        (x) => x === 'operations.manual-action.execution-started',
      ),
    ).toHaveLength(1);
  });

  test('D-26: holding the manual-action keys without the kind’s owning key is refused the execute, nothing written', async () => {
    const { action } = await proposeAndAuthorize(
      partial,
      'WORK_ORDER_STAFF_CLOSE',
      'WORK_ORDER',
      'OTHER',
    );
    const refused = await call(
      partial,
      'executeOpsManualAction',
      'POST',
      `/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
    );
    expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(await actionRow(action.id)).toMatchObject({ state: 'AUTHORIZED', version: 2 });
    expect(await auditActions(action.id)).toEqual([
      'operations.manual-action.proposed',
      'operations.manual-action.authorized',
    ]);
  });

  test('D-28: the execute is a power action: a sign-in older than 15 minutes is refused', async () => {
    const { action } = await proposeAndAuthorize(admin);
    const refused = await call(
      sessionAs(admin, 'stale'),
      'executeOpsManualAction',
      'POST',
      `/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
    );
    expect([refused.status, refused.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    expect((await actionRow(action.id))?.state).toBe('AUTHORIZED');
  });

  test('founder round 34 item 4: a takeover reason outside the list Fulfillment enforces is refused at propose, nothing written', async () => {
    const opened = await openCase(admin);
    const before = await a().admin.rows(
      'SELECT id FROM operations.manual_actions WHERE ops_case_id = $1',
      [opened.id],
    );
    const refused = await call(
      admin,
      'proposeOpsManualAction',
      'POST',
      `/cases/${opened.id}/manual-actions`,
      {
        action_kind: 'DISPATCH_TAKEOVER',
        target_type: 'SERVICE_REQUEST',
        target_id: randomUUID(),
        reason_code: 'ASSIGNEE_SUSPENDED',
        expected_version: opened.version,
      },
    );
    expect([refused.status, refused.code]).toEqual([400, 'OPERATIONS_REQUEST_INVALID']);
    expect(
      await a().admin.rows('SELECT id FROM operations.manual_actions WHERE ops_case_id = $1', [
        opened.id,
      ]),
    ).toEqual(before);
    // a kind whose owning command takes no closed list keeps the machine's check only
    const other = await call(
      admin,
      'proposeOpsManualAction',
      'POST',
      `/cases/${opened.id}/manual-actions`,
      {
        action_kind: 'WORK_ORDER_STAFF_CLOSE',
        target_type: 'WORK_ORDER',
        target_id: randomUUID(),
        reason_code: 'OTHER',
        expected_version: opened.version,
      },
    );
    expect(other.status, JSON.stringify(other.body)).toBe(201);
  });

  test('an unknown action is 404 on the execute, before any transaction', async () => {
    const refused = await call(
      admin,
      'executeOpsManualAction',
      'POST',
      `/manual-actions/${randomUUID()}/execution`,
      { expected_version: 1 },
    );
    expect([refused.status, refused.code]).toEqual([404, 'OPERATIONS_MANUAL_ACTION_NOT_FOUND']);
  });

  test('G-OPS-002-5 option B: an ops_agent proposes, authorizes and executes a takeover', async () => {
    const { action } = await proposeAndAuthorize(opsAgent);
    expect(action).toMatchObject({ state: 'AUTHORIZED', version: 2 });
    const executed = await call(
      opsAgent,
      'executeOpsManualAction',
      'POST',
      `/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
    );
    expect(executed.status, JSON.stringify(executed.body)).toBe(202);
    expect(actionOf(executed.data)).toMatchObject({ state: 'EXECUTING', version: 3 });
    // the owning domain answers (the request does not exist), so the key and the owning key held
    expect(await settled(action.id)).toMatchObject({
      state: 'REJECTED',
      outcome_code: 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND',
    });
  });

  test('G-OPS-002-5 option B: an ops_agent without the kind’s owning key is refused the execute', async () => {
    const { action } = await proposeAndAuthorize(
      opsAgent,
      'WORK_ORDER_STAFF_CLOSE',
      'WORK_ORDER',
      'OTHER',
    );
    const refused = await call(
      opsAgent,
      'executeOpsManualAction',
      'POST',
      `/manual-actions/${action.id}/execution`,
      { expected_version: action.version },
    );
    expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect((await actionRow(action.id))?.state).toBe('AUTHORIZED');
  });
});
