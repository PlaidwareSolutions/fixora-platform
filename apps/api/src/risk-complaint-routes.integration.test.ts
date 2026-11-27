import { randomUUID } from 'node:crypto';

import {
  complaintCategoriesContextSchema,
  complaintCategoriesPolicy,
  createDeclaredPolicies,
} from '@fixora/domain-trust-risk';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import {
  adminUser,
  admins,
  auditRows,
  counts,
  outboxRows,
  platformAuthorizer,
  walk,
} from './test-support/risk-api.js';

/**
 * FIX-RISK-008 over the real pipeline, PostgreSQL, the real Customer & Identity `Authorizer` and
 * Service Execution's facade on the decision pool (decisions D-4, D-7, D-8, D-10 to D-13):
 *
 * - `POST /api/v1/manage/complaints` is refused for anonymous (401), a homeowner (403) and a staff
 *   member holding only the read key (403), before the work order is read and with nothing written;
 *   a step is refused for a holder of the open key only.
 * - Until an approved list is in force a staff member is refused `COMPLAINT_CATEGORIES_NOT_APPROVED`
 *   (OD-W6-15: none is invented) and nothing is written.
 * - The work order is read from Service Execution: unknown is `COMPLAINT_WORK_ORDER_UNKNOWN`, a
 *   failed read `RISK_INPUT_SOURCE_UNAVAILABLE`; a malformed body is refused before the read.
 * - With a test list in force: 201, one complaint, one audit row, one `COMPLAINT_OPENED`; the same
 *   Idempotency-Key replays the answer and writes nothing more. The five steps walk it to `CLOSED`
 *   with the expected version, `COMPLAINT_RESOLVED` once; a stale version is 409 `VERSION_CONFLICT`,
 *   a step out of order 409 `COMPLAINT_TRANSITION_INVALID`, a missing version 400.
 * - The two reads answer 200 and are audited; an unknown complaint is 404.
 *
 * The list holds opaque test codes in the test database only; no real category exists.
 */

const PATH = '/api/v1/manage/complaints';
const STEPS = [
  ['triage', 'triageComplaint', 'TRIAGED'],
  ['investigate', 'startComplaintInvestigation', 'INVESTIGATING'],
  ['propose-resolution', 'proposeComplaintResolution', 'RESOLUTION_PENDING'],
  ['resolve', 'resolveComplaint', 'RESOLVED'],
  ['close', 'closeComplaint', 'CLOSED'],
] as const;

async function assignPlatform(api: IdentityApi, userId: string): Promise<void> {
  const [role] = await api.admin.rows<{ id: string }>(
    "SELECT r.id FROM identity.roles r JOIN identity.role_permissions rp ON rp.role_id = r.id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key = 'risk.complaint.open' AND r.kind = 'staff' AND r.scope_type = 'platform'",
  );
  if (role === undefined) throw new Error('no platform role holds risk.complaint.open');
  await api.admin.rows(
    "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id",
    [userId, role.id],
  );
}

