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
 * in the contractor of the work order's technician and the command re-checks the ACTIVE assignee and
 * the live assignment (review M1); homeowner routes are property-typed and the decision needs the
 * request's creator and a recent sign-in; every non-participant answers EXACTLY like the
 * Authorizer's deny (review m1). The Fulfillment rows are seeded (no booking route runs here); the
 * completion policy is not composed here (its own suite), so completion refuses.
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

interface Seeded {
  readonly requestId: string;
  readonly assignmentId: string;
}

interface Change {
  id: string;
  version: number;
  proposed_scope_version_id: string;
}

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
  let colleague: Person;
  let rival: Person;
  let technicianId = '';
  let colleagueTechnicianId = '';
  let owner: { principal: Principal; userId: string; householdId: string };
  let coOwner: Person;
  let member: Person;
  let otherHousehold: { principal: Principal; userId: string; householdId: string };
  let stranger: Principal;
  let staff: Person;
  let propertyId = '';
  let main: Seeded;
  let workOrderId = '';
  const store = createMemoryObjectStore({ ttlSeconds: 900 });

  const sql = (text: string, params: readonly (string | null)[] = []) => world.sql(text, params);

  let seedDay = 0;
  /** A service request of the owner's property, assigned to a technician, with an ARRIVED visit. */
  async function seedAssigned(technicianRow: string): Promise<Seeded> {
    const requestId = randomUUID();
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
      [candidateId, requestId, technicianRow],
    );
    const assignmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianRow],
    );
    // the technician is already on site: the work order catches up after its scope is confirmed
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now() + make_interval(days => $5::int),
               now() + make_interval(days => $5::int, hours => 2), now(), now())`,
      // a technician's live visits never overlap (migration 0047): each seed takes its own day
      [randomUUID(), requestId, assignmentId, technicianRow, String((seedDay += 1))],
    );
    return { requestId, assignmentId };
  }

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
    colleague = await world.member(company.id, 'technician');
    rival = other.tech;
    technicianId = randomUUID();
    colleagueTechnicianId = randomUUID();
    for (const [id, who, org] of [
      [technicianId, technician, company.id],
      [colleagueTechnicianId, colleague, company.id],
      [randomUUID(), rival, other.id],
    ] as const) {
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, org, who.userId],
      );
    }
    owner = await homeowner(a());
    member = await world.user();
    coOwner = await world.user();
    for (const [who, role] of [
      [member, 'member'],
      [coOwner, 'owner'],
    ] as const) {
      await sql(
        'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
        [owner.householdId, who.userId, role],
      );
    }
    otherHousehold = await homeowner(a());
    stranger = (await activeUser(a())).principal;
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    main = await seedAssigned(technicianId);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  // FIX-SVC-006: the technician-confirmed prices (ADR-0018 wire amounts)
  const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
  const FIRST_PRICE = {
    total: usd(12550),
    lines: [
      { kind: 'LABOR', amount: usd(8000) },
      { kind: 'MATERIALS', amount: usd(4550) },
    ],
  };
  const CHANGED_PRICE = {
    total: usd(14550),
    lines: [
      { kind: 'LABOR', amount: usd(10000) },
      { kind: 'MATERIALS', amount: usd(4550) },
    ],
  };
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
  /**
   * Status, the error block and the body's top-level keys (FIX-TECH-011 review m5: a refusal that also
   * carried `data` would differ), without the request ids of `meta`: what a caller can compare.
   */
  const answer = (response: { status: number; body: unknown }) => ({
    status: response.status,
    keys: Object.keys(response.body as object).sort(),
    error: (response.body as { error?: unknown }).error,
  });
  const workOrder = (response: { body: unknown }) =>
    (response.body as { data: { work_order: { id: string; state: string; version: number } } }).data
      .work_order;
  const create = async (assignmentId: string): Promise<{ id: string; version: number }> => {
    const made = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: assignmentId,
    });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    return workOrder(made);
  };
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
        assignment_id: main.assignmentId,
      });
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    }
    const oneFactor = await call(
      'createWorkOrder',
      'POST',
      '/manage/work-orders',
      sessionAs(staff.principal, 'one-factor'),
      { assignment_id: main.assignmentId },
    );
    // the staff rules refuse a one-factor session before authorisation (ADR-0014 decision 3)
    expect(oneFactor.status).toBe(401);
    expect(codeOf(oneFactor)).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    expect(
      (await call('createWorkOrder', 'POST', '/manage/work-orders', undefined, {})).status,
    ).toBe(401);
    const made = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: main.assignmentId,
    });
    expect(made.status).toBe(201);
    workOrderId = workOrder(made).id;
    version = workOrder(made).version;
    const again = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: main.assignmentId,
    });
    expect(again.status).toBe(200);
    const unknown = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
      assignment_id: randomUUID(),
    });
    expect(unknown.status).toBe(404);
    expect(codeOf(unknown)).toBe('SERVICE_ASSIGNMENT_NOT_FOUND');
  });

  test('review m1: every non-participant of a technician route answers exactly like the Authorizer deny (unknown id, another company, a same-company colleague, a non-ACTIVE assignee, an ended assignment)', async () => {
    const path = (id: string) => `/technician/work-orders/${id}`;
    const deny = answer(
      await call('getWorkOrderAsTechnician', 'GET', path(workOrderId), rival.principal),
    );
    expect(deny.status).toBe(403);
    expect((deny.error as { code: string }).code).toBe('AUTH_FORBIDDEN');
    const answers = [
      answer(
        await call('getWorkOrderAsTechnician', 'GET', path(randomUUID()), technician.principal),
      ),
      answer(await call('getWorkOrderAsTechnician', 'GET', path(workOrderId), colleague.principal)),
      answer(
        await call('acceptWorkOrder', 'POST', `${path(workOrderId)}/accept`, colleague.principal, {
          expected_version: version,
        }),
      ),
    ];
    // a suspended assignee, then an ended assignment, on work orders of their own
    const suspendedRow = randomUUID();
    const suspendedUser = await world.member(company.id, 'technician');
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'SUSPENDED')",
      [suspendedRow, company.id, suspendedUser.userId],
    );
    const suspended = await create((await seedAssigned(suspendedRow)).assignmentId);
    answers.push(
      answer(
        await call('getWorkOrderAsTechnician', 'GET', path(suspended.id), suspendedUser.principal),
      ),
    );
    const ended = await seedAssigned(colleagueTechnicianId);
    const endedWorkOrder = await create(ended.assignmentId);
    await sql(
      "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'REQUEST_CANCELLED' WHERE id = $1",
      [ended.assignmentId],
    );
    answers.push(
      answer(
        await call(
          'acceptWorkOrder',
          'POST',
          `${path(endedWorkOrder.id)}/accept`,
          colleague.principal,
          { expected_version: endedWorkOrder.version },
        ),
      ),
      // the participant check comes before the input and configuration checks (review m1)
      answer(
        await call(
          'requestCompletionEvidenceUpload',
          'POST',
          `${path(endedWorkOrder.id)}/evidence`,
          colleague.principal,
          { evidence_kind: 'NOT_A_KIND' },
        ),
      ),
    );
    for (const one of answers) expect(one).toEqual(deny);
    expect(
      (await call('getWorkOrderAsTechnician', 'GET', path(workOrderId), undefined)).status,
    ).toBe(401);
  });

  test('review m2: the list is authorised in the contractor its path names and returns only work orders of that contractor', async () => {
    const mine = await call(
      'listMyWorkOrders',
      'GET',
      `/technician/contractors/${company.id}/work-orders`,
      technician.principal,
    );
    expect(mine.status).toBe(200);
    expect(
      (mine.body as { data: { work_orders: { id: string }[] } }).data.work_orders.map((w) => w.id),
    ).toEqual([workOrderId]);
    // a technician of two companies: each list holds its own company's work orders only
    const both = await world.member(company.id, 'technician');
    await world.enroll(both, other.id, 'technician');
    const inCompany = randomUUID();
    const inOther = randomUUID();
    for (const [id, org] of [
      [inCompany, company.id],
      [inOther, other.id],
    ] as const) {
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, org, both.userId],
      );
    }
    const first = await create((await seedAssigned(inCompany)).assignmentId);
    const second = await create((await seedAssigned(inOther)).assignmentId);
    const listOf = async (contractor: string) =>
      (
        (
          await call(
            'listMyWorkOrders',
            'GET',
            `/technician/contractors/${contractor}/work-orders`,
            both.principal,
          )
        ).body as { data: { work_orders: { id: string }[] } }
      ).data.work_orders.map((w) => w.id);
    expect(await listOf(company.id)).toEqual([first.id]);
    expect(await listOf(other.id)).toEqual([second.id]);
    // not a member of that contractor, or an unknown one: the Authorizer denies
    for (const contractor of [other.id, randomUUID()]) {
      expect(
        (
          await call(
            'listMyWorkOrders',
            'GET',
            `/technician/contractors/${contractor}/work-orders`,
            technician.principal,
          )
        ).status,
      ).toBe(403);
    }
  });

  test('the technician path through the routes: accept, finding, confirm (caught up to ARRIVED), start, scope change; a stale version is 409', async () => {
    const base = `/technician/work-orders/${workOrderId}`;
    const stale = await call('acceptWorkOrder', 'POST', `${base}/accept`, technician.principal, {
      expected_version: version + 5,
    });
    expect(stale.status).toBe(409);
    expect(codeOf(stale)).toBe('VERSION_CONFLICT');
    // FIX-TECH-007 D-3: the read states what the command accepts, by its own rules
    const findingsRead = async () => {
      const read = await call(
        'getTechnicianFindings',
        'GET',
        `${base}/findings`,
        technician.principal,
      );
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      return (
        read.body as {
          data: {
            findings: { id: string }[];
            work_order_version: number;
            can_record_finding: boolean;
            correctable_finding_ids: string[];
            can_accept_work_order: boolean;
          };
        }
      ).data;
    };
    expect(await findingsRead()).toMatchObject({
      findings: [],
      work_order_version: version,
      can_record_finding: false, // CREATED: the state rule refuses a finding
      correctable_finding_ids: [],
      can_accept_work_order: true, // CREATED: AcceptWorkOrder would accept it
    });
    // another technician of the same company reads nothing (the non-participant answer)
    const colleagueRead = await call(
      'getTechnicianFindings',
      'GET',
      `${base}/findings`,
      colleague.principal,
    );
    expect(colleagueRead.status).toBe(403);
    // FIX-TECH-008 D-3: the scope read states what ConfirmScope and StartWork accept, by their own steps
    const scopeRead = async () => {
      const read = await call(
        'getCurrentScopeAsTechnician',
        'GET',
        `${base}/scope`,
        technician.principal,
      );
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      return (
        read.body as {
          data: {
            current: { id: string } | null;
            work_order_version: number;
            can_confirm_scope: boolean;
            can_confirm_scope_with_price: boolean;
            can_start_work: boolean;
          };
        }
      ).data;
    };
    expect(await scopeRead()).toMatchObject({
      current: null,
      work_order_version: version,
      can_confirm_scope: false, // CREATED: ConfirmScope's move refuses
      can_confirm_scope_with_price: false,
      can_start_work: false,
    });
    expect(workOrder(await step('acceptWorkOrder', `${base}/accept`)).state).toBe('TECH_REVIEW');
    expect(await scopeRead()).toMatchObject({
      current: null,
      work_order_version: version,
      // FIX-TECH-021 D-1, D-4: the review has begun; a scope may be confirmed only with a price
      can_confirm_scope: false,
      can_confirm_scope_with_price: true,
      can_start_work: false, // no valid scope: work cannot start
    });
    // FIX-TECH-021 D-3: the retired confirmScope refuses a body without a price; nothing is written
    const retired = await call(
      'confirmScope',
      'POST',
      `${base}/scope/confirm`,
      technician.principal,
      {
        expected_version: version,
        work_description: 'Clear the line.',
      },
    );
    expect(answer(retired)).toMatchObject({
      status: 409,
      error: { code: 'SERVICE_PRECONDITION_NOT_MET', details: { precondition: 'PRICE_REQUIRED' } },
    });
    // FIX-TECH-021 D-2: confirmScopeV2 requires the price: absent or null is refused by name
    for (const missing of [{}, { price: null }]) {
      const refused = await call(
        'confirmScopeV2',
        'POST',
        `${base}/scope/confirm/v2`,
        technician.principal,
        { expected_version: version, work_description: 'Clear the line.', ...missing },
      );
      expect(answer(refused)).toMatchObject({
        status: 400,
        error: { code: 'SERVICE_REQUEST_INVALID', details: { fields: ['price'] } },
      });
    }
    expect(await scopeRead()).toMatchObject({ current: null, work_order_version: version });
    // FIX-TECH-008 AC-2 over HTTP: the server refuses to start work while no scope is confirmed
    const early = await call('startWork', 'POST', `${base}/start`, technician.principal, {
      expected_version: version,
    });
    expect([early.status, codeOf(early)]).toEqual([409, 'SERVICE_INVALID_STATE_TRANSITION']);
    expect(await findingsRead()).toMatchObject({
      work_order_version: version,
      can_record_finding: true,
      can_accept_work_order: false, // accepted: the review has begun
    });
    const recorded = await step('recordTechnicianFinding', `${base}/findings`, {
      description: 'Blocked condensate line.',
      observed_at: new Date().toISOString(),
    });
    const firstId = (recorded.body as { data: { finding: { id: string } } }).data.finding.id;
    expect(await findingsRead()).toMatchObject({
      findings: [{ id: firstId }],
      work_order_version: version,
      can_record_finding: true,
      correctable_finding_ids: [firstId],
    });
    const corrected = await step('recordTechnicianFinding', `${base}/findings`, {
      description: 'Blocked condensate line and a cracked trap.',
      observed_at: new Date().toISOString(),
      supersedes_finding_id: firstId,
    });
    const secondId = (corrected.body as { data: { finding: { id: string } } }).data.finding.id;
    // a corrected finding is no longer offered for correction; the correction is
    expect((await findingsRead()).correctable_finding_ids).toEqual([secondId]);
    // FIX-SVC-006: an invalid price is refused with its field paths, after the actor check passed
    const badPrice = await call(
      'confirmScopeV2',
      'POST',
      `${base}/scope/confirm/v2`,
      technician.principal,
      {
        expected_version: version,
        work_description: 'Clear the line.',
        price: { lines: [{ kind: 'LABOR', amount: usd(8000) }], total: usd(8001) },
      },
    );
    expect(answer(badPrice)).toMatchObject({
      status: 400,
      error: { code: 'SERVICE_REQUEST_INVALID', details: { fields: ['price.total'] } },
    });
    // D-12: the closed body refuses any other key, an estimate among them
    const estimate = await call(
      'confirmScopeV2',
      'POST',
      `${base}/scope/confirm/v2`,
      technician.principal,
      {
        expected_version: version,
        work_description: 'Clear the line.',
        price: FIRST_PRICE,
        estimate: usd(8000),
      },
    );
    expect(estimate.status).toBe(400);
    const confirmed = await step('confirmScopeV2', `${base}/scope/confirm/v2`, {
      work_description: 'Clear the line.',
      price: FIRST_PRICE,
    });
    expect(workOrder(confirmed).state).toBe('ARRIVED');
    expect(
      (confirmed.body as { data: { scope_version: { price: unknown } } }).data.scope_version.price,
    ).toEqual(FIRST_PRICE);
    const confirmedId = (confirmed.body as { data: { scope_version: { id: string } } }).data
      .scope_version.id;
    expect(await scopeRead()).toMatchObject({
      current: { id: confirmedId },
      work_order_version: version,
      can_confirm_scope: false, // confirmed: ConfirmScope's move refuses a second confirmation
      can_confirm_scope_with_price: false,
      can_start_work: true, // caught up to the visit: StartWork would accept
    });
    // the household reads the same scope and is never offered a technician command
    const household = await call(
      'getCurrentScope',
      'GET',
      `/work-orders/${workOrderId}/scope`,
      owner.principal,
    );
    expect(household.status).toBe(200);
    expect(household.body).toMatchObject({
      data: {
        work_order_version: version,
        can_confirm_scope: false,
        can_start_work: false,
        can_request_scope_change: false,
        can_record_rejection_path: false,
        rejection_path: null,
        can_confirm_scope_with_price: false,
        can_request_scope_change_with_price: false,
      },
    });
    expect(workOrder(await step('startWork', `${base}/start`)).state).toBe('IN_PROGRESS');
    expect(await scopeRead()).toMatchObject({
      work_order_version: version,
      can_confirm_scope: false,
      can_start_work: false, // started: StartWork's move refuses
      // FIX-TECH-009 D-3 with FIX-TECH-021 D-1, D-4: in progress; a change WITHOUT a price would
      // be PRICE_REQUIRED (proved just below), a change with one is offered
      can_request_scope_change: false,
      can_request_scope_change_with_price: true,
      can_record_rejection_path: false,
      rejection_path: null,
    });
    // D-4 / FIX-TECH-021 D-3: the retired requestScopeChange refuses a proposal without a price
    const unpriced = await call(
      'requestScopeChange',
      'POST',
      `${base}/scope-changes`,
      technician.principal,
      {
        expected_version: version,
        work_description: 'Clear the line and replace the trap.',
      },
    );
    expect(answer(unpriced)).toMatchObject({
      status: 409,
      error: { code: 'SERVICE_PRECONDITION_NOT_MET', details: { precondition: 'PRICE_REQUIRED' } },
    });
    const changed = await step('requestScopeChangeV2', `${base}/scope-changes/v2`, {
      work_description: 'Clear the line and replace the trap.',
      price: CHANGED_PRICE,
    });
    expect(changed.status).toBe(201);
    // OD-W5-06: one pending change; no second is offered
    expect(await scopeRead()).toMatchObject({ can_request_scope_change_with_price: false });
    const scope = await call(
      'getCurrentScopeAsTechnician',
      'GET',
      `${base}/scope`,
      technician.principal,
    );
    expect((scope.body as { data: { current: { price: unknown } } }).data.current.price).toEqual(
      FIRST_PRICE,
    );
    const named = await call('startWork', 'POST', `${base}/start`, technician.principal, {
      expected_version: version,
      actor: technician.userId,
    });
    expect(named.status).toBe(400);
  });

  // FIX-SVC-006 review m5 (ADR-0018 M-8, Verification): the largest amount round-trips exactly
  test('the largest representable amount (9007199254740991 minor units) round-trips through the API exactly; price null is refused', async () => {
    const made = await create((await seedAssigned(technicianId)).assignmentId);
    const base = `/technician/work-orders/${made.id}`;
    const accepted = await call('acceptWorkOrder', 'POST', `${base}/accept`, technician.principal, {
      expected_version: made.version,
    });
    expect(accepted.status).toBe(200);
    const at = workOrder(accepted).version;
    const nulled = await call(
      'confirmScopeV2',
      'POST',
      `${base}/scope/confirm/v2`,
      technician.principal,
      {
        expected_version: at,
        work_description: 'Largest amount.',
        price: null,
      },
    );
    expect(answer(nulled)).toMatchObject({
      status: 400,
      error: { code: 'SERVICE_REQUEST_INVALID', details: { fields: ['price'] } },
    });
    const MAX = usd(9007199254740991);
    const largest = { lines: [{ kind: 'LABOR', amount: MAX }], total: MAX };
    const confirmed = await call(
      'confirmScopeV2',
      'POST',
      `${base}/scope/confirm/v2`,
      technician.principal,
      {
        expected_version: at,
        work_description: 'Largest amount.',
        price: largest,
      },
    );
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(
      (confirmed.body as { data: { scope_version: { price: unknown } } }).data.scope_version.price,
    ).toEqual({ total: MAX, lines: [{ kind: 'LABOR', amount: MAX }] });
    const read = await call(
      'getCurrentScope',
      'GET',
      `/work-orders/${made.id}/scope`,
      owner.principal,
    );
    expect((read.body as { data: { current: { price: unknown } } }).data.current.price).toEqual({
      total: MAX,
      lines: [{ kind: 'LABOR', amount: MAX }],
    });
    // one more minor unit is beyond the representation (M-6): refused, never rounded
    const beyond = { amount_minor: 9007199254740992, currency: 'USD' };
    const refused = await call(
      'requestScopeChangeV2',
      'POST',
      `${base}/scope-changes/v2`,
      technician.principal,
      {
        expected_version: workOrder(confirmed).version,
        work_description: 'Beyond.',
        price: { lines: [{ kind: 'LABOR', amount: beyond }], total: beyond },
      },
    );
    expect(answer(refused)).toMatchObject({
      status: 400,
      error: {
        code: 'SERVICE_REQUEST_INVALID',
        details: { fields: ['price.lines[0].amount', 'price.total'] },
      },
    });
  });

  test('homeowner routes: owner, co-owner and member read; only the creator decides, after a recent sign-in; every other caller answers exactly like the Authorizer deny', async () => {
    const path = `/work-orders/${workOrderId}`;
    for (const who of [owner.principal, coOwner.principal, member.principal]) {
      expect((await call('getWorkOrder', 'GET', path, who)).status).toBe(200);
    }
    const deny = answer(await call('getWorkOrder', 'GET', path, stranger));
    expect(deny).toMatchObject({ status: 403, error: { code: 'AUTH_FORBIDDEN' } });
    expect(answer(await call('getWorkOrder', 'GET', path, otherHousehold.principal))).toEqual(deny);
    expect(
      answer(await call('getWorkOrder', 'GET', `/work-orders/${randomUUID()}`, owner.principal)),
    ).toEqual(deny);
    const status = await call(
      'getCustomerApprovalStatus',
      'GET',
      `${path}/approval-status`,
      owner.principal,
    );
    const pending = (
      status.body as {
        data: {
          pending: {
            scope_change_id: string;
            version: number;
            proposed_scope_version_id: string;
            base_price: unknown;
            proposed_price: unknown;
            price_change: unknown;
          };
        };
      }
    ).data.pending;
    // FIX-SVC-006 D-7: both prices and the signed change the homeowner approves
    expect(pending.base_price).toEqual(FIRST_PRICE);
    expect(pending.proposed_price).toEqual(CHANGED_PRICE);
    expect(pending.price_change).toEqual(usd(2000));
    // FIX-HO-012 D-2: the read states who may decide now, by the commands' own steps: the creator
    // yes; a co-owner who did not make the request and a member read the change but may not
    const rights = async (who: Principal) => {
      const read = await call('getCustomerApprovalStatus', 'GET', `${path}/approval-status`, who);
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      const data = (
        read.body as {
          data: {
            pending: unknown;
            can_approve_scope_change: boolean;
            can_reject_scope_change: boolean;
          };
        }
      ).data;
      return [data.pending !== null, data.can_approve_scope_change, data.can_reject_scope_change];
    };
    expect(await rights(owner.principal)).toEqual([true, true, true]);
    expect(await rights(coOwner.principal)).toEqual([true, false, false]);
    expect(await rights(member.principal)).toEqual([true, false, false]);
    // FIX-TECH-021 review MAJOR-1 (OD-SVC-006-03 option C): only the request's creator reads the
    // price on the three household reads; a co-owner who did not make the request and a member read
    // the words with every price withheld; the work order's technician reads it on its own reads
    const prices = async (who: Principal) => {
      const read = async (op: string, suffix: string) => {
        const got = await call(op, 'GET', `${path}${suffix}`, who);
        expect(got.status, JSON.stringify(got.body)).toBe(200);
        return (got.body as { data: Record<string, unknown> }).data;
      };
      const current = (await read('getCurrentScope', '/scope')) as {
        current: { price: unknown; work_description: string } | null;
      };
      const history = (await read('getScopeHistory', '/scope-history')) as {
        versions: { price: unknown; work_description: string }[];
      };
      const approval = (await read('getCustomerApprovalStatus', '/approval-status')) as {
        pending: { base_price: unknown; proposed_price: unknown; price_change: unknown } | null;
      };
      return {
        current: current.current?.price ?? null,
        history: history.versions.map((v) => v.price),
        pending: [
          approval.pending?.base_price ?? null,
          approval.pending?.proposed_price ?? null,
          approval.pending?.price_change ?? null,
        ],
        words: history.versions.map((v) => v.work_description),
      };
    };
    const creatorSees = await prices(owner.principal);
    expect(creatorSees.current).toEqual(FIRST_PRICE);
    expect(creatorSees.history).toEqual([FIRST_PRICE, CHANGED_PRICE]);
    expect(creatorSees.pending).toEqual([FIRST_PRICE, CHANGED_PRICE, usd(2000)]);
    for (const who of [coOwner.principal, member.principal]) {
      expect(await prices(who)).toEqual({
        current: null,
        history: [null, null],
        pending: [null, null, null],
        words: creatorSees.words,
      });
    }
    const techScope = await call(
      'getCurrentScopeAsTechnician',
      'GET',
      `/technician/work-orders/${workOrderId}/scope`,
      technician.principal,
    );
    expect(
      (techScope.body as { data: { current: { price: unknown } } }).data.current.price,
    ).toEqual(FIRST_PRICE);
    const techHistory = await call(
      'getScopeHistoryAsTechnician',
      'GET',
      `/technician/work-orders/${workOrderId}/scope-history`,
      technician.principal,
    );
    expect(
      (techHistory.body as { data: { versions: { price: unknown }[] } }).data.versions.map(
        (v) => v.price,
      ),
    ).toEqual([FIRST_PRICE, CHANGED_PRICE]);
    const decision = {
      expected_version: pending.version,
      proposed_scope_version_id: pending.proposed_scope_version_id,
    };
    const approve = (who: Principal, changeId = pending.scope_change_id) =>
      call(
        'approveScopeChange',
        'POST',
        `${path}/scope-changes/${changeId}/approve`,
        who,
        decision,
      );
    // the member holds no decision key (Authorizer); the co-owner holds it but did not make the
    // request (command); the technician and another household hold neither: one answer
    for (const who of [
      member.principal,
      coOwner.principal,
      technician.principal,
      otherHousehold.principal,
    ]) {
      expect(answer(await approve(who))).toEqual(deny);
    }
    const old = await approve(sessionAs(owner.principal, 'stale'));
    expect(old.status).toBe(401);
    expect(codeOf(old)).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    // an unknown change id is the creator's own 404 (a participant learns nothing new)
    expect(answer(await approve(owner.principal, randomUUID()))).toMatchObject({
      status: 404,
      error: { code: 'SERVICE_SCOPE_CHANGE_NOT_FOUND' },
    });
    const approved = await approve(owner.principal);
    expect(approved.status).toBe(200);
    expect(workOrder(approved).state).toBe('IN_PROGRESS');
    version = workOrder(approved).version;
    expect((await approve(owner.principal)).status).toBe(409);
    // FIX-HO-012 D-2: once decided, nothing is offered to anyone
    for (const who of [owner.principal, coOwner.principal, member.principal]) {
      expect(await rights(who)).toEqual([false, false, false]);
    }
  });

  test('evidence through the storage contract; a foreign evidence id answers like an unknown one; completion refuses with no policy composed', async () => {
    const base = `/technician/work-orders/${workOrderId}`;
    const tooBig = await call(
      'requestCompletionEvidenceUpload',
      'POST',
      `${base}/evidence`,
      technician.principal,
      { evidence_kind: 'AFTER', content_type: 'image/jpeg', size_bytes: 20_971_521 },
    );
    expect(codeOf(tooBig)).toBe('SERVICE_EVIDENCE_LIMIT_EXCEEDED');
    const asked = await call(
      'requestCompletionEvidenceUpload',
      'POST',
      `${base}/evidence`,
      technician.principal,
      { evidence_kind: 'AFTER', content_type: 'image/heic', size_bytes: 1234 },
    );
    expect(asked.status).toBe(201);
    const evidenceId = (asked.body as { data: { evidence: { id: string } } }).data.evidence.id;
    const attach = (id: string, onWorkOrder = workOrderId) =>
      call(
        'attachCompletionEvidence',
        'POST',
        `/technician/work-orders/${onWorkOrder}/evidence/${id}/attach`,
        technician.principal,
      );
    expect(codeOf(await attach(evidenceId))).toBe('SERVICE_EVIDENCE_NOT_UPLOADED');
    // this work order's evidence id named on another work order of the same technician: like an unknown id
    const elsewhere = await create((await seedAssigned(technicianId)).assignmentId);
    expect(answer(await attach(evidenceId, elsewhere.id))).toEqual(
      answer(await attach(randomUUID(), elsewhere.id)),
    );
    store.put(`work-orders/${workOrderId}/after/${evidenceId}`, {
      contentType: 'image/heic',
      sizeBytes: 1234,
    });
    expect((await attach(evidenceId)).status).toBe(200);
    const complete = await call('completeWork', 'POST', `${base}/complete`, technician.principal, {
      expected_version: version,
    });
    expect([complete.status, codeOf(complete)]).toEqual([
      422,
      'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
    ]);
    expect(
      (await call('getCompletionEvidence', 'GET', `${base}/evidence`, owner.principal)).status,
    ).toBe(403);
  });

  test('review M3: after a rejection the technician records the path and staff confirm it; review M5: the sign-off is a cited power action', async () => {
    const seeded = await seedAssigned(technicianId);
    const made = await create(seeded.assignmentId);
    version = made.version;
    const base = `/technician/work-orders/${made.id}`;
    await step('acceptWorkOrder', `${base}/accept`);
    await step('confirmScopeV2', `${base}/scope/confirm/v2`, {
      work_description: 'Clear the line.',
      price: FIRST_PRICE,
    });
    await step('startWork', `${base}/start`);
    // FIX-TECH-009 D-3: the technician's scope read states what the two commands accept now
    const changeRead = async () => {
      const read = await call(
        'getCurrentScopeAsTechnician',
        'GET',
        `${base}/scope`,
        technician.principal,
      );
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      return (
        read.body as {
          data: {
            work_order_version: number;
            can_request_scope_change: boolean;
            can_request_scope_change_with_price: boolean;
            can_record_rejection_path: boolean;
            rejection_path: {
              scope_change_id: string;
              choice: string;
              confirmed_at: string | null;
            } | null;
          };
        }
      ).data;
    };
    expect(await changeRead()).toMatchObject({
      work_order_version: version,
      // FIX-TECH-021 D-1, D-4: in progress; only a priced change is offered
      can_request_scope_change: false,
      can_request_scope_change_with_price: true,
      can_record_rejection_path: false,
      rejection_path: null,
    });
    const changed = await step('requestScopeChangeV2', `${base}/scope-changes/v2`, {
      work_description: 'And the trap.',
      price: CHANGED_PRICE,
    });
    const change = (changed.body as { data: { scope_change: Change } }).data.scope_change;
    expect(await changeRead()).toMatchObject({
      work_order_version: version,
      can_request_scope_change_with_price: false, // OD-W5-06: one pending change per work order
      can_record_rejection_path: false,
    });
    // FIX-TECH-009 AC-2 over HTTP: a second proposal at the current version is refused with its reason
    const second = await call(
      'requestScopeChangeV2',
      'POST',
      `${base}/scope-changes/v2`,
      technician.principal,
      { expected_version: version, work_description: 'And the valve.', price: CHANGED_PRICE },
    );
    expect([second.status, codeOf(second)]).toEqual([409, 'SERVICE_SCOPE_CHANGE_PENDING']);
    const rejected = await call(
      'rejectScopeChange',
      'POST',
      `/work-orders/${made.id}/scope-changes/${change.id}/reject`,
      owner.principal,
      {
        expected_version: change.version,
        proposed_scope_version_id: change.proposed_scope_version_id,
      },
    );
    expect(workOrder(rejected).state).toBe('CUSTOMER_REJECTED');
    version = workOrder(rejected).version;
    expect(await changeRead()).toMatchObject({
      work_order_version: version,
      can_request_scope_change_with_price: false,
      can_record_rejection_path: true, // rejected, nothing recorded yet
      rejection_path: null,
    });
    // the homeowner and staff cannot record the technician's choice
    for (const who of [owner.principal, staff.principal]) {
      expect(
        (
          await call('recordRejectionPathChoice', 'POST', `${base}/rejection-path`, who, {
            expected_version: version,
            choice: 'RESUME',
          })
        ).status,
      ).toBe(403);
    }
    const recorded = await step('recordRejectionPathChoice', `${base}/rejection-path`, {
      choice: 'RESUME',
    });
    expect(recorded.status).toBe(201);
    expect(await changeRead()).toMatchObject({
      work_order_version: version,
      can_request_scope_change_with_price: false,
      can_record_rejection_path: false, // once per rejected change
      rejection_path: { scope_change_id: change.id, choice: 'RESUME', confirmed_at: null },
    });
    // review m6: after a rejection with a recorded path, the household is still told nothing of it
    const householdRead = await call(
      'getCurrentScope',
      'GET',
      `/work-orders/${made.id}/scope`,
      owner.principal,
    );
    expect(householdRead.status).toBe(200);
    expect(householdRead.body).toMatchObject({
      data: {
        can_request_scope_change: false,
        can_request_scope_change_with_price: false,
        can_record_rejection_path: false,
        rejection_path: null,
      },
    });
    const read = await call(
      'getRejectionPath',
      'GET',
      `/manage/work-orders/${made.id}/rejection-path`,
      staff.principal,
    );
    expect(
      (read.body as { data: { rejection_path: { choice: string } } }).data.rejection_path.choice,
    ).toBe('RESUME');
    for (const who of [technician.principal, owner.principal]) {
      expect(
        (
          await call(
            'confirmRejectionPath',
            'POST',
            `/manage/work-orders/${made.id}/rejection-path/confirm`,
            who,
            { expected_version: version },
          )
        ).status,
      ).toBe(403);
    }
    const confirmed = await step(
      'confirmRejectionPath',
      `/manage/work-orders/${made.id}/rejection-path/confirm`,
      {},
      staff.principal,
    );
    expect(workOrder(confirmed).state).toBe('IN_PROGRESS');
    const afterConfirm = await changeRead();
    expect(afterConfirm).toMatchObject({
      work_order_version: version,
      can_request_scope_change: false, // FIX-TECH-021 D-1: never without a price
      can_request_scope_change_with_price: true, // work resumed on the last authorised scope
      can_record_rejection_path: false,
      rejection_path: { scope_change_id: change.id, choice: 'RESUME' },
    });
    expect(afterConfirm.rejection_path?.confirmed_at).toEqual(expect.any(String));

    // the sign-off: staff only, a power action (a sign-in within 15 minutes), a cited instruction
    const signoffPath = `/manage/work-orders/${workOrderId}/customer-signoff`;
    const current = (
      (
        await call(
          'getWorkOrderAsStaff',
          'GET',
          `/manage/work-orders/${workOrderId}`,
          staff.principal,
        )
      ).body as { data: { version: number } }
    ).data.version;
    const body = {
      expected_version: current,
      instruction_reference: 'Homeowner phoned on 2026-11-24 and asked us to sign off.',
      instruction_received_at: new Date().toISOString(),
    };
    for (const who of [owner.principal, technician.principal]) {
      expect((await call('recordCustomerSignoff', 'POST', signoffPath, who, body)).status).toBe(
        403,
      );
    }
    const old = await call(
      'recordCustomerSignoff',
      'POST',
      signoffPath,
      sessionAs(staff.principal, 'stale'),
      body,
    );
    expect([old.status, codeOf(old)]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    const uncited = await call('recordCustomerSignoff', 'POST', signoffPath, staff.principal, {
      expected_version: current,
      instruction_received_at: new Date().toISOString(),
    });
    expect(uncited.status).toBe(400);
    // the work order is not complete: refused, not forced
    const notComplete = await call(
      'recordCustomerSignoff',
      'POST',
      signoffPath,
      staff.principal,
      body,
    );
    expect([notComplete.status, codeOf(notComplete)]).toEqual([
      409,
      'SERVICE_INVALID_STATE_TRANSITION',
    ]);
    const forStaff = await call(
      'listWorkOrdersForServiceRequestAsStaff',
      'GET',
      `/manage/service-requests/${main.requestId}/work-orders`,
      staff.principal,
    );
    expect(forStaff.status).toBe(200);
    const forOwner = await call(
      'listWorkOrdersForServiceRequest',
      'GET',
      `/service-requests/${main.requestId}/work-orders`,
      owner.principal,
    );
    expect(forOwner.status).toBe(200);
    // the homeowner's answer adds whether work was ever started; the staff's does not
    const orders = (answer: typeof forOwner) =>
      (answer.body as { data: { work_orders: Record<string, unknown>[] } }).data.work_orders;
    expect(orders(forStaff).filter((one) => 'work_start' in one)).toEqual([]);
    expect(orders(forOwner)).toEqual(
      orders(forStaff).map((one) => ({ ...one, work_start: 'STARTED' })),
    );
    expect(
      (
        await call(
          'listWorkOrdersForServiceRequest',
          'GET',
          `/service-requests/${main.requestId}/work-orders`,
          stranger,
        )
      ).status,
    ).toBe(403);
  });

  test('FIX-TECH-011 D-3: the parts read over HTTP lists every part with no price, states what the record accepts, and every non-participant answers exactly like the Authorizer deny', async () => {
    const own = await create((await seedAssigned(technicianId)).assignmentId);
    const base = `/technician/work-orders/${own.id}`;
    let v = own.version;
    const move = async (operationId: string, path: string, body: Record<string, unknown> = {}) => {
      const response = await call(operationId, 'POST', `${base}${path}`, technician.principal, {
        expected_version: v,
        ...body,
      });
      expect(response.status, `${operationId} ${JSON.stringify(response.body)}`).toBeLessThan(300);
      v = workOrder(response).version;
      return response;
    };
    const partsRead = async (who: Principal = technician.principal, id = own.id) =>
      call('getInstalledPartsAsTechnician', 'GET', `/technician/work-orders/${id}/parts`, who);
    interface Parts {
      parts: Record<string, unknown>[];
      work_order_version: number;
      can_record_part: boolean;
      correctable_part_ids: string[];
    }
    const data = (response: { body: unknown }) => (response.body as { data: Parts }).data;
    const created = await partsRead();
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(data(created)).toEqual({
      work_order_id: own.id,
      parts: [],
      work_order_version: v,
      can_record_part: false, // CREATED: the state rule refuses a part
      correctable_part_ids: [],
    });
    await move('acceptWorkOrder', '/accept');
    await move('confirmScopeV2', '/scope/confirm/v2', {
      work_description: 'Replace the trap.',
      price: FIRST_PRICE,
    });
    await move('startWork', '/start');
    expect(data(await partsRead())).toMatchObject({
      work_order_version: v,
      can_record_part: true,
      correctable_part_ids: [],
    });
    const first = await move('recordInstalledPart', '/parts', {
      description: 'P-trap',
      quantity: 2,
      installed_at: new Date().toISOString(),
      manufacturer: 'Acme',
    });
    const a = (first.body as { data: { installed_part: { id: string } } }).data.installed_part;
    const second = await move('recordInstalledPart', '/parts', {
      description: 'P-trap, 1.5 inch',
      quantity: 1,
      installed_at: new Date().toISOString(),
      supersedes_installed_part_id: a.id,
    });
    const b = (second.body as { data: { installed_part: { id: string } } }).data.installed_part;
    const read = data(await partsRead());
    expect(read.parts).toEqual([
      (first.body as { data: { installed_part: unknown } }).data.installed_part,
      (second.body as { data: { installed_part: unknown } }).data.installed_part,
    ]);
    expect(read).toMatchObject({ work_order_version: v, can_record_part: true });
    expect(read.correctable_part_ids).toEqual([b.id]);
    // OD-W5-04: no money field anywhere in the read
    expect(JSON.stringify(read)).not.toMatch(/price|amount|cost|currency|minor/i);
    // a second correction of the same part is refused by the command the read follows
    const again = await call('recordInstalledPart', 'POST', `${base}/parts`, technician.principal, {
      expected_version: v,
      description: 'Again',
      quantity: 1,
      installed_at: new Date().toISOString(),
      supersedes_installed_part_id: a.id,
    });
    expect([again.status, codeOf(again)]).toEqual([409, 'SERVICE_PRECONDITION_NOT_MET']);

    // lesson 1: one byte-identical refusal for every non-participant
    const deny = answer(await partsRead(rival.principal));
    expect(deny.status).toBe(403);
    // review m5: a refusal carries the error and the request ids only, never data
    expect(deny.keys).toEqual(['error', 'meta']);
    expect((deny.error as { code: string }).code).toBe('AUTH_FORBIDDEN');
    const answers = [
      answer(await partsRead(technician.principal, randomUUID())),
      answer(await partsRead(colleague.principal)),
      answer(await partsRead(owner.principal)),
      answer(await partsRead(stranger)),
    ];
    const suspendedRow = randomUUID();
    const suspendedUser = await world.member(company.id, 'technician');
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'SUSPENDED')",
      [suspendedRow, company.id, suspendedUser.userId],
    );
    const suspended = await create((await seedAssigned(suspendedRow)).assignmentId);
    answers.push(answer(await partsRead(suspendedUser.principal, suspended.id)));
    const ended = await seedAssigned(colleagueTechnicianId);
    const endedWorkOrder = await create(ended.assignmentId);
    await sql(
      "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'REQUEST_CANCELLED' WHERE id = $1",
      [ended.assignmentId],
    );
    answers.push(answer(await partsRead(colleague.principal, endedWorkOrder.id)));
    for (const one of answers) expect(one).toEqual(deny);
    expect(
      (await call('getInstalledPartsAsTechnician', 'GET', `${base}/parts`, undefined)).status,
    ).toBe(401);
  });

  test('FIX-TECH-022 D-3: the task read over HTTP lists every task with no price, names the version a task is recorded under, and every non-participant answers exactly like the Authorizer deny', async () => {
    const own = await create((await seedAssigned(technicianId)).assignmentId);
    const base = `/technician/work-orders/${own.id}`;
    let v = own.version;
    const move = async (operationId: string, path: string, body: Record<string, unknown> = {}) => {
      const response = await call(operationId, 'POST', `${base}${path}`, technician.principal, {
        expected_version: v,
        ...body,
      });
      expect(response.status, `${operationId} ${JSON.stringify(response.body)}`).toBeLessThan(300);
      v = workOrder(response).version;
      return response;
    };
    const tasksRead = async (who: Principal = technician.principal, id = own.id) =>
      call('getWorkTasksAsTechnician', 'GET', `/technician/work-orders/${id}/tasks`, who);
    interface Tasks {
      tasks: Record<string, unknown>[];
      work_order_version: number;
      can_record_task: boolean;
      scope_version_id: string | null;
    }
    const data = (response: { body: unknown }) => (response.body as { data: Tasks }).data;
    const created = await tasksRead();
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(data(created)).toEqual({
      work_order_id: own.id,
      tasks: [],
      work_order_version: v,
      can_record_task: false, // CREATED: the state rule refuses a task
      scope_version_id: null,
    });
    await move('acceptWorkOrder', '/accept');
    await move('confirmScopeV2', '/scope/confirm/v2', {
      work_description: 'Replace the trap.',
      price: FIRST_PRICE,
    });
    await move('startWork', '/start');
    const open = data(await tasksRead());
    expect(open).toMatchObject({ work_order_version: v, can_record_task: true });
    expect(open.scope_version_id).toMatch(/^[0-9a-f-]{36}$/);
    const first = await move('recordWorkTask', '/tasks', {
      scope_version_id: open.scope_version_id,
      description: 'Replaced the trap.',
      completed_at: new Date().toISOString(),
    });
    const read = data(await tasksRead());
    expect(read.tasks).toEqual([(first.body as { data: { work_task: unknown } }).data.work_task]);
    expect(read).toMatchObject({
      work_order_version: v,
      can_record_task: true,
      scope_version_id: open.scope_version_id,
    });
    // OD-W5-04: no money field anywhere in the read
    expect(JSON.stringify(read)).not.toMatch(/price|amount|cost|currency|minor/i);

    // lesson 1: one byte-identical refusal for every non-participant
    const deny = answer(await tasksRead(rival.principal));
    expect(deny.status).toBe(403);
    expect(deny.keys).toEqual(['error', 'meta']);
    expect((deny.error as { code: string }).code).toBe('AUTH_FORBIDDEN');
    const answers = [
      answer(await tasksRead(technician.principal, randomUUID())),
      answer(await tasksRead(colleague.principal)),
      answer(await tasksRead(owner.principal)),
      answer(await tasksRead(stranger)),
    ];
    const ended = await seedAssigned(colleagueTechnicianId);
    const endedWorkOrder = await create(ended.assignmentId);
    await sql(
      "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'REQUEST_CANCELLED' WHERE id = $1",
      [ended.assignmentId],
    );
    answers.push(answer(await tasksRead(colleague.principal, endedWorkOrder.id)));
    for (const one of answers) expect(one).toEqual(deny);
    expect((await call('getWorkTasksAsTechnician', 'GET', `${base}/tasks`, undefined)).status).toBe(
      401,
    );
  });

  test('FIX-TECH-010 D-3: the evidence read over HTTP states what the upload accepts and the configured limits, holds no key or link, and every non-participant answers exactly like the Authorizer deny', async () => {
    const own = await create((await seedAssigned(technicianId)).assignmentId);
    const base = `/technician/work-orders/${own.id}`;
    let v = own.version;
    const move = async (operationId: string, path: string, body: Record<string, unknown> = {}) => {
      const response = await call(operationId, 'POST', `${base}${path}`, technician.principal, {
        expected_version: v,
        ...body,
      });
      expect(response.status, `${operationId} ${JSON.stringify(response.body)}`).toBeLessThan(300);
      v = workOrder(response).version;
    };
    const evidenceRead = async (who: Principal = technician.principal, id = own.id) =>
      call('getCompletionEvidence', 'GET', `/technician/work-orders/${id}/evidence`, who);
    const data = (response: { body: unknown }) =>
      (response.body as { data: Record<string, unknown> }).data;
    const limits = {
      allowed_content_types: ['image/jpeg', 'image/png', 'image/heic'],
      max_size_bytes: 20_971_520,
    };
    const created = await evidenceRead();
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(data(created)).toEqual({
      work_order_id: own.id,
      evidence: [],
      can_add_evidence: false, // CREATED: the state rule refuses a photo
      evidence_limits: limits,
      // FIX-TECH-012 D-3: CREATED: completeWork's state rule refuses too
      can_complete_work: false,
      work_order_version: expect.any(Number) as unknown,
      completion_check: { status: 'NOT_NOW', missing_kinds: [], required_evidence: [] },
    });
    await move('acceptWorkOrder', '/accept');
    await move('confirmScopeV2', '/scope/confirm/v2', {
      work_description: 'Replace the trap.',
      price: FIRST_PRICE,
    });
    await move('startWork', '/start');
    expect(data(await evidenceRead())).toMatchObject({
      can_add_evidence: true,
      evidence_limits: limits,
    });
    const slot = await call(
      'requestCompletionEvidenceUpload',
      'POST',
      `${base}/evidence`,
      technician.principal,
      { evidence_kind: 'BEFORE', content_type: 'image/jpeg', size_bytes: 1000 },
    );
    expect(slot.status, JSON.stringify(slot.body)).toBe(201);
    const read = data(await evidenceRead());
    expect(read.evidence).toEqual([(slot.body as { data: { evidence: unknown } }).data.evidence]);
    // RESTRICTED objects: the read carries neither the key, the bucket nor a link
    expect(JSON.stringify(read)).not.toMatch(/work-orders\/|upload_url|memory:|bucket/);

    // lesson 1: one byte-identical refusal for every non-participant, the household included
    const deny = answer(await evidenceRead(rival.principal));
    expect(deny.status).toBe(403);
    expect(deny.keys).toEqual(['error', 'meta']);
    const answers = [
      answer(await evidenceRead(technician.principal, randomUUID())),
      answer(await evidenceRead(colleague.principal)),
      answer(await evidenceRead(owner.principal)),
      answer(await evidenceRead(stranger)),
    ];
    for (const one of answers) expect(one).toEqual(deny);
    expect((await call('getCompletionEvidence', 'GET', `${base}/evidence`, undefined)).status).toBe(
      401,
    );
  });

  test('FIX-FUL-008 D-11 against the REAL Fulfillment lookup: superseded only after the staff takeover and a reassignment made after the end', async () => {
    const reassign = async (
      madeBefore: boolean,
      reason: 'STAFF_TAKEOVER' | 'REQUEST_CANCELLED' | 'UNRECORDED' = 'STAFF_TAKEOVER',
    ) => {
      const first = await seedAssigned(colleagueTechnicianId);
      const old = await create(first.assignmentId);
      const candidateId = randomUUID();
      await sql(
        `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
         VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
        [candidateId, first.requestId, technicianId],
      );
      await sql(
        'UPDATE fulfillment.assignments SET ended_at = now(), end_reason = $2 WHERE id = $1',
        [first.assignmentId, reason],
      );
      const next = randomUUID();
      await sql(
        `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
         VALUES ($1, $2, $3, $4, ${madeBefore ? "now() - interval '1 hour'" : "now() + interval '1 second'"})`,
        [next, candidateId, first.requestId, technicianId],
      );
      const made = await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
        assignment_id: next,
      });
      const state = (
        (await call('getWorkOrderAsStaff', 'GET', `/manage/work-orders/${old.id}`, staff.principal))
          .body as { data: { state: string } }
      ).data.state;
      return { status: made.status, code: codeOf(made), oldState: state };
    };
    expect(await reassign(false)).toEqual({ status: 201, code: undefined, oldState: 'CANCELLED' });
    expect(await reassign(true)).toEqual({
      status: 409,
      code: 'SERVICE_OPEN_WORK_ORDER_EXISTS',
      oldState: 'CREATED',
    });
    // an end that is not the takeover never supersedes, even when a later assignment exists
    for (const reason of ['REQUEST_CANCELLED', 'UNRECORDED'] as const) {
      expect(await reassign(false, reason), reason).toEqual({
        status: 409,
        code: 'SERVICE_OPEN_WORK_ORDER_EXISTS',
        oldState: 'CREATED',
      });
    }
  });
});
