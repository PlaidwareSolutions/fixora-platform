import { randomUUID } from 'node:crypto';

import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-SVC-002 through the real pipeline, PostgreSQL and the composed Customer & Identity
 * `Authorizer` (plan section 8, the allow and refuse basics of every route; the full matrix is
 * FIX-SVC-005's): staff create the work order of a live assignment; technician routes are authorised
 * in the contractor of the work order's technician and the command re-checks the assignee; homeowner
 * routes are property-typed and the decision needs the request's creator and a recent sign-in;
 * anonymous is 401, every other caller 403 with the one non-participant body. The Fulfillment rows
 * are seeded (no booking route runs here); the governed completion list and outcome codes stay
 * unconfigured, so completion and outcomes refuse exactly as in production.
 */
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  // a sign-in an hour old: fine for every route but a recent-sign-in one (ADR-0014 decision 2)
  stale: {
    authenticatedAt: minutes(60),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(60),
  },
  'one-factor': {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
} as const;

describe('FIX-SVC-002: the Service Execution routes with the real Authorizer', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;
  let other: Company;
  let technician: Person;
  let rival: Person;
  let technicianId = '';
  let owner: { principal: Principal; userId: string; householdId: string };
  let member: Person;
  let stranger: Principal;
  let staff: Person;
  let requestId = '';
  let assignmentId = '';
  let workOrderId = '';
  const store = createMemoryObjectStore({ ttlSeconds: 900 });

  const sql = (text: string, params: readonly (string | null)[] = []) => world.sql(text, params);

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: SESSIONS,
      serviceExecution: {
        objectStore: store,
        evidenceLimits: {
          allowedContentTypes: ['image/jpeg', 'image/png', 'image/heic'],
          maxSizeBytes: 20_971_520,
        },
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    company = await world.company();
    other = await world.company();
    technician = company.tech;
    rival = other.tech;
    technicianId = randomUUID();
    for (const [id, who, org] of [
      [technicianId, technician, company.id],
      [randomUUID(), rival, other.id],
    ] as const) {
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, org, who.userId],
      );
    }
    owner = await homeowner(a());
    member = await world.user();
    await sql(
      "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'member')",
      [owner.householdId, member.userId],
    );
    stranger = (await activeUser(a())).principal;
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    const propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    requestId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    const candidateId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    assignmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    // the technician is already on site: the work order catches up after its scope is confirmed
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now(), now() + interval '2 hours', now(), now())`,
      [randomUUID(), requestId, assignmentId, technicianId],
    );
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal | undefined,
    body?: unknown,
  ) =>
    a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(principal === undefined ? {} : { principal }),
      ...(method === 'POST' ? { key: randomUUID(), body: body ?? {} } : {}),
    });
  const codeOf = (response: { body: unknown }): unknown =>
    (response.body as { error?: { code?: unknown } }).error?.code;
  const workOrder = (response: { body: unknown }) =>
    (response.body as { data: { work_order: { state: string; version: number } } }).data.work_order;
  let version = 0;
  const step = async (
    operationId: string,
    path: string,
    body: Record<string, unknown> = {},
    who: Principal = technician.principal,
  ) => {
    const response = await call(operationId, 'POST', path, who, {
      expected_version: version,
      ...body,
    });
    expect(response.status, `${operationId} ${JSON.stringify(response.body)}`).toBeLessThan(300);
    version = workOrder(response).version;
    return response;
  };

  test('createWorkOrder: staff only (201, then the same work order 200); everyone else 403, anonymous 401', async () => {
    for (const who of [owner.principal, technician.principal, stranger]) {
      const refused = await call('createWorkOrder', 'POST', '/manage/work-orders', who, {
        assignment_id: assignmentId,
      });
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    }
    const oneFactor = await call(
      'createWorkOrder',
      'POST',
      '/manage/work-orders',
      sessionAs(staff.principal, 'one-factor'),
      { assignment_id: assignmentId },
    );
    // the staff rules refuse a one-factor session before authorisation (ADR-0014 decision 3)
    expect(oneFactor.status).toBe(401);
    expect(codeOf(oneFactor)).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    expect(
      (await call('createWorkOrder', 'POST', '/manage/work-orders', undefined, {})).status,
    ).toBe(401);
    const made = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: assignmentId,
    });
    expect(made.status).toBe(201);
    workOrderId = (made.body as { data: { work_order: { id: string } } }).data.work_order.id;
    version = workOrder(made).version;
    const again = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: assignmentId,
    });
    expect(again.status).toBe(200);
    const unknown = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: randomUUID(),
    });
    expect(unknown.status).toBe(404);
    expect(codeOf(unknown)).toBe('SERVICE_ASSIGNMENT_NOT_FOUND');
  });

  test('technician routes: the assignee is allowed; another company, a homeowner, staff and a stranger are refused alike; an unknown work order too', async () => {
    const path = `/technician/work-orders/${workOrderId}`;
    expect((await call('getWorkOrderAsTechnician', 'GET', path, technician.principal)).status).toBe(
      200,
    );
    const refusals = [];
    for (const who of [rival.principal, owner.principal, staff.principal, stranger]) {
      const refused = await call('getWorkOrderAsTechnician', 'GET', path, who);
      refusals.push(refused.status);
    }
    expect(refusals).toEqual([403, 403, 403, 403]);
    const unknown = await call(
      'acceptWorkOrder',
      'POST',
      `/technician/work-orders/${randomUUID()}/accept`,
      technician.principal,
      { expected_version: 1 },
    );
    expect(unknown.status).toBe(403);
    expect((await call('getWorkOrderAsTechnician', 'GET', path, undefined)).status).toBe(401);
    const mine = await call(
      'listMyWorkOrders',
      'GET',
      '/technician/work-orders',
      technician.principal,
    );
    expect(mine.status).toBe(200);
    expect(
      (mine.body as { data: { work_orders: { id: string }[] } }).data.work_orders.map((w) => w.id),
    ).toEqual([workOrderId]);
  });

  test('the technician path through the routes: accept, finding, confirm (caught up to ARRIVED), start, scope change; a stale version is 409', async () => {
    const base = `/technician/work-orders/${workOrderId}`;
    const stale = await call('acceptWorkOrder', 'POST', `${base}/accept`, technician.principal, {
      expected_version: version + 5,
    });
    expect(stale.status).toBe(409);
    expect(codeOf(stale)).toBe('VERSION_CONFLICT');
    const rivalAccept = await call('acceptWorkOrder', 'POST', `${base}/accept`, rival.principal, {
      expected_version: version,
    });
    expect(rivalAccept.status).toBe(403);
    expect(workOrder(await step('acceptWorkOrder', `${base}/accept`)).state).toBe('TECH_REVIEW');
    await step('recordTechnicianFinding', `${base}/findings`, {
      description: 'Blocked condensate line.',
      observed_at: new Date().toISOString(),
    });
    expect(
      workOrder(
        await step('confirmScope', `${base}/scope/confirm`, {
          work_description: 'Clear the line.',
        }),
      ).state,
    ).toBe('ARRIVED');
    expect(workOrder(await step('startWork', `${base}/start`)).state).toBe('IN_PROGRESS');
    const changed = await step('requestScopeChange', `${base}/scope-changes`, {
      work_description: 'Clear the line and replace the trap.',
    });
    expect(changed.status).toBe(201);
    // a body that names an actor is refused before anything runs
    const named = await call('startWork', 'POST', `${base}/start`, technician.principal, {
      expected_version: version,
      actor: technician.userId,
    });
    expect(named.status).toBe(400);
  });

  test('homeowner routes: owner and member read; a stranger and another company are refused; only the creator decides, after a recent sign-in', async () => {
    const path = `/work-orders/${workOrderId}`;
    expect((await call('getWorkOrder', 'GET', path, owner.principal)).status).toBe(200);
    expect((await call('getWorkOrder', 'GET', path, member.principal)).status).toBe(200);
    expect((await call('getWorkOrder', 'GET', path, stranger)).status).toBe(403);
    expect((await call('getWorkOrder', 'GET', path, technician.principal)).status).toBe(403);
    expect(
      (await call('getWorkOrder', 'GET', `/work-orders/${randomUUID()}`, owner.principal)).status,
    ).toBe(403);
    const status = await call(
      'getCustomerApprovalStatus',
      'GET',
      `${path}/approval-status`,
      owner.principal,
    );
    expect(status.status).toBe(200);
    const pending = (
      status.body as {
        data: {
          pending: { scope_change_id: string; version: number; proposed_scope_version_id: string };
        };
      }
    ).data.pending;
    const decision = {
      expected_version: pending.version,
      proposed_scope_version_id: pending.proposed_scope_version_id,
    };
    const approve = (who: Principal) =>
      call(
        'approveScopeChange',
        'POST',
        `${path}/scope-changes/${pending.scope_change_id}/approve`,
        who,
        decision,
      );
    // a member holds no decision key; the owner with an old sign-in is asked to sign in again
    expect((await approve(member.principal)).status).toBe(403);
    const old = await approve(sessionAs(owner.principal, 'stale'));
    expect(old.status).toBe(401);
    expect(codeOf(old)).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect((await approve(technician.principal)).status).toBe(403);
    const approved = await approve(owner.principal);
    expect(approved.status).toBe(200);
    expect(workOrder(approved).state).toBe('IN_PROGRESS');
    version = workOrder(approved).version;
    const again = await approve(owner.principal);
    expect(again.status).toBe(409);
  });

  test('evidence through the storage contract: a link within the decided limits, verified before it is attached; completion refuses with no governed list', async () => {
    const base = `/technician/work-orders/${workOrderId}`;
    const tooBig = await call(
      'requestCompletionEvidenceUpload',
      'POST',
      `${base}/evidence`,
      technician.principal,
      {
        evidence_kind: 'AFTER',
        content_type: 'image/jpeg',
        size_bytes: 20_971_521,
      },
    );
    expect(codeOf(tooBig)).toBe('SERVICE_EVIDENCE_LIMIT_EXCEEDED');
    const asked = await call(
      'requestCompletionEvidenceUpload',
      'POST',
      `${base}/evidence`,
      technician.principal,
      {
        evidence_kind: 'AFTER',
        content_type: 'image/heic',
        size_bytes: 1234,
      },
    );
    expect(asked.status).toBe(201);
    const evidenceId = (asked.body as { data: { evidence: { id: string } } }).data.evidence.id;
    const notYet = await call(
      'attachCompletionEvidence',
      'POST',
      `${base}/evidence/${evidenceId}/attach`,
      technician.principal,
    );
    expect(codeOf(notYet)).toBe('SERVICE_EVIDENCE_NOT_UPLOADED');
    store.put(`work-orders/${workOrderId}/after/${evidenceId}`, {
      contentType: 'image/heic',
      sizeBytes: 1234,
    });
    const attached = await call(
      'attachCompletionEvidence',
      'POST',
      `${base}/evidence/${evidenceId}/attach`,
      technician.principal,
    );
    expect(attached.status).toBe(200);
    const complete = await call('completeWork', 'POST', `${base}/complete`, technician.principal, {
      expected_version: version,
    });
    expect(complete.status, JSON.stringify(complete.body)).toBe(422);
    expect(codeOf(complete)).toBe('SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED');
    // the homeowner reads no evidence
    expect(
      (await call('getCompletionEvidence', 'GET', `${base}/evidence`, owner.principal)).status,
    ).toBe(403);
  });

  test('the homeowner-instruction routes are staff only; with the work order not complete the sign-off is refused, not forced', async () => {
    const path = `/manage/work-orders/${workOrderId}`;
    for (const who of [owner.principal, technician.principal]) {
      expect(
        (
          await call('recordCustomerSignoff', 'POST', `${path}/customer-signoff`, who, {
            expected_version: version,
          })
        ).status,
      ).toBe(403);
    }
    const refused = await call(
      'recordCustomerSignoff',
      'POST',
      `${path}/customer-signoff`,
      staff.principal,
      {
        expected_version: version,
      },
    );
    expect(refused.status).toBe(409);
    expect(codeOf(refused)).toBe('SERVICE_INVALID_STATE_TRANSITION');
    const outcome = await call('recordServiceOutcome', 'POST', `${path}/outcome`, staff.principal, {
      expected_version: version,
      outcome_code: 'ANY_CODE',
    });
    expect(codeOf(outcome)).toBe('SERVICE_OUTCOME_CODES_UNCONFIGURED');
    expect((await call('getWorkOrderAsStaff', 'GET', path, staff.principal)).status).toBe(200);
    expect((await call('getWorkOrderAsStaff', 'GET', path, owner.principal)).status).toBe(403);
    const listed = await call(
      'listWorkOrdersForServiceRequestAsStaff',
      'GET',
      `/manage/service-requests/${requestId}/work-orders`,
      staff.principal,
    );
    expect(listed.status).toBe(200);
    expect(
      (
        await call(
          'listWorkOrdersForServiceRequest',
          'GET',
          `/service-requests/${requestId}/work-orders`,
          owner.principal,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          'listWorkOrdersForServiceRequest',
          'GET',
          `/service-requests/${requestId}/work-orders`,
          stranger,
        )
      ).status,
    ).toBe(403);
  });
});
