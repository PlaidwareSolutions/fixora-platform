import { randomUUID } from 'node:crypto';

import {
  claimOutcomesContextSchema,
  claimOutcomesPolicy,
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
 * FIX-RISK-009 over the real pipeline, PostgreSQL, the real Customer & Identity `Authorizer` and
 * Service Execution's facade on the decision pool (decisions D-3, D-5 to D-10, D-15):
 *
 * - the four claim keys are platform_admin's only, bound to no resource type;
 * - `POST /api/v1/manage/claims` is refused for anonymous (401), a homeowner (403) and a staff member
 *   holding only the read key (403), before the work order is read and with nothing written;
 * - the work order is read from Service Execution: unknown is `CLAIM_WORK_ORDER_UNKNOWN`, a failed
 *   read `RISK_INPUT_SOURCE_UNAVAILABLE`; a malformed body is refused before the read;
 * - a staff member opens a claim (201, one row, one audit row, one `CLAIM_OPENED`) and the same
 *   Idempotency-Key replays it; evidence, review and, until a list is approved, the decision is
 *   refused `CLAIM_OUTCOMES_NOT_APPROVED` (the OD-W6-16 placeholder);
 * - with a test list in force, a second staff member decides, then remediation and close: 200 each,
 *   `CLAIM_DECIDED` and `CLAIM_CLOSED`; a stale `expected_version` is `VERSION_CONFLICT`;
 * - the reads answer 200 and are audited; an unknown claim is 404.
 *
 * The list holds opaque test codes in the test database only; no real outcome code exists.
 */

const PATH = '/api/v1/manage/claims';

async function assignPlatform(api: IdentityApi, userId: string): Promise<void> {
  const [role] = await api.admin.rows<{ id: string }>(
    "SELECT r.id FROM identity.roles r JOIN identity.role_permissions rp ON rp.role_id = r.id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key = 'risk.claim.open' AND r.kind = 'staff' AND r.scope_type = 'platform'",
  );
  if (role === undefined) throw new Error('no platform role holds risk.claim.open');
  await api.admin.rows(
    "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id",
    [userId, role.id],
  );
}

describe('FIX-RISK-009 the claim routes', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let opener: Principal;
  let openerId = '';
  let decider: Principal;
  let deciderId = '';
  let author: Principal;
  let approver: Principal;
  let homeowner: Principal;
  let readOnly: Principal;
  let technician: Principal;
  let workOrderId = '';
  let serviceRequestId = '';
  let claim: Record<string, unknown> = {};

  const post = (
    operationId: string,
    path: string,
    principal: Principal | undefined,
    body: unknown,
    key?: string,
  ) =>
    a().call({
      operationId,
      method: 'POST',
      path,
      ...(principal === undefined ? {} : { principal }),
      body,
      ...(key === undefined ? {} : { key }),
    });
  const open = (
    principal: Principal | undefined,
    body: unknown = { work_order_id: workOrderId },
    key?: string,
  ) => post('openClaim', PATH, principal, body, key);
  const claimRows = (id: string) =>
    a().admin.rows<{ id: string; status: string }>(
      'SELECT id, status FROM risk.claims WHERE work_order_id = $1 ORDER BY created_at',
      [id],
    );

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([
        { definition: claimOutcomesPolicy, contextSchema: claimOutcomesContextSchema },
      ]),
      environment: 'staging',
    });
    const first = await adminUser(a());
    opener = first.principal;
    openerId = first.userId;
    const second = await adminUser(a());
    decider = second.principal;
    deciderId = second.userId;
    author = (await adminUser(a())).principal;
    approver = (await adminUser(a())).principal;
    homeowner = (await adminUser(a())).principal;
    readOnly = (await adminUser(a())).principal;
    // review MINOR-4: a user holding the technician role (organization scope), decided by the real
    // authoriser; an organization-scoped assignment needs an active membership first (ADR-0012 R8)
    const tech = await adminUser(a());
    technician = tech.principal;
    const organizationId = randomUUID();
    await a().admin.rows(
      'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2) RETURNING id',
      [organizationId, tech.userId],
    );
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = 'technician' RETURNING id",
      [tech.userId, organizationId],
    );
    await assignPlatform(a(), openerId);
    await assignPlatform(a(), deciderId);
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

  test('the migration grants the four keys to platform_admin only, bound to no resource type', async () => {
    const holders = await a().admin.rows<{ role: string; key: string }>(
      "SELECT r.key AS role, p.key FROM identity.role_permissions rp JOIN identity.roles r ON r.id = rp.role_id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key LIKE 'risk.claim.%' ORDER BY r.key, p.key",
    );
    expect(holders).toEqual([
      { role: 'platform_admin', key: 'risk.claim.decide' },
      { role: 'platform_admin', key: 'risk.claim.open' },
      { role: 'platform_admin', key: 'risk.claim.progress' },
      { role: 'platform_admin', key: 'risk.claim.read' },
    ]);
    expect(
      await a().admin.rows(
        "SELECT 1 FROM identity.household_role_permissions hrp JOIN identity.permissions p ON p.id = hrp.permission_id WHERE p.key LIKE 'risk.claim.%'",
      ),
    ).toEqual([]);
    expect(
      await a().admin.rows(
        "SELECT key, resource_type, recovery_allowed FROM identity.permissions WHERE key LIKE 'risk.claim.%' ORDER BY key",
      ),
    ).toEqual([
      { key: 'risk.claim.decide', resource_type: null, recovery_allowed: false },
      { key: 'risk.claim.open', resource_type: null, recovery_allowed: false },
      { key: 'risk.claim.progress', resource_type: null, recovery_allowed: false },
      { key: 'risk.claim.read', resource_type: null, recovery_allowed: false },
    ]);
  });

  test('a technician is 403 under the real authoriser on the open and the list: nothing read, nothing written (review MINOR-4)', async () => {
    a().authorizer.useReal();
    for (const call of [
      () => open(technician),
      () =>
        a().call({
          operationId: 'listClaims',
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
    a().authorizer.use(platformAuthorizer([{ principal: readOnly, keys: ['risk.claim.read'] }]));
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

  test('a malformed body is RISK_REQUEST_INVALID before the work order is read', async () => {
    for (const payload of [
      { work_order_id: 'wo-1' },
      { work_order_id: workOrderId, category: 'DAMAGE' },
      { work_order_id: workOrderId, incident_id: 'i-1' },
      {},
    ]) {
      const before = await counts(a());
      const reads = a().incidentWorkOrder.reads;
      const result = await open(opener, payload);
      expect([result.status, result.code], JSON.stringify(payload)).toEqual([
        400,
        'RISK_REQUEST_INVALID',
      ]);
      expect(a().incidentWorkOrder.reads).toBe(reads);
      expect(await counts(a())).toEqual(before);
    }
  });

  test('an unknown work order is CLAIM_WORK_ORDER_UNKNOWN, a failed read RISK_INPUT_SOURCE_UNAVAILABLE, an unknown incident CLAIM_INCIDENT_UNKNOWN; nothing is written', async () => {
    const before = await counts(a());
    const unknown = await open(opener, { work_order_id: randomUUID() });
    expect([unknown.status, unknown.code]).toEqual([422, 'CLAIM_WORK_ORDER_UNKNOWN']);
    const noIncident = await open(opener, {
      work_order_id: workOrderId,
      incident_id: randomUUID(),
    });
    expect([noIncident.status, noIncident.code]).toEqual([422, 'CLAIM_INCIDENT_UNKNOWN']);
    a().incidentWorkOrder.fail(new Error('service execution is down'));
    try {
      const failed = await open(opener);
      expect([failed.status, failed.code]).toEqual([503, 'RISK_INPUT_SOURCE_UNAVAILABLE']);
    } finally {
      a().incidentWorkOrder.fail(undefined);
    }
    expect(await counts(a())).toEqual(before);
    expect(await claimRows(workOrderId)).toEqual([]);
  });

  test('a staff member opens a claim: 201, one row, one audit row, one CLAIM_OPENED; the same key replays it', async () => {
    const key = randomUUID();
    const created = await open(opener, { work_order_id: workOrderId }, key);
    expect(created.status).toBe(201);
    expect(created.data).toMatchObject({
      work_order_id: workOrderId,
      service_request_id: serviceRequestId,
      incident_id: null,
      status: 'OPEN',
      outcome_code: null,
      outcome_policy_version: null,
      version: 1,
    });
    expect(Object.keys(created.data).sort()).toEqual([
      'claim_id',
      'incident_id',
      'opened_at',
      'outcome_code',
      'outcome_policy_version',
      'service_request_id',
      'status',
      'updated_at',
      'version',
      'work_order_id',
    ]);
    const claimId = created.data.claim_id as string;
    expect(await claimRows(workOrderId)).toEqual([{ id: claimId, status: 'OPEN' }]);
    expect((await auditRows(a(), claimId)).map((row) => [row.action, row.actor_id])).toEqual([
      ['risk.claim.open', openerId],
    ]);
    expect(await outboxRows(a(), claimId)).toEqual([
      { event_type: 'fixora.trust_risk.claim_opened' },
    ]);
    const before = await counts(a());
    const replay = await open(opener, { work_order_id: workOrderId }, key);
    expect([replay.status, replay.data]).toEqual([201, created.data]);
    expect(await counts(a())).toEqual(before);
    claim = created.data;
  });

  test('evidence and review move the claim; until a list is approved the decision is CLAIM_OUTCOMES_NOT_APPROVED', async () => {
    const id = claim.claim_id as string;
    const reads = a().incidentWorkOrder.reads;
    const recorded = await post('recordClaimEvidence', `${PATH}/${id}/evidence`, opener, {
      kind: 'WORK_ORDER',
      reference_id: workOrderId,
    });
    expect([recorded.status, (recorded.data.claim as Record<string, unknown>).status]).toEqual([
      201,
      'EVIDENCE_GATHERING',
    ]);
    expect(a().incidentWorkOrder.reads).toBe(reads + 1);
    const unknownReference = await post('recordClaimEvidence', `${PATH}/${id}/evidence`, opener, {
      kind: 'WORK_ORDER',
      reference_id: randomUUID(),
    });
    expect([unknownReference.status, unknownReference.code]).toEqual([
      422,
      'CLAIM_EVIDENCE_REFERENCE_UNKNOWN',
    ]);
    const review = await post('submitClaimForReview', `${PATH}/${id}/review`, opener, {
      expected_version: 2,
    });
    expect([review.status, review.data.status, review.data.version]).toEqual([200, 'REVIEW', 3]);
    const before = await counts(a());
    const refused = await post('decideClaim', `${PATH}/${id}/decision`, decider, {
      expected_version: 3,
      outcome_code: 'TEST_OUTCOME_A',
    });
    expect([refused.status, refused.code]).toEqual([422, 'CLAIM_OUTCOMES_NOT_APPROVED']);
    expect(await counts(a())).toEqual(before);
    claim = review.data;
  });

  describe('with an approved test list in force', () => {
    beforeAll(async () => {
      admins(a(), [author, approver]);
      try {
        await walk(a(), author, approver, claimOutcomesPolicy.name, {
          body: { scope: {}, values: { outcomeCodes: ['TEST_OUTCOME_A', 'TEST_OUTCOME_B'] } },
        });
      } finally {
        a().authorizer.useReal();
      }
    });

    // the opener's refusal is a Production rule since founder round 25: see the production describe
    test('a stale version is VERSION_CONFLICT; a missing one EXPECTED_VERSION_REQUIRED; nothing is written', async () => {
      const id = claim.claim_id as string;
      const before = await counts(a());
      const stale = await post('decideClaim', `${PATH}/${id}/decision`, decider, {
        expected_version: 2,
        outcome_code: 'TEST_OUTCOME_A',
      });
      expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
      const noVersion = await post('decideClaim', `${PATH}/${id}/decision`, decider, {
        outcome_code: 'TEST_OUTCOME_A',
      });
      expect([noVersion.status, noVersion.code]).toEqual([400, 'EXPECTED_VERSION_REQUIRED']);
      expect(await counts(a())).toEqual(before);
    });

    test('another staff member decides, then remediation and close: CLAIM_DECIDED and CLAIM_CLOSED', async () => {
      const id = claim.claim_id as string;
      const decided = await post('decideClaim', `${PATH}/${id}/decision`, decider, {
        expected_version: 3,
        outcome_code: 'TEST_OUTCOME_A',
      });
      expect([decided.status, decided.data]).toEqual([
        200,
        expect.objectContaining({
          status: 'DECISION',
          version: 4,
          outcome_code: 'TEST_OUTCOME_A',
          outcome_policy_version: 'v1',
        }),
      ]);
      const remediation = await post('startClaimRemediation', `${PATH}/${id}/remediation`, opener, {
        expected_version: 4,
      });
      expect([remediation.status, remediation.data.status]).toEqual([200, 'REMEDIATION']);
      const closed = await post('closeClaim', `${PATH}/${id}/close`, opener, {
        expected_version: 5,
      });
      expect([closed.status, closed.data.status, closed.data.version]).toEqual([200, 'CLOSED', 6]);
      const again = await post('closeClaim', `${PATH}/${id}/close`, opener, {
        expected_version: 6,
      });
      expect([again.status, again.code]).toEqual([409, 'CLAIM_TRANSITION_INVALID']);
      expect(await outboxRows(a(), id)).toEqual([
        { event_type: 'fixora.trust_risk.claim_opened' },
        { event_type: 'fixora.trust_risk.claim_decided' },
        { event_type: 'fixora.trust_risk.claim_closed' },
      ]);
      expect((await auditRows(a(), id)).map((row) => [row.action, row.actor_id])).toEqual([
        ['risk.claim.open', openerId],
        ['risk.claim.evidence', openerId],
        ['risk.claim.review', openerId],
        ['risk.claim.decide', deciderId],
        ['risk.claim.remediation', openerId],
        ['risk.claim.close', openerId],
      ]);
    });

    test('the reads answer 200 and are audited; an unknown claim is 404; a bad query 400', async () => {
      const id = claim.claim_id as string;
      const one = await a().call({
        operationId: 'getClaim',
        method: 'GET',
        path: `${PATH}/${id}`,
        principal: decider,
      });
      expect(one.status).toBe(200);
      expect((one.data.claim as Record<string, unknown>).status).toBe('CLOSED');
      expect((one.data.steps as unknown[]).length).toBe(5);
      expect(one.data.evidence).toEqual([
        expect.objectContaining({ kind: 'WORK_ORDER', reference_id: workOrderId }),
      ]);
      const list = await a().call({
        operationId: 'listClaims',
        method: 'GET',
        path: `${PATH}?work_order_id=${workOrderId}`,
        principal: decider,
      });
      expect([list.status, (list.data.claims as unknown[]).length]).toEqual([200, 1]);
      const queue = await a().call({
        operationId: 'listClaims',
        method: 'GET',
        path: `${PATH}?status=CLOSED`,
        principal: decider,
      });
      expect(queue.status).toBe(200);
      const reads = await a().admin.rows<{ resource_type: string; after_summary: unknown }>(
        "SELECT resource_type, after_summary FROM platform.audit_events WHERE action = 'risk.claim.read' AND actor_id = $1 ORDER BY occurred_at, audit_id",
        [deciderId],
      );
      expect(reads.map((row) => row.resource_type)).toEqual(['claim', 'work_order', 'claim_queue']);
      const missing = await a().call({
        operationId: 'getClaim',
        method: 'GET',
        path: `${PATH}/${randomUUID()}`,
        principal: decider,
      });
      expect([missing.status, missing.code]).toEqual([404, 'CLAIM_NOT_FOUND']);
      for (const query of ['', '?status=CLOSED&work_order_id=' + workOrderId, '?status=closed']) {
        const bad = await a().call({
          operationId: 'listClaims',
          method: 'GET',
          path: `${PATH}${query}`,
          principal: decider,
        });
        expect([bad.status, bad.code], query).toEqual([400, 'RISK_REQUEST_INVALID']);
      }
    });

    test('founder round 25 (OD-RISK-009-03): on a staging composition the opener may decide', async () => {
      const [row] = await a().admin.rows<{ id: string }>(
        'INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id) VALUES ($1, $2, $3) RETURNING id',
        [randomUUID(), randomUUID(), randomUUID()],
      );
      const id = await toReview(a(), opener, row?.id ?? '');
      const decided = await post('decideClaim', `${PATH}/${id}/decision`, opener, {
        expected_version: 3,
        outcome_code: 'TEST_OUTCOME_A',
      });
      expect([decided.status, decided.data.status]).toEqual([200, 'DECISION']);
      expect(
        (await auditRows(a(), id)).filter((entry) => entry.action === 'risk.claim.decide'),
      ).toEqual([expect.objectContaining({ actor_id: openerId })]);
    });
  });
});

/** Opens a claim on `workOrderId` as `principal`, records the work order as evidence, submits it. */
async function toReview(
  api: IdentityApi,
  principal: Principal,
  workOrderId: string,
): Promise<string> {
  const call = (operationId: string, path: string, body: unknown) =>
    api.call({ operationId, method: 'POST', path, principal, body });
  const opened = await call('openClaim', PATH, { work_order_id: workOrderId });
  expect(opened.status).toBe(201);
  const id = opened.data.claim_id as string;
  const gathered = await call('recordClaimEvidence', `${PATH}/${id}/evidence`, {
    kind: 'WORK_ORDER',
    reference_id: workOrderId,
  });
  expect(gathered.status).toBe(201);
  const review = await call('submitClaimForReview', `${PATH}/${id}/review`, {
    expected_version: 2,
  });
  expect([review.status, review.data.status]).toEqual([200, 'REVIEW']);
  return id;
}

/*
 * Founder round 25 (2026-11-28) on a production composition (APP_ENV production; the rule an unset
 * or unknown value also gets): the opener may not decide (OD-RISK-009-03), and a policy version
 * holding TEST_ values is refused at approval (the TEST lists stay out of Production).
 */
describe('founder round 25: the Production rules over the real pipeline', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let opener: Principal;
  let decider: Principal;
  let author: Principal;
  let approver: Principal;
  let workOrderId = '';

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([
        { definition: claimOutcomesPolicy, contextSchema: claimOutcomesContextSchema },
      ]),
      environment: 'production',
    });
    const first = await adminUser(a());
    opener = first.principal;
    const second = await adminUser(a());
    decider = second.principal;
    author = (await adminUser(a())).principal;
    approver = (await adminUser(a())).principal;
    await assignPlatform(a(), first.userId);
    await assignPlatform(a(), second.userId);
    const [row] = await a().admin.rows<{ id: string }>(
      'INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id) VALUES ($1, $2, $3) RETURNING id',
      [randomUUID(), randomUUID(), randomUUID()],
    );
    workOrderId = row?.id ?? '';
    a().authorizer.useReal();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('the opener deciding is CLAIM_DECISION_SEPARATION_REQUIRED and writes nothing; another person reaches the list check', async () => {
    const id = await toReview(a(), opener, workOrderId);
    const before = await counts(a());
    const call = (principal: Principal) =>
      a().call({
        operationId: 'decideClaim',
        method: 'POST',
        path: `${PATH}/${id}/decision`,
        principal,
        body: { expected_version: 3, outcome_code: 'TEST_OUTCOME_A' },
      });
    const self = await call(opener);
    expect([self.status, self.code]).toEqual([409, 'CLAIM_DECISION_SEPARATION_REQUIRED']);
    const other = await call(decider);
    expect([other.status, other.code]).toEqual([422, 'CLAIM_OUTCOMES_NOT_APPROVED']);
    expect(await counts(a())).toEqual(before);
  });

  test('a TEST_ list is POLICY_TEST_VALUES_NOT_PERMITTED at approval and stays VALIDATED', async () => {
    admins(a(), [author, approver]);
    try {
      const validated = await walk(a(), author, approver, claimOutcomesPolicy.name, {
        until: 'VALIDATED',
        body: { scope: {}, values: { outcomeCodes: ['TEST_CLAIM_OUTCOME_A'] } },
      });
      const before = await counts(a());
      const approved = await a().call({
        operationId: 'approvePolicyVersion',
        method: 'POST',
        path: `/api/v1/manage/policy-versions/${validated.policy_version_id as string}/approve`,
        principal: approver,
        body: { expected_version: validated.version, reason: 'Production approval attempt' },
      });
      expect([approved.status, approved.code]).toEqual([422, 'POLICY_TEST_VALUES_NOT_PERMITTED']);
      expect(JSON.stringify(approved)).not.toContain('TEST_CLAIM_OUTCOME_A');
      expect(await counts(a())).toEqual(before);
      const [stored] = await a().admin.rows<{ state: string }>(
        'SELECT state FROM risk.policy_versions WHERE id = $1',
        [validated.policy_version_id as string],
      );
      expect(stored?.state).toBe('VALIDATED');
    } finally {
      a().authorizer.useReal();
    }
  });

  /*
   * The withdrawal plan, Part B (founder round 25, OD-RISK-009-04 option A; round 31, OD-RISK-009-05
   * option A), on the production composition: the opener is refused, another staff member withdraws
   * a claim opened in error from OPEN or EVIDENCE_GATHERING; CLAIM_CLOSED version 2 is published.
   */
  test('withdrawal: in Production the opener is CLAIM_WITHDRAWAL_SEPARATION_REQUIRED and nothing is written; another staff member withdraws', async () => {
    const withdraw = (principal: Principal, id: string, version: number) =>
      a().call({
        operationId: 'withdrawClaim',
        method: 'POST',
        path: `${PATH}/${id}/withdrawal`,
        principal,
        body: { expected_version: version },
      });
    const opened = await a().call({
      operationId: 'openClaim',
      method: 'POST',
      path: PATH,
      principal: opener,
      body: { work_order_id: workOrderId },
    });
    expect(opened.status).toBe(201);
    const id = opened.data.claim_id as string;
    const before = await counts(a());
    const self = await withdraw(opener, id, 1);
    expect([self.status, self.code]).toEqual([409, 'CLAIM_WITHDRAWAL_SEPARATION_REQUIRED']);
    expect(await counts(a())).toEqual(before);
    const stale = await withdraw(decider, id, 2);
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(await counts(a())).toEqual(before);
    const withdrawn = await withdraw(decider, id, 1);
    expect([withdrawn.status, withdrawn.data.status, withdrawn.data.outcome_code]).toEqual([
      200,
      'CLOSED',
      null,
    ]);
    const events = await a().admin.rows<{
      event_type: string;
      event_version: number;
      payload_json: Record<string, unknown>;
    }>(
      'SELECT event_type, event_version, payload_json FROM platform.outbox_events WHERE aggregate_id = $1 ORDER BY recorded_at, id',
      [id],
    );
    expect(events.map((e) => [e.event_type, e.event_version])).toEqual([
      ['fixora.trust_risk.claim_opened', 1],
      ['fixora.trust_risk.claim_closed', 2],
    ]);
    expect(events[1]?.payload_json).toMatchObject({
      closed_reason: 'WITHDRAWN_IN_ERROR',
      outcome_code: null,
      policy_version_id: null,
    });
    expect((await auditRows(a(), id)).map((entry) => entry.action)).toEqual([
      'risk.claim.open',
      'risk.claim.withdraw',
    ]);
  });

  test('withdrawal: a claim in REVIEW is CLAIM_TRANSITION_INVALID and nothing is written', async () => {
    const id = await toReview(a(), opener, workOrderId);
    const before = await counts(a());
    const refused = await a().call({
      operationId: 'withdrawClaim',
      method: 'POST',
      path: `${PATH}/${id}/withdrawal`,
      principal: decider,
      body: { expected_version: 3 },
    });
    expect([refused.status, refused.code]).toEqual([409, 'CLAIM_TRANSITION_INVALID']);
    expect(await counts(a())).toEqual(before);
  });
});
