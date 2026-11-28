import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  incidentReasonsContextSchema,
  incidentReasonsPolicy,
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
 * FIX-RISK-007 over the real pipeline, PostgreSQL, the real Customer & Identity `Authorizer` and
 * Service Execution's facade on the decision pool (decisions D-3, D-5, D-7 to D-10):
 *
 * - `POST /api/v1/manage/incidents` is refused for anonymous (401), a homeowner (403) and a staff
 *   member holding only the read key (403), before the work order is read and with nothing written.
 * - Until an approved list is in force a staff member is refused `INCIDENT_REASONS_NOT_APPROVED`
 *   (the OD-W5-14 placeholder) and nothing is written.
 * - The work order is read from Service Execution: unknown is `INCIDENT_WORK_ORDER_UNKNOWN`, a failed
 *   read `RISK_INPUT_SOURCE_UNAVAILABLE`; a malformed body is refused before the read.
 * - With a test list in force: 201, one incident, one audit row, one `INCIDENT_OPENED`; the same
 *   Idempotency-Key replays the answer and writes nothing more.
 * - The two reads answer 200 and are audited; an unknown incident is 404.
 *
 * The list holds opaque test codes in the test database only; no real reason code exists.
 */

const PATH = '/api/v1/manage/incidents';
const HOUR = 3_600_000;

async function assignPlatform(api: IdentityApi, userId: string): Promise<void> {
  const [role] = await api.admin.rows<{ id: string }>(
    "SELECT r.id FROM identity.roles r JOIN identity.role_permissions rp ON rp.role_id = r.id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key = 'risk.incident.open' AND r.kind = 'staff' AND r.scope_type = 'platform'",
  );
  if (role === undefined) throw new Error('no platform role holds risk.incident.open');
  await api.admin.rows(
    "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id",
    [userId, role.id],
  );
}