describe('FIX-RISK-008 the complaint routes', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let staff: Principal;
  let staffId = '';
  let author: Principal;
  let approver: Principal;
  let homeowner: Principal;
  let readOnly: Principal;
  let technician: Principal;
  let workOrderId = '';
  let serviceRequestId = '';

  const body = (change: Record<string, unknown> = {}) => ({
    work_order_id: workOrderId,
    subject_kind: 'CONTRACTOR',
    category_code: 'TEST_CATEGORY_A',
    ...change,
  });
  const open = (principal: Principal | undefined, payload: unknown = body(), key?: string) =>
    a().call({
      operationId: 'openComplaint',
      method: 'POST',
      path: PATH,
      ...(principal === undefined ? {} : { principal }),
      body: payload,
      ...(key === undefined ? {} : { key }),
    });
  const stepCall = (
    principal: Principal,
    complaintId: string,
    path: string,
    operationId: string,
    payload: unknown,
  ) =>
    a().call({
      operationId,
      method: 'POST',
      path: `${PATH}/${complaintId}/${path}`,
      principal,
      body: payload,
    });
  const complaintRows = (id: string) =>
    a().admin.rows<{ id: string }>(
      'SELECT id FROM risk.complaints WHERE work_order_id = $1 ORDER BY created_at',
      [id],
    );

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([
        { definition: complaintCategoriesPolicy, contextSchema: complaintCategoriesContextSchema },
      ]),
      environment: 'staging',
    });
    const first = await adminUser(a());
    staff = first.principal;
    staffId = first.userId;
    author = (await adminUser(a())).principal;
    approver = (await adminUser(a())).principal;
    homeowner = (await adminUser(a())).principal;
    readOnly = (await adminUser(a())).principal;
    // review MINOR-4: a user holding the technician role (organization scope); the real authoriser
    // decides for them, and the technician role holds no complaint key
    const tech = await adminUser(a());
    technician = tech.principal;
    // ADR-0012 R8 (0030 `role_assignments_organization_guard`): an organization-scoped assignment
    // needs an active membership there first, as `e2e-fulfillment.ts` builds a technician
    const organizationId = randomUUID();
    await a().admin.rows(
      'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2) RETURNING id',
      [organizationId, tech.userId],
    );
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = 'technician' RETURNING id",
      [tech.userId, organizationId],
    );
    await assignPlatform(a(), staffId);
    // a work order of Service Execution, by its own columns (references only, no cross-schema key)
    serviceRequestId = randomUUID();
    const [row] = await a().admin.rows<{ id: string }>(
      'INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id) VALUES ($1, $2, $3) RETURNING id',
      [serviceRequestId, randomUUID(), randomUUID()],
    );
    workOrderId = row?.id ?? '';
    a().authorizer.useReal();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('the migration grants the three keys to platform_admin only, bound to no resource type', async () => {
    const holders = await a().admin.rows<{ role: string; key: string }>(
      "SELECT r.key AS role, p.key FROM identity.role_permissions rp JOIN identity.roles r ON r.id = rp.role_id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key LIKE 'risk.complaint.%' ORDER BY r.key, p.key",
    );
    expect(holders).toEqual([
      { role: 'platform_admin', key: 'risk.complaint.advance' },
      { role: 'platform_admin', key: 'risk.complaint.open' },
      { role: 'platform_admin', key: 'risk.complaint.read' },
    ]);
    const household = await a().admin.rows(
      "SELECT 1 FROM identity.household_role_permissions hrp JOIN identity.permissions p ON p.id = hrp.permission_id WHERE p.key LIKE 'risk.complaint.%'",
    );
    expect(household).toEqual([]);
    expect(
      await a().admin.rows(
        "SELECT key, resource_type, recovery_allowed FROM identity.permissions WHERE key LIKE 'risk.complaint.%' ORDER BY key",
      ),
    ).toEqual([
      { key: 'risk.complaint.advance', resource_type: null, recovery_allowed: false },
      { key: 'risk.complaint.open', resource_type: null, recovery_allowed: false },
      { key: 'risk.complaint.read', resource_type: null, recovery_allowed: false },
    ]);
  });

  test('a technician is 403 under the real authoriser: nothing read, nothing written (review MINOR-4)', async () => {
    a().authorizer.useReal();
    for (const call of [
      () => open(technician),
      () =>
        a().call({
          operationId: 'listComplaints',
          method: 'GET',
          path: `${PATH}?work_order_id=${workOrderId}`,
          principal: technician,
        }),
    ]) {
      const before = await counts(a());
      const reads = a().incidentWorkOrder.reads;
      const result = await call();
      expect([result.status, result.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      expect(await counts(a())).toEqual(before);
      expect(a().incidentWorkOrder.reads).toBe(reads);
    }
  });

  test('anonymous is 401, a homeowner, a technician and a read-only holder 403: nothing read, nothing written', async () => {
    a().authorizer.use(
      platformAuthorizer([{ principal: readOnly, keys: ['risk.complaint.read'] }]),
    );
    try {
      for (const [principal, status, code] of [
        [undefined, 401, 'AUTH_REQUIRED'],
        [homeowner, 403, 'AUTH_FORBIDDEN'],
        [technician, 403, 'AUTH_FORBIDDEN'],
        [readOnly, 403, 'AUTH_FORBIDDEN'],
      ] as const) {
        const before = await counts(a());
        const reads = a().incidentWorkOrder.reads;
        const result = await open(principal);
        expect([result.status, result.code]).toEqual([status, code]);
        expect(await counts(a())).toEqual(before);
        expect(a().incidentWorkOrder.reads).toBe(reads);
      }
    } finally {
      a().authorizer.useReal();
    }
  });

  test('until an approved list is in force, a staff member is refused COMPLAINT_CATEGORIES_NOT_APPROVED and nothing is written', async () => {
    const before = await counts(a());
    const result = await open(staff);
    expect([result.status, result.code]).toEqual([422, 'COMPLAINT_CATEGORIES_NOT_APPROVED']);
    expect(await counts(a())).toEqual(before);
    expect(await complaintRows(workOrderId)).toEqual([]);
  });

  describe('with an approved test list in force', () => {
    beforeAll(async () => {
      admins(a(), [author, approver]);
      try {
        await walk(a(), author, approver, complaintCategoriesPolicy.name, {
          body: {
            scope: {},
            values: { categoryCodes: ['TEST_CATEGORY_A', 'TEST_CATEGORY_B'] },
          },
        });
      } finally {
        a().authorizer.useReal();
      }
    });

    test('a malformed body is RISK_REQUEST_INVALID before the work order is read', async () => {
      for (const payload of [
        body({ category_code: 'late and rude' }),
        body({ subject_kind: 'HOMEOWNER' }),
        body({ work_order_id: 'wo-1' }),
        body({ description: 'the technician was rude' }),
        body({ technician_id: randomUUID() }),
        {},
      ]) {
        const before = await counts(a());
        const reads = a().incidentWorkOrder.reads;
        const result = await open(staff, payload);
        expect([result.status, result.code], JSON.stringify(payload)).toEqual([
          400,
          'RISK_REQUEST_INVALID',
        ]);
        expect(a().incidentWorkOrder.reads).toBe(reads);
        expect(await counts(a())).toEqual(before);
      }
    });

    test('an unknown work order is COMPLAINT_WORK_ORDER_UNKNOWN and a failed read RISK_INPUT_SOURCE_UNAVAILABLE; nothing is written', async () => {
      const before = await counts(a());
      const unknown = await open(staff, body({ work_order_id: randomUUID() }));
      expect([unknown.status, unknown.code]).toEqual([422, 'COMPLAINT_WORK_ORDER_UNKNOWN']);
      a().incidentWorkOrder.fail(new Error('service execution is down'));
      try {
        const failed = await open(staff);
        expect([failed.status, failed.code]).toEqual([503, 'RISK_INPUT_SOURCE_UNAVAILABLE']);
      } finally {
        a().incidentWorkOrder.fail(undefined);
      }
      expect(await counts(a())).toEqual(before);
      expect(await complaintRows(workOrderId)).toEqual([]);
    });

    test('a category outside the list is COMPLAINT_CATEGORY_NOT_LISTED; nothing is written', async () => {
      const before = await counts(a());
      const unlisted = await open(staff, body({ category_code: 'TEST_CATEGORY_Z' }));
      expect([unlisted.status, unlisted.code]).toEqual([422, 'COMPLAINT_CATEGORY_NOT_LISTED']);
      expect(await counts(a())).toEqual(before);
    });

    test('a staff member opens a complaint: 201, one row, one audit row, one COMPLAINT_OPENED; the same key replays it', async () => {
      const key = randomUUID();
      const payload = body();
      const created = await open(staff, payload, key);
      expect(created.status).toBe(201);
      expect(created.data).toMatchObject({
        work_order_id: workOrderId,
        service_request_id: serviceRequestId,
        subject_kind: 'CONTRACTOR',
        category_code: 'TEST_CATEGORY_A',
        policy_version: 'v1',
        status: 'OPEN',
        version: 1,
      });
      expect(Object.keys(created.data).sort()).toEqual([
        'category_code',
        'complaint_id',
        'opened_at',
        'policy_version',
        'service_request_id',
        'status',
        'subject_kind',
        'updated_at',
        'version',
        'work_order_id',
      ]);
      const complaintId = created.data.complaint_id as string;
      expect(await complaintRows(workOrderId)).toEqual([{ id: complaintId }]);
      const audit = await auditRows(a(), complaintId);
      expect(audit.map((row) => [row.action, row.actor_id, row.reason])).toEqual([
        ['risk.complaint.open', staffId, null],
      ]);
      expect(await outboxRows(a(), complaintId)).toEqual([
        { event_type: 'fixora.trust_risk.complaint_opened' },
      ]);
      const before = await counts(a());
      const replay = await open(staff, payload, key);
      expect([replay.status, replay.data]).toEqual([201, created.data]);
      expect(await counts(a())).toEqual(before);
      expect(await complaintRows(workOrderId)).toHaveLength(1);
    });

    test('the steps: a holder of the open key only is 403, a missing version 400, out of order and stale 409; the five steps walk it to CLOSED', async () => {
      const [complaint] = await complaintRows(workOrderId);
      const id = complaint?.id ?? '';
      // a staff member who may open but not advance is refused before the command
      const opener = (await adminUser(a())).principal;
      a().authorizer.use(
        platformAuthorizer([{ principal: opener, keys: ['risk.complaint.open'] }]),
      );
      try {
        const before = await counts(a());
        const refused = await stepCall(opener, id, 'triage', 'triageComplaint', {
          expected_version: 1,
        });
        expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
        expect(await counts(a())).toEqual(before);
      } finally {
        a().authorizer.useReal();
      }
      const before = await counts(a());
      const missing = await stepCall(staff, id, 'triage', 'triageComplaint', {});
      expect([missing.status, missing.code]).toEqual([400, 'EXPECTED_VERSION_REQUIRED']);
      const content = await stepCall(staff, id, 'triage', 'triageComplaint', {
        expected_version: 1,
        severity: 'HIGH',
      });
      expect([content.status, content.code]).toEqual([400, 'RISK_REQUEST_INVALID']);
      const skipped = await stepCall(staff, id, 'resolve', 'resolveComplaint', {
        expected_version: 1,
      });
      expect([skipped.status, skipped.code]).toEqual([409, 'COMPLAINT_TRANSITION_INVALID']);
      const stale = await stepCall(staff, id, 'triage', 'triageComplaint', { expected_version: 7 });
      expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
      const unknown = await stepCall(staff, randomUUID(), 'triage', 'triageComplaint', {
        expected_version: 1,
      });
      expect([unknown.status, unknown.code]).toEqual([404, 'COMPLAINT_NOT_FOUND']);
      // a refused step writes no risk row, no audit row and no event
      const after = await counts(a());
      expect([after.risk, after.audit, after.outbox]).toEqual([
        before.risk,
        before.audit,
        before.outbox,
      ]);
      let version = 1;
      for (const [path, operationId, status] of STEPS) {
        const moved = await stepCall(staff, id, path, operationId, { expected_version: version });
        expect([moved.status, moved.data.status, moved.data.version], operationId).toEqual([
          200,
          status,
          version + 1,
        ]);
        version += 1;
      }
      expect((await auditRows(a(), id)).map((row) => row.action)).toEqual([
        'risk.complaint.open',
        'risk.complaint.triage',
        'risk.complaint.investigate',
        'risk.complaint.propose-resolution',
        'risk.complaint.resolve',
        'risk.complaint.close',
      ]);
      expect(await outboxRows(a(), id)).toEqual([
        { event_type: 'fixora.trust_risk.complaint_opened' },
        { event_type: 'fixora.trust_risk.complaint_resolved' },
      ]);
    });

    test('the reads answer 200 and are audited; an unknown complaint is 404', async () => {
      const [complaint] = await complaintRows(workOrderId);
      const id = complaint?.id ?? '';
      const one = await a().call({
        operationId: 'getComplaint',
        method: 'GET',
        path: `${PATH}/${id}`,
        principal: staff,
      });
      expect([one.status, one.data.complaint_id, one.data.status]).toEqual([200, id, 'CLOSED']);
      const list = await a().call({
        operationId: 'listComplaints',
        method: 'GET',
        path: `${PATH}?work_order_id=${workOrderId}`,
        principal: staff,
      });
      expect(list.status).toBe(200);
      expect(list.data).toMatchObject({ truncated: false });
      expect(
        (list.data.complaints as { complaint_id: string }[]).map((row) => row.complaint_id),
      ).toEqual([id]);
      const reads = await a().admin.rows<{ resource_type: string; after_summary: unknown }>(
        "SELECT resource_type, after_summary FROM platform.audit_events WHERE action = 'risk.complaint.read' AND actor_id = $1 ORDER BY occurred_at, audit_id",
        [staffId],
      );
      expect(reads).toEqual([
        { resource_type: 'complaint', after_summary: { count: 1 } },
        { resource_type: 'work_order', after_summary: { count: 1, truncated: false } },
      ]);
      const missing = await a().call({
        operationId: 'getComplaint',
        method: 'GET',
        path: `${PATH}/${randomUUID()}`,
        principal: staff,
      });
      expect([missing.status, missing.code]).toEqual([404, 'COMPLAINT_NOT_FOUND']);
      const noQuery = await a().call({
        operationId: 'listComplaints',
        method: 'GET',
        path: PATH,
        principal: staff,
      });
      expect([noQuery.status, noQuery.code]).toEqual([400, 'RISK_REQUEST_INVALID']);
    });
  });
});
