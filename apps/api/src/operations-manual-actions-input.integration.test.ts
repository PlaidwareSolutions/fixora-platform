import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { holdLock, holdLockFor } from './test-support/held-lock.js';
import { type Company, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-OPS-006 over the real pipeline, PostgreSQL, the real `Authorizer` and the real manual-action
 * ports over the real Supply and Fulfillment applications (plan section 4):
 *
 * - a credential verify and a credential reject run through Supply's own commands at the version the
 *   proposal recorded, and the credential is changed by Supply, never by Operations;
 * - a credential that changed after the proposal is Supply's `VERSION_CONFLICT`: the action ends
 *   `REJECTED` and the credential is as Supply left it (no silent re-read);
 * - a reject reason outside Supply's list, and an input of any other shape than the kind's, is
 *   refused at the proposal and writes nothing;
 * - the assign carries the recorded technician to Fulfillment, whose refusal ends it `REJECTED`;
 * - the assign reaches Fulfillment's command with the recorded request and technician, and Supply's
 *   own-company rule and Fulfillment's own-row rule hold for the executor;
 * - D-26: the execute of each new kind needs the kind's owning key.
 */
const BASE = '/api/v1/manage/ops';

describe('FIX-OPS-006: manual actions with a recorded input', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;
  let admin: Principal;
  let partial: Principal;

  const call = (
    principal: Principal,
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ) =>
    a().call({
      operationId,
      method,
      path: `${BASE}${path}`,
      principal,
      ...(body === undefined ? {} : { body }),
    });

  interface View {
    id: string;
    state: string;
    version: number;
    outcome_code: string | null;
    recorded_input: Record<string, unknown>;
  }
  const actionOf = (data: Record<string, unknown>) => data.manual_action as View;
  const caseOf = (data: Record<string, unknown>) => data.case as { id: string; version: number };

  async function openCase(
    principal: Principal,
    kind: 'CREDENTIAL' | 'DISPATCH',
    subjectId: string = randomUUID(),
  ) {
    const created = await call(principal, 'createOpsCase', 'POST', '/cases', {
      case_kind: kind,
      subject_type: kind === 'CREDENTIAL' ? 'TECHNICIAN' : 'SERVICE_REQUEST',
      subject_id: subjectId,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return caseOf(created.data);
  }

  const propose = (
    principal: Principal,
    opened: { id: string; version: number },
    body: Record<string, unknown>,
  ) =>
    call(principal, 'proposeOpsManualAction', 'POST', `/cases/${opened.id}/manual-actions`, {
      ...body,
      expected_version: opened.version,
    });

  async function authorized(
    principal: Principal,
    opened: { id: string; version: number },
    body: Record<string, unknown>,
  ): Promise<View> {
    const proposed = await propose(principal, opened, body);
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    const action = actionOf(proposed.data);
    const done = await call(
      principal,
      'authorizeOpsManualAction',
      'POST',
      `/manual-actions/${action.id}/authorization`,
      { expected_version: action.version },
    );
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    return actionOf(done.data);
  }

  const execute = (principal: Principal, action: View) =>
    call(principal, 'executeOpsManualAction', 'POST', `/manual-actions/${action.id}/execution`, {
      expected_version: action.version,
    });

  const actionRow = async (id: string) =>
    (
      await a().admin.rows<{
        state: string;
        outcome_code: string | null;
        recorded_input: Record<string, unknown>;
      }>(
        'SELECT state, outcome_code, recorded_input FROM operations.manual_actions WHERE id = $1',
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

  const credentialRow = async (id: string) =>
    (
      await world.sql<{ status: string; version: number; decision_reason_code: string | null }>(
        'SELECT status, version::int AS version, decision_reason_code FROM supply.credentials WHERE id = $1',
        [id],
      )
    )[0];

  const actionsOfCase = (caseId: string) =>
    a().admin.rows('SELECT id FROM operations.manual_actions WHERE ops_case_id = $1', [caseId]);

  beforeAll(async () => {
    api = await startIdentityApi();
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    // the reviewer is a platform_admin of no company: every key, and never Supply's own-company rule
    admin = world.reviewer.principal;
    // a staff role holding the case keys and the three manual-action keys, and no owning key
    await a().admin.rows(
      "INSERT INTO identity.roles (key, kind, scope_type) VALUES ('test_manual_actions', 'staff', 'platform') ON CONFLICT (key) DO NOTHING RETURNING id",
    );
    await a().admin.rows(
      "INSERT INTO identity.role_permissions (role_id, permission_id) SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p WHERE r.key = 'test_manual_actions' AND (p.key LIKE 'ops-manual-action.%' OR p.key LIKE 'ops-case.%') ON CONFLICT DO NOTHING RETURNING role_id",
    );
    const second = await world.user();
    partial = second.principal;
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = 'test_manual_actions' RETURNING id",
      [second.userId],
    );
  }, 120_000);

  afterAll(async () => {
    await api?.close();
  });

  test('CREDENTIAL_VERIFY: Supply verifies the credential at the recorded version', async () => {
    const technician = await world.technicianAt(company, 'REVIEW');
    const credential = await world.verifyingCredential(company, technician.id);
    const opened = await openCase(admin, 'CREDENTIAL', technician.id);
    const action = await authorized(admin, opened, {
      action_kind: 'CREDENTIAL_VERIFY',
      target_type: 'CREDENTIAL',
      target_id: credential.id,
      reason_code: 'DOCUMENT_CHECKED',
      input: { credential_version: credential.version },
    });
    // what the authorizer approved is what the view shows and the row holds
    expect(action.recorded_input).toEqual({ credential_version: credential.version });
    const executed = await execute(admin, action);
    expect(executed.status, JSON.stringify(executed.body)).toBe(202);
    expect(await settled(action.id)).toEqual({
      state: 'SUCCEEDED',
      outcome_code: 'APPLIED',
      recorded_input: { credential_version: credential.version },
    });
    expect(await credentialRow(credential.id)).toMatchObject({
      status: 'VERIFIED',
      version: credential.version + 1,
    });
    const history = await call(
      admin,
      'getOpsCaseManualActions',
      'GET',
      `/cases/${opened.id}/manual-actions`,
    );
    expect((history.data.manual_actions as View[]).map((v) => [v.state, v.recorded_input])).toEqual(
      [['SUCCEEDED', { credential_version: credential.version }]],
    );
  });

  /** The credential's row, held by somebody else. */
  const held = (id: string) => `SELECT 1 FROM supply.credentials WHERE id = '${id}' FOR UPDATE`;
  const verifyAction = async () => {
    const technician = await world.technicianAt(company, 'REVIEW');
    const credential = await world.verifyingCredential(company, technician.id);
    const opened = await openCase(admin, 'CREDENTIAL', technician.id);
    const body = {
      action_kind: 'CREDENTIAL_VERIFY',
      target_type: 'CREDENTIAL',
      target_id: credential.id,
      reason_code: 'DOCUMENT_CHECKED',
      input: { credential_version: credential.version },
    };
    return { credential, opened, body, action: await authorized(admin, opened, body) };
  };

  test('G-COM-005-62: the credential is held for longer than one wait: Supply is asked again with the same key, and verifies once', async () => {
    const { credential, action } = await verifyAction();
    const free = await holdLockFor(a().database, 4000, held(credential.id));
    expect((await execute(admin, action)).status).toBe(202);
    await free();
    expect(await settled(action.id)).toMatchObject({ state: 'SUCCEEDED', outcome_code: 'APPLIED' });
    expect(await credentialRow(credential.id)).toMatchObject({
      status: 'VERIFIED',
      version: credential.version + 1,
    });
  }, 30_000);

  test('G-COM-005-62: the credential is never free in time: the action ends FAILED, nothing changed, and it can be proposed again', async () => {
    const { credential, opened, body, action } = await verifyAction();
    const before = await credentialRow(credential.id);
    const release = await holdLock(a().database, held(credential.id));
    try {
      expect((await execute(admin, action)).status).toBe(202);
      await expect
        .poll(async () => (await actionRow(action.id))?.state, { timeout: 15_000, interval: 250 })
        .toBe('FAILED');
    } finally {
      await release();
    }
    expect((await actionRow(action.id))?.outcome_code).toBe('DATABASE_SERIALIZATION_FAILURE');
    expect(await credentialRow(credential.id)).toEqual(before);
    const [current] = await a().admin.rows<{ id: string; version: number }>(
      'SELECT id, version::int AS version FROM operations.ops_cases WHERE id = $1',
      [opened.id],
    );
    const again = await authorized(admin, current ?? opened, body);
    expect((await execute(admin, again)).status).toBe(202);
    expect(await settled(again.id)).toMatchObject({ state: 'SUCCEEDED' });
  }, 40_000);

  test('CREDENTIAL_REJECT: Supply rejects it with the action’s reason; a reason outside its list is refused at the proposal', async () => {
    const technician = await world.technicianAt(company, 'REVIEW');
    const credential = await world.verifyingCredential(company, technician.id);
    const opened = await openCase(admin, 'CREDENTIAL', technician.id);
    const body = {
      action_kind: 'CREDENTIAL_REJECT',
      target_type: 'CREDENTIAL',
      target_id: credential.id,
      input: { credential_version: credential.version },
    };
    const refused = await propose(admin, opened, { ...body, reason_code: 'NOT_IN_SUPPLYS_LIST' });
    expect([refused.status, refused.code]).toEqual([400, 'OPERATIONS_REQUEST_INVALID']);
    expect(await actionsOfCase(opened.id)).toEqual([]);

    const action = await authorized(admin, opened, { ...body, reason_code: 'DOCUMENT_EXPIRED' });
    expect((await execute(admin, action)).status).toBe(202);
    expect(await settled(action.id)).toMatchObject({ state: 'SUCCEEDED', outcome_code: 'APPLIED' });
    expect(await credentialRow(credential.id)).toMatchObject({
      status: 'REJECTED',
      decision_reason_code: 'DOCUMENT_EXPIRED',
    });
  });

  test('a credential that changed after the proposal is Supply’s VERSION_CONFLICT: REJECTED, nothing re-read', async () => {
    const technician = await world.technicianAt(company, 'REVIEW');
    const credential = await world.verifyingCredential(company, technician.id);
    const opened = await openCase(admin, 'CREDENTIAL', technician.id);
    const action = await authorized(admin, opened, {
      action_kind: 'CREDENTIAL_REJECT',
      target_type: 'CREDENTIAL',
      target_id: credential.id,
      reason_code: 'DOCUMENT_UNREADABLE',
      input: { credential_version: credential.version },
    });
    // meanwhile a reviewer verifies it on the credential workbench
    const verified = await world.post(
      world.reviewer,
      'verifyCredential',
      `/manage/credentials/${credential.id}/verify`,
      { expected_version: credential.version },
    );
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    const after = await credentialRow(credential.id);
    expect(after?.status).toBe('VERIFIED');

    expect((await execute(admin, action)).status).toBe(202);
    expect(await settled(action.id)).toMatchObject({
      state: 'REJECTED',
      outcome_code: 'VERSION_CONFLICT',
    });
    // the reject the action recorded never ran against the newer credential
    expect(await credentialRow(credential.id)).toEqual(after);
  });

  test.each([
    ['no input', 'CREDENTIAL_VERIFY', 'CREDENTIAL', undefined],
    ['an empty input', 'CREDENTIAL_VERIFY', 'CREDENTIAL', {}],
    ['an extra field', 'CREDENTIAL_VERIFY', 'CREDENTIAL', { credential_version: 1, other: 1 }],
    ['a version that is text', 'CREDENTIAL_VERIFY', 'CREDENTIAL', { credential_version: '1' }],
    ['a version of zero', 'CREDENTIAL_VERIFY', 'CREDENTIAL', { credential_version: 0 }],
    [
      'another kind’s field',
      'CREDENTIAL_VERIFY',
      'CREDENTIAL',
      { assignee_technician_id: randomUUID() },
    ],
    [
      'a technician that is no uuid',
      'DISPATCH_ASSIGN',
      'SERVICE_REQUEST',
      { assignee_technician_id: 'x' },
    ],
    ['an array', 'DISPATCH_ASSIGN', 'SERVICE_REQUEST', [randomUUID()]],
    [
      'input on a kind that takes none',
      'DISPATCH_TAKEOVER',
      'SERVICE_REQUEST',
      { credential_version: 1 },
    ],
  ] as const)(
    'D-2: %s is refused at the proposal and writes nothing',
    async (_name, kind, targetType, input) => {
      const opened = await openCase(
        admin,
        kind.startsWith('CREDENTIAL') ? 'CREDENTIAL' : 'DISPATCH',
      );
      const refused = await propose(admin, opened, {
        action_kind: kind,
        target_type: targetType,
        target_id: randomUUID(),
        // a reason its kind accepts, so the refusal is the input's
        reason_code: kind === 'DISPATCH_ASSIGN' ? 'NO_ELIGIBLE_TECHNICIAN' : 'CUSTOMER_REQUEST',
        ...(input === undefined ? {} : { input }),
      });
      expect([refused.status, refused.code], JSON.stringify(refused.body)).toEqual([
        400,
        'OPERATIONS_REQUEST_INVALID',
      ]);
      expect(JSON.stringify(refused.body)).toContain('input');
      expect(await actionsOfCase(opened.id)).toEqual([]);
    },
  );

  test('DISPATCH_ASSIGN: a reason outside Fulfillment’s approved list is refused at the proposal (G-OPS-006-3)', async () => {
    const opened = await openCase(admin, 'DISPATCH');
    const refused = await propose(admin, opened, {
      action_kind: 'DISPATCH_ASSIGN',
      target_type: 'SERVICE_REQUEST',
      target_id: randomUUID(),
      reason_code: 'CUSTOMER_REQUEST',
      input: { assignee_technician_id: randomUUID() },
    });
    expect([refused.status, refused.code]).toEqual([400, 'OPERATIONS_REQUEST_INVALID']);
    expect(await actionsOfCase(opened.id)).toEqual([]);
  });

  test('DISPATCH_ASSIGN: the recorded technician goes to Fulfillment, whose refusal ends it REJECTED', async () => {
    const technicianId = randomUUID();
    const opened = await openCase(admin, 'DISPATCH');
    const action = await authorized(admin, opened, {
      action_kind: 'DISPATCH_ASSIGN',
      target_type: 'SERVICE_REQUEST',
      target_id: randomUUID(),
      reason_code: 'NO_ELIGIBLE_TECHNICIAN',
      input: { assignee_technician_id: technicianId },
    });
    expect((await execute(admin, action)).status).toBe(202);
    // the request does not exist in Fulfillment: its refusal, nothing committed there
    expect(await settled(action.id)).toEqual({
      state: 'REJECTED',
      outcome_code: 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND',
      recorded_input: { assignee_technician_id: technicianId },
    });
  });

  /** A Fulfillment request waiting for a person, and what the assign could have written about it. */
  async function manualDispatchRequest(): Promise<string> {
    const requestId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'MANUAL_DISPATCH')`,
      [requestId, randomUUID(), randomUUID(), randomUUID()],
    );
    return requestId;
  }
  const requestTrace = async (requestId: string) =>
    JSON.stringify([
      await world.sql(
        'SELECT state, version::int AS version FROM fulfillment.service_requests WHERE id = $1',
        [requestId],
      ),
      await world.sql('SELECT id FROM fulfillment.assignments WHERE service_request_id = $1', [
        requestId,
      ]),
      await world.sql('SELECT id FROM fulfillment.match_candidates WHERE service_request_id = $1', [
        requestId,
      ]),
    ]);
  async function technicianRow(userId: string): Promise<string> {
    const id = randomUUID();
    await world.sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [id, company.id, userId],
    );
    return id;
  }
  const assignOn = (principal: Principal, requestId: string, technicianId: string) =>
    openCase(principal, 'DISPATCH', requestId).then((opened) =>
      authorized(principal, opened, {
        action_kind: 'DISPATCH_ASSIGN',
        target_type: 'SERVICE_REQUEST',
        target_id: requestId,
        reason_code: 'NO_ELIGIBLE_TECHNICIAN',
        input: { assignee_technician_id: technicianId },
      }),
    );

  test('DISPATCH_ASSIGN reaches Fulfillment’s own command for the recorded request and technician: its refusal is REJECTED, nothing written', async () => {
    // this harness composes no eligibility source, so Fulfillment's assign refuses after its own
    // checks (the success is the domain suites' and FIX-VS-009's, with fixture ports)
    const requestId = await manualDispatchRequest();
    const technicianId = await technicianRow((await world.user()).userId);
    const before = await requestTrace(requestId);
    const action = await assignOn(admin, requestId, technicianId);
    expect((await execute(admin, action)).status).toBe(202);
    const row = await settled(action.id);
    expect(row?.state).toBe('REJECTED');
    expect(row?.outcome_code).toMatch(/^FULFILLMENT_ELIGIBILITY_/);
    expect(await requestTrace(requestId)).toBe(before);
  });

  test('DISPATCH_ASSIGN: the executor is the actor and the recorded technician the assignee, so Fulfillment refuses an executor’s own row', async () => {
    const executor = await world.staffUser();
    const ownRow = await technicianRow(executor.userId);
    const requestId = await manualDispatchRequest();
    const before = await requestTrace(requestId);
    // proposed and authorized by another person; the executor's own row is the recorded assignee
    const action = await assignOn(admin, requestId, ownRow);
    expect((await execute(executor.principal, action)).status).toBe(202);
    expect(await settled(action.id)).toMatchObject({
      state: 'REJECTED',
      outcome_code: 'FULFILLMENT_ACTOR_NOT_PERMITTED',
    });
    expect(await requestTrace(requestId)).toBe(before);
  });

  test('DISPATCH_ASSIGN: Fulfillment refuses a person with a tie who only proposed and authorized it (G-FUL-002-3)', async () => {
    const [behind, executor] = [await world.staffUser(), await world.staffUser()];
    const ownRow = await technicianRow(behind.userId);
    const requestId = await manualDispatchRequest();
    const before = await requestTrace(requestId);
    const action = await assignOn(behind.principal, requestId, ownRow);
    expect((await execute(executor.principal, action)).status).toBe(202);
    expect(await settled(action.id)).toMatchObject({
      state: 'REJECTED',
      outcome_code: 'FULFILLMENT_ACTOR_NOT_PERMITTED',
    });
    expect(await requestTrace(requestId)).toBe(before);
  });

  test('Supply’s own-company rule holds for the executor: a technician of the company cannot verify its credential through an action', async () => {
    const executor = await world.staffUser();
    await technicianRow(executor.userId);
    const technician = await world.technicianAt(company, 'REVIEW');
    const credential = await world.verifyingCredential(company, technician.id);
    const before = await credentialRow(credential.id);
    const opened = await openCase(admin, 'CREDENTIAL', technician.id);
    const action = await authorized(admin, opened, {
      action_kind: 'CREDENTIAL_VERIFY',
      target_type: 'CREDENTIAL',
      target_id: credential.id,
      reason_code: 'DOCUMENT_CHECKED',
      input: { credential_version: credential.version },
    });
    expect((await execute(executor.principal, action)).status).toBe(202);
    expect(await settled(action.id)).toMatchObject({
      state: 'REJECTED',
      outcome_code: 'SUPPLY_SELF_APPROVAL_REFUSED',
    });
    expect(await credentialRow(credential.id)).toEqual(before);
  });

  test('a kind that takes no input records an empty object, with or without one sent', async () => {
    const opened = await openCase(admin, 'DISPATCH');
    const proposed = await propose(admin, opened, {
      action_kind: 'DISPATCH_TAKEOVER',
      target_type: 'SERVICE_REQUEST',
      target_id: randomUUID(),
      reason_code: 'CUSTOMER_REQUEST',
      input: {},
    });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    expect(actionOf(proposed.data).recorded_input).toEqual({});
  });

  test.each([
    ['DISPATCH_ASSIGN', 'SERVICE_REQUEST', 'NO_ELIGIBLE_TECHNICIAN', 'assignee_technician_id'],
    ['CREDENTIAL_VERIFY', 'CREDENTIAL', 'DOCUMENT_CHECKED', 'credential_version'],
    ['CREDENTIAL_REJECT', 'CREDENTIAL', 'DOCUMENT_EXPIRED', 'credential_version'],
  ] as const)(
    'D-26: the execute of %s needs its owning key; nothing is written',
    async (kind, targetType, reason, field) => {
      const opened = await openCase(
        partial,
        targetType === 'CREDENTIAL' ? 'CREDENTIAL' : 'DISPATCH',
      );
      const action = await authorized(partial, opened, {
        action_kind: kind,
        target_type: targetType,
        target_id: randomUUID(),
        reason_code: reason,
        input: { [field]: field === 'credential_version' ? 1 : randomUUID() },
      });
      const refused = await execute(partial, action);
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      expect((await actionRow(action.id))?.state).toBe('AUTHORIZED');
    },
  );

  test('the recorded input is audited with the proposal and never changes afterwards', async () => {
    const opened = await openCase(admin, 'CREDENTIAL');
    const proposed = await propose(admin, opened, {
      action_kind: 'CREDENTIAL_VERIFY',
      target_type: 'CREDENTIAL',
      target_id: randomUUID(),
      reason_code: 'DOCUMENT_CHECKED',
      input: { credential_version: 7 },
    });
    const action = actionOf(proposed.data);
    await expect(
      a().admin.rows(
        `UPDATE operations.manual_actions SET recorded_input = '{"credential_version": 8}' WHERE id = $1 RETURNING id`,
        [action.id],
      ),
    ).rejects.toThrow(/constraint was violated/);
    expect((await actionRow(action.id))?.recorded_input).toEqual({ credential_version: 7 });
  });
});