describe('FIX-RISK-007 the incident routes', () => {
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
  let workOrderId = '';
  let serviceRequestId = '';

  const body = (change: Record<string, unknown> = {}) => ({
    work_order_id: workOrderId,
    reason_code: 'TEST_REASON_A',
    occurred_at: new Date(Date.now() - HOUR).toISOString(),
    ...change,
  });
  const open = (principal: Principal | undefined, payload: unknown = body(), key?: string) =>
    a().call({
      operationId: 'openIncident',
      method: 'POST',
      path: PATH,
      ...(principal === undefined ? {} : { principal }),
      body: payload,
      ...(key === undefined ? {} : { key }),
    });
  const incidentRows = (id: string) =>
    a().admin.rows<{ id: string }>('SELECT id FROM risk.incidents WHERE work_order_id = $1', [id]);

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([
        { definition: incidentReasonsPolicy, contextSchema: incidentReasonsContextSchema },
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

  test('the migration grants both keys to platform_admin only, bound to no resource type', async () => {
    const holders = await a().admin.rows<{ role: string; key: string }>(
      "SELECT r.key AS role, p.key FROM identity.role_permissions rp JOIN identity.roles r ON r.id = rp.role_id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key LIKE 'risk.incident.%' ORDER BY r.key, p.key",
    );
    expect(holders).toEqual([
      { role: 'platform_admin', key: 'risk.incident.open' },
      { role: 'platform_admin', key: 'risk.incident.read' },
    ]);
    const household = await a().admin.rows(
      "SELECT 1 FROM identity.household_role_permissions hrp JOIN identity.permissions p ON p.id = hrp.permission_id WHERE p.key LIKE 'risk.incident.%'",
    );
    expect(household).toEqual([]);
    expect(
      await a().admin.rows(
        "SELECT key, resource_type, recovery_allowed FROM identity.permissions WHERE key LIKE 'risk.incident.%' ORDER BY key",
      ),
    ).toEqual([
      { key: 'risk.incident.open', resource_type: null, recovery_allowed: false },
      { key: 'risk.incident.read', resource_type: null, recovery_allowed: false },
    ]);
  });

  test('anonymous is 401, a homeowner 403 and a read-only holder 403: nothing read, nothing written', async () => {
    a().authorizer.use(platformAuthorizer([{ principal: readOnly, keys: ['risk.incident.read'] }]));
    try {
      for (const [principal, status, code] of [
        [undefined, 401, 'AUTH_REQUIRED'],
        [homeowner, 403, 'AUTH_FORBIDDEN'],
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

  test('until an approved list is in force, a staff member is refused INCIDENT_REASONS_NOT_APPROVED and nothing is written', async () => {
    const before = await counts(a());
    const result = await open(staff);
    expect([result.status, result.code]).toEqual([422, 'INCIDENT_REASONS_NOT_APPROVED']);
    expect(await counts(a())).toEqual(before);
    expect(await incidentRows(workOrderId)).toEqual([]);
  });

  describe('with an approved test list in force', () => {
    beforeAll(async () => {
      admins(a(), [author, approver]);
      try {
        await walk(a(), author, approver, incidentReasonsPolicy.name, {
          body: { scope: {}, values: { reasonCodes: ['TEST_REASON_A', 'TEST_REASON_B'] } },
        });
      } finally {
        a().authorizer.useReal();
      }
    });

    test('a malformed body is RISK_REQUEST_INVALID before the work order is read', async () => {
      for (const payload of [
        body({ reason_code: 'water on the floor' }),
        body({ occurred_at: 'yesterday' }),
        body({ work_order_id: 'wo-1' }),
        body({ description: 'a person slipped' }),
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

    test('an unknown work order is INCIDENT_WORK_ORDER_UNKNOWN and a failed read RISK_INPUT_SOURCE_UNAVAILABLE; nothing is written', async () => {
      const before = await counts(a());
      const unknown = await open(staff, body({ work_order_id: randomUUID() }));
      expect([unknown.status, unknown.code]).toEqual([422, 'INCIDENT_WORK_ORDER_UNKNOWN']);
      a().incidentWorkOrder.fail(new Error('service execution is down'));
      try {
        const failed = await open(staff);
        expect([failed.status, failed.code]).toEqual([503, 'RISK_INPUT_SOURCE_UNAVAILABLE']);
      } finally {
        a().incidentWorkOrder.fail(undefined);
      }
      expect(await counts(a())).toEqual(before);
      expect(await incidentRows(workOrderId)).toEqual([]);
    });

    test('a reason outside the list is INCIDENT_REASON_NOT_LISTED; a future occurrence INCIDENT_OCCURRED_AT_INVALID', async () => {
      const before = await counts(a());
      const unlisted = await open(staff, body({ reason_code: 'TEST_REASON_Z' }));
      expect([unlisted.status, unlisted.code]).toEqual([422, 'INCIDENT_REASON_NOT_LISTED']);
      const future = await open(
        staff,
        body({ occurred_at: new Date(Date.now() + HOUR).toISOString() }),
      );
      expect([future.status, future.code]).toEqual([422, 'INCIDENT_OCCURRED_AT_INVALID']);
      expect(await counts(a())).toEqual(before);
    });

    test('a staff member opens an incident: 201, one row, one audit row, one INCIDENT_OPENED; the same key replays it', async () => {
      const key = randomUUID();
      const payload = body();
      const created = await open(staff, payload, key);
      expect(created.status).toBe(201);
      expect(created.data).toMatchObject({
        work_order_id: workOrderId,
        service_request_id: serviceRequestId,
        reason_code: 'TEST_REASON_A',
        policy_version: 'v1',
        occurred_at: payload.occurred_at,
        status: 'OPEN',
        version: 1,
      });
      expect(Object.keys(created.data).sort()).toEqual([
        'incident_id',
        'occurred_at',
        'opened_at',
        'policy_version',
        'reason_code',
        'service_request_id',
        'status',
        'version',
        'work_order_id',
      ]);
      const incidentId = created.data.incident_id as string;
      expect(await incidentRows(workOrderId)).toEqual([{ id: incidentId }]);
      const audit = await auditRows(a(), incidentId);
      expect(audit.map((row) => [row.action, row.actor_id, row.reason])).toEqual([
        ['risk.incident.open', staffId, null],
      ]);
      expect(await outboxRows(a(), incidentId)).toEqual([
        { event_type: 'fixora.trust_risk.incident_opened' },
      ]);
      const before = await counts(a());
      const replay = await open(staff, payload, key);
      expect([replay.status, replay.data]).toEqual([201, created.data]);
      expect(await counts(a())).toEqual(before);
      expect(await incidentRows(workOrderId)).toHaveLength(1);
    });

    test('the reads answer 200 and are audited; an unknown incident is 404', async () => {
      const [incident] = await incidentRows(workOrderId);
      const id = incident?.id ?? '';
      const one = await a().call({
        operationId: 'getIncident',
        method: 'GET',
        path: `${PATH}/${id}`,
        principal: staff,
      });
      expect([one.status, one.data.incident_id]).toEqual([200, id]);
      const list = await a().call({
        operationId: 'listIncidents',
        method: 'GET',
        path: `${PATH}?work_order_id=${workOrderId}`,
        principal: staff,
      });
      expect(list.status).toBe(200);
      expect(list.data).toMatchObject({ truncated: false });
      expect(
        (list.data.incidents as { incident_id: string }[]).map((row) => row.incident_id),
      ).toEqual([id]);
      const reads = await a().admin.rows<{ resource_type: string; after_summary: unknown }>(
        "SELECT resource_type, after_summary FROM platform.audit_events WHERE action = 'risk.incident.read' AND actor_id = $1 ORDER BY occurred_at, audit_id",
        [staffId],
      );
      expect(reads).toEqual([
        { resource_type: 'incident', after_summary: { count: 1 } },
        { resource_type: 'work_order', after_summary: { count: 1, truncated: false } },
      ]);
      const missing = await a().call({
        operationId: 'getIncident',
        method: 'GET',
        path: `${PATH}/${randomUUID()}`,
        principal: staff,
      });
      expect([missing.status, missing.code]).toEqual([404, 'INCIDENT_NOT_FOUND']);
      const noQuery = await a().call({
        operationId: 'listIncidents',
        method: 'GET',
        path: PATH,
        principal: staff,
      });
      expect([noQuery.status, noQuery.code]).toEqual([400, 'RISK_REQUEST_INVALID']);
    });
  });
});
