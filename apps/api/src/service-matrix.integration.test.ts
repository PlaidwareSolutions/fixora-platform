import { randomUUID } from 'node:crypto';

import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { serviceExecutionRoutes } from './routes/service-execution.js';
import { cancelledDuringTheVisit } from './test-support/cancelled-visit.js';
import { stubServiceExecutionRoutes } from './test-support/domains.js';
import { ADDRESS, createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-SVC-005 (plan D-1 to D-5, D-10 to D-12; section 3): every Service Execution route against
 * every actor kind over the real HTTP pipeline, the real PostgreSQL and the real Customer & Identity
 * `Authorizer` with the migrated seeds (migration 0056). One row per route (42; FIX-HO-014 added getTechnicianFindingsAsHomeowner and getInstalledPartsAsHomeowner, FIX-SVC-007 added listNeedsPersonRecords and listRefusedCompletions, FIX-TECH-011 added getInstalledPartsAsTechnician, G-TECH-009-1 listUnconfirmedRejectionPaths, OD-SVC-003-02 listEndedAssignmentWorkOrders and closeWorkOrderAfterAssignmentEnded, FIX-TECH-021 confirmScopeV2 and requestScopeChangeV2, FIX-TECH-022 getWorkTasksAsTechnician). Every actor kind
 * meets every route: the row names who is ALLOWED and what an allowed call answers; every other kind
 * is DENIED (401 anonymous, the staff session codes on the staff routes for a weak staff session,
 * otherwise the one non-participant block) and no denial may write anything. Within a row every 403
 * is compared byte for byte (status and the whole error block) with the stranger's, and an unknown id
 * answers the same block (no existence oracle). An allowed call succeeds where the composition lets
 * it (no completion policy and no outcome list are composed, as in production today), or answers the
 * SPECIFIED refusal after authorization passed. The inventory test holds the rows equal to the route
 * table, so a route without a row fails the build. Beyond the cross product: suspended accounts,
 * ended memberships, suspended and displaced assignees (founder round 17 GAP-1, D-12), the
 * independence rows (F-1, F-2), recent sign-in and the power action, the idempotent replay, the leak
 * scan, and the OD-W5-02 forced-failure path that ends with a person (D-10).
 */
type Kind =
  | 'anonymous'
  | 'stranger'
  | 'owner'
  | 'coOwner'
  | 'member'
  | 'otherHomeowner'
  | 'tech'
  | 'colleague'
  | 'otherTech'
  | 'adminA'
  | 'adminB'
  | 'staff'
  | 'staffOneFactor'
  | 'staffTooOld';

const KINDS: readonly Kind[] = [
  'anonymous',
  'stranger',
  'owner',
  'coOwner',
  'member',
  'otherHomeowner',
  'tech',
  'colleague',
  'otherTech',
  'adminA',
  'adminB',
  'staff',
  'staffOneFactor',
  'staffTooOld',
];
const HOUSEHOLD: readonly Kind[] = ['owner', 'coOwner', 'member'];
/** FIX-SVC-006 D-7: the answers that carry a technician-confirmed price, and its closed keys. */
const PRICED_OPERATIONS: ReadonlySet<string> = new Set([
  'confirmScope',
  'requestScopeChange',
  // FIX-TECH-021 D-2
  'confirmScopeV2',
  'requestScopeChangeV2',
  'getCurrentScopeAsTechnician',
  'getScopeHistoryAsTechnician',
  'getCurrentScope',
  'getScopeHistory',
  'getCustomerApprovalStatus',
]);
const PRICE_KEYS: ReadonlySet<string> = new Set([
  'price',
  'amount',
  'amount_minor',
  'base_price',
  'proposed_price',
  'price_change',
  // FIX-TECH-021 D-4: the technician scope read's priced statements (booleans, no amount)
  'can_confirm_scope_with_price',
  'can_request_scope_change_with_price',
]);
/** FIX-SVC-006: the price the scope cells send (ADR-0018 wire amounts). */
const MATRIX_PRICE = {
  lines: [{ kind: 'LABOR', amount: { amount_minor: 9900, currency: 'USD' } }],
  total: { amount_minor: 9900, currency: 'USD' },
};

const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const hours = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString();
const SESSIONS = {
  'one-factor': {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
  'too-old': {
    authenticatedAt: minutes(1),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: hours(9),
  },
  // two factors, a 30-minute session, signed in 20 minutes ago: fine but for a recent-sign-in route
  'not-recent': {
    authenticatedAt: minutes(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(30),
  },
} as const;

type Stage =
  | 'ASSIGNMENT'
  | 'CREATED'
  | 'TECH_REVIEW'
  | 'ARRIVED'
  | 'IN_PROGRESS'
  | 'SCOPE_CHANGE_PENDING'
  | 'EVIDENCE_REQUESTED'
  | 'CUSTOMER_REJECTED'
  | 'REJECTED_WITH_CHOICE';

interface Seed {
  readonly requestId: string;
  readonly assignmentId: string;
  readonly technicianRow: string;
  workOrderId: string;
  version: number;
  changeId?: string;
  changeVersion?: number;
  proposedScopeVersionId?: string;
  scopeVersionId?: string;
  evidenceId?: string;
}

interface Row {
  readonly operationId: string;
  readonly permission: string;
  readonly staff: boolean;
  readonly method: 'GET' | 'POST';
  readonly stage: Stage;
  readonly path: (s: Seed) => string;
  readonly body?: (s: Seed) => unknown;
  readonly allow: {
    readonly who: readonly Kind[];
    readonly status: number;
    readonly code?: string;
  };
}

/** Status and the error block without the request ids of `meta`: what a caller can compare. */
/**
 * Status, the error block (without the request ids of `meta`) and the headers a caller can read the
 * difference in (review m5): content type, cache policy, and whether the answer was a replay.
 */
const answer = (r: CallResult) =>
  JSON.stringify([
    r.status,
    (r.body as { error?: unknown }).error,
    r.headers.get('content-type'),
    r.headers.get('cache-control'),
    r.headers.get('idempotency-replayed'),
  ]);

describe('FIX-SVC-005 the Service Execution authorization matrix (42 routes x 14 actor kinds)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let people: Record<Kind, Person | undefined>;
  let companyA: Company;
  let technicianId = '';
  let ownerUserId = '';
  let propertyId = '';
  let ownerHousehold = '';
  const memory = createMemoryObjectStore({ ttlSeconds: 900 });
  /** Review m1: the store's provider calls fail while set (an R2 outage). */
  let storeDown = false;
  const outage = () => new Error('the object store is unreachable');
  const store: typeof memory = {
    ...memory,
    bucket: memory.bucket,
    signUpload: (input) => {
      if (storeDown) throw outage();
      return memory.signUpload(input);
    },
    inspect: (key, context) =>
      storeDown ? Promise.reject(outage()) : memory.inspect(key, context),
  };
  const executed = { allow: 0, deny: 0 };
  let day = 0;
  /** OD-SVC-003-02: the close reasons the suite's governed configuration answers (null: none). */
  let closeReasons: { listName: string; listVersion: string; codes: string[] } | null = null;

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: SESSIONS,
      serviceExecution: {
        objectStore: store,
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 20_971_520 },
        closeReasons: { current: () => Promise.resolve(closeReasons) },
        // FIX-HO-014 Part 2: the interim statement, as Development and Staging serve it
        signoffStatementVersion: 'INTERIM_TEST',
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    companyA = await world.company();
    const companyB = await world.company();
    const colleague = await world.member(companyA.id, 'technician');
    technicianId = randomUUID();
    for (const [id, who, org] of [
      [technicianId, companyA.tech, companyA.id],
      [randomUUID(), colleague, companyA.id],
      [randomUUID(), companyB.tech, companyB.id],
    ] as const) {
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, org, who.userId],
      );
    }
    const owner = await homeowner(a());
    ownerUserId = owner.userId;
    ownerHousehold = owner.householdId;
    const coOwner = await world.user();
    const member = await world.user();
    for (const [who, role] of [
      [coOwner, 'owner'],
      [member, 'member'],
    ] as const) {
      await sql(
        'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
        [owner.householdId, who.userId, role],
      );
    }
    const other = await homeowner(a());
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    const staff = world.reviewer;
    people = {
      anonymous: undefined,
      stranger: await world.user(),
      owner: { principal: owner.principal, userId: owner.userId },
      coOwner,
      member,
      otherHomeowner: { principal: other.principal, userId: other.userId },
      tech: companyA.tech,
      colleague,
      otherTech: companyB.tech,
      adminA: companyA.admin,
      adminB: companyB.admin,
      staff,
      staffOneFactor: { ...staff, principal: sessionAs(staff.principal, 'one-factor') },
      staffTooOld: { ...staff, principal: sessionAs(staff.principal, 'too-old') },
    };
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  const person = (kind: Kind): Person => {
    const found = people[kind];
    if (found === undefined) throw new Error(`no ${kind}`);
    return found;
  };
  const post = (
    operationId: string,
    path: string,
    who: Principal | undefined,
    body: unknown = {},
  ) =>
    a().call({
      operationId,
      method: 'POST',
      path: `/api/v1${path}`,
      ...(who === undefined ? {} : { principal: who }),
      key: randomUUID(),
      body,
    });
  const get = (operationId: string, path: string, who: Principal | undefined) =>
    a().call({
      operationId,
      method: 'GET',
      path: `/api/v1${path}`,
      ...(who === undefined ? {} : { principal: who }),
    });
  const workOrderOf = (r: CallResult) =>
    (r.data as { work_order: { id: string; version: number; state: string } }).work_order;

  /** A request of `requester`'s property, assigned to `row`, with the technician already ARRIVED. */
  async function assignment(
    row = technicianId,
    requester = ownerUserId,
    property = propertyId,
  ): Promise<Seed> {
    const requestId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, requester, property, randomUUID()],
    );
    const candidateId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, row],
    );
    const assignmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, row],
    );
    day += 1;
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now() + make_interval(days => $5::int),
               now() + make_interval(days => $5::int, hours => 2), now(), now())`,
      [randomUUID(), requestId, assignmentId, row, String(day)],
    );
    return { requestId, assignmentId, technicianRow: row, workOrderId: randomUUID(), version: 0 };
  }

  /** Drives a fresh fixture to `stage` through the routes, as the technician and homeowner would. */
  async function seed(
    target: Stage,
    options: {
      readonly row?: string;
      readonly tech?: Principal;
      readonly requester?: {
        readonly userId: string;
        readonly principal: Principal;
        readonly property: string;
      };
    } = {},
  ): Promise<Seed> {
    const s = await assignment(options.row, options.requester?.userId, options.requester?.property);
    if (target === 'ASSIGNMENT') return s;
    const techPrincipal = options.tech ?? person('tech').principal;
    const decider = options.requester?.principal ?? person('owner').principal;
    const made = await post('createWorkOrder', '/manage/work-orders', person('staff').principal, {
      assignment_id: s.assignmentId,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    s.workOrderId = workOrderOf(made).id;
    s.version = workOrderOf(made).version;
    const base = () => `/technician/work-orders/${s.workOrderId}`;
    const step = async (
      operationId: string,
      suffix: string,
      body: Record<string, unknown> = {},
    ) => {
      const r = await post(operationId, `${base()}${suffix}`, techPrincipal, {
        expected_version: s.version,
        ...body,
      });
      expect(r.status, `${operationId} ${JSON.stringify(r.body)}`).toBeLessThan(300);
      s.version = workOrderOf(r).version;
      return r;
    };
    if (target === 'CREATED') return s;
    await step('acceptWorkOrder', '/accept');
    if (target === 'TECH_REVIEW') return s;
    const confirmed = await step('confirmScopeV2', '/scope/confirm/v2', {
      work_description: 'Clear the line.',
      price: MATRIX_PRICE,
    });
    s.scopeVersionId = (confirmed.data as { scope_version: { id: string } }).scope_version.id;
    if (target === 'ARRIVED') return s;
    await step('startWork', '/start');
    if (target === 'IN_PROGRESS') return s;
    if (target === 'EVIDENCE_REQUESTED') {
      const asked = await post(
        'requestCompletionEvidenceUpload',
        `${base()}/evidence`,
        techPrincipal,
        {
          evidence_kind: 'AFTER',
          content_type: 'image/jpeg',
          size_bytes: 10,
        },
      );
      expect(asked.status).toBe(201);
      s.evidenceId = (asked.data as { evidence: { id: string } }).evidence.id;
      store.put(`work-orders/${s.workOrderId}/after/${s.evidenceId}`, {
        contentType: 'image/jpeg',
        sizeBytes: 10,
      });
      return s;
    }
    const requested = await step('requestScopeChangeV2', '/scope-changes/v2', {
      work_description: 'Clear the line and replace the trap.',
      price: MATRIX_PRICE,
    });
    const change = (
      requested.data as {
        scope_change: { id: string; version: number; proposed_scope_version_id: string };
      }
    ).scope_change;
    s.changeId = change.id;
    s.changeVersion = change.version;
    s.proposedScopeVersionId = change.proposed_scope_version_id;
    if (target === 'SCOPE_CHANGE_PENDING') return s;
    const rejected = await post(
      'rejectScopeChange',
      `/work-orders/${s.workOrderId}/scope-changes/${change.id}/reject`,
      decider,
      {
        expected_version: change.version,
        proposed_scope_version_id: change.proposed_scope_version_id,
      },
    );
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    s.version = workOrderOf(rejected).version;
    if (target === 'CUSTOMER_REJECTED') return s;
    await step('recordRejectionPathChoice', '/rejection-path', { choice: 'RESUME' });
    return s;
  }

  /** Everything a call on this fixture could have written (plan D-4): equal before and after = nothing written. */
  async function fingerprint(s: Seed): Promise<string> {
    const workOrders = await sql<{ id: string }>(
      'SELECT id, state, version FROM service.work_orders WHERE service_request_id = $1 ORDER BY id',
      [s.requestId],
    );
    const ids = workOrders.map((w) => w.id);
    const children: unknown[] = [];
    const childIds: string[] = [];
    for (const table of [
      'technician_findings',
      'scope_versions',
      'scope_confirmations',
      'scope_changes',
      'work_tasks',
      'installed_parts',
      'completion_evidence',
      'technician_completions',
      'customer_signoffs',
      'service_outcomes',
      'rejection_path_choices',
      // FIX-HO-014 Part 3
      'customer_concerns',
    ]) {
      const rows = await world.sql<{ id: string }>(
        `SELECT * FROM service.${table} WHERE work_order_id = ANY($1::uuid[]) ORDER BY id`,
        [ids as unknown as string],
      );
      children.push(rows);
      childIds.push(...rows.map((r) => r.id));
    }
    const all = [...ids, ...childIds, s.assignmentId];
    const many = <R extends Record<string, unknown>>(text: string) =>
      world.sql<R>(text, [all as unknown as string]);
    return JSON.stringify({
      workOrders,
      children,
      operations: await many(
        'SELECT aggregate_type, aggregate_id, operation_id FROM service.aggregate_operations WHERE aggregate_id::text = ANY($1::text[]) ORDER BY 1, 2, 3',
      ),
      audit: await many(
        'SELECT action, resource_id FROM platform.audit_events WHERE resource_id = ANY($1::text[]) ORDER BY occurred_at, audit_id',
      ),
      outbox: await many(
        'SELECT event_type, aggregate_id FROM platform.outbox_events WHERE aggregate_id::text = ANY($1::text[]) ORDER BY recorded_at, id',
      ),
    });
  }

  const wo = (s: Seed) => `/technician/work-orders/${s.workOrderId}`;
  const ho = (s: Seed) => `/work-orders/${s.workOrderId}`;
  const decision = (s: Seed) => ({
    expected_version: s.changeVersion,
    proposed_scope_version_id: s.proposedScopeVersionId,
  });
  const TECH = { who: ['tech'] as const, status: 200 };

  const ROWS: readonly Row[] = [
    // ---- technician, organization-typed (the contractor of the work order's technician row) --------
    {
      operationId: 'listMyWorkOrders',
      permission: 'technician.work-order.read',
      staff: false,
      method: 'GET',
      stage: 'CREATED',
      path: () => `/technician/contractors/${companyA.id}/work-orders`,
      // a colleague of the same company is authorised there and sees only their own (none)
      allow: { who: ['tech', 'colleague'], status: 200 },
    },
    ...(
      [
        ['getWorkOrderAsTechnician', ''],
        ['getCurrentScopeAsTechnician', '/scope'],
        ['getScopeHistoryAsTechnician', '/scope-history'],
        ['getTechnicianFindings', '/findings'],
        // FIX-TECH-011 D-3
        ['getInstalledPartsAsTechnician', '/parts'],
        // FIX-TECH-022 D-3
        ['getWorkTasksAsTechnician', '/tasks'],
        ['getCompletionEvidence', '/evidence'],
      ] as const
    ).map(([operationId, suffix]): Row => ({
      operationId,
      permission: 'technician.work-order.read',
      staff: false,
      method: 'GET',
      stage: 'CREATED',
      path: (s) => `${wo(s)}${suffix}`,
      allow: TECH,
    })),
    {
      operationId: 'acceptWorkOrder',
      permission: 'technician.work-order.progress',
      staff: false,
      method: 'POST',
      stage: 'CREATED',
      path: (s) => `${wo(s)}/accept`,
      body: (s) => ({ expected_version: s.version }),
      allow: TECH,
    },
    {
      operationId: 'recordTechnicianFinding',
      permission: 'technician.work-order.record',
      staff: false,
      method: 'POST',
      stage: 'TECH_REVIEW',
      path: (s) => `${wo(s)}/findings`,
      body: (s) => ({
        expected_version: s.version,
        description: 'A blocked line.',
        observed_at: new Date().toISOString(),
      }),
      allow: TECH,
    },
    {
      operationId: 'confirmScope',
      permission: 'technician.work-order.scope',
      staff: false,
      method: 'POST',
      stage: 'TECH_REVIEW',
      path: (s) => `${wo(s)}/scope/confirm`,
      // FIX-SVC-006: the scope cells carry a technician-confirmed price (no route was added)
      body: (s) => ({
        expected_version: s.version,
        work_description: 'Clear the line.',
        price: MATRIX_PRICE,
      }),
      allow: TECH,
    },
    {
      // FIX-TECH-021 D-2: the priced successor, the same command and the same cells
      operationId: 'confirmScopeV2',
      permission: 'technician.work-order.scope',
      staff: false,
      method: 'POST',
      stage: 'TECH_REVIEW',
      path: (s) => `${wo(s)}/scope/confirm/v2`,
      body: (s) => ({
        expected_version: s.version,
        work_description: 'Clear the line.',
        price: MATRIX_PRICE,
      }),
      allow: TECH,
    },
    {
      operationId: 'startWork',
      permission: 'technician.work-order.progress',
      staff: false,
      method: 'POST',
      stage: 'ARRIVED',
      path: (s) => `${wo(s)}/start`,
      body: (s) => ({ expected_version: s.version }),
      allow: TECH,
    },
    {
      operationId: 'requestScopeChange',
      permission: 'technician.work-order.scope',
      staff: false,
      method: 'POST',
      stage: 'IN_PROGRESS',
      path: (s) => `${wo(s)}/scope-changes`,
      body: (s) => ({
        expected_version: s.version,
        work_description: 'And the trap.',
        price: MATRIX_PRICE,
      }),
      allow: { who: ['tech'], status: 201 },
    },
    {
      // FIX-TECH-021 D-2: the priced successor, the same command and the same cells
      operationId: 'requestScopeChangeV2',
      permission: 'technician.work-order.scope',
      staff: false,
      method: 'POST',
      stage: 'IN_PROGRESS',
      path: (s) => `${wo(s)}/scope-changes/v2`,
      body: (s) => ({
        expected_version: s.version,
        work_description: 'And the trap.',
        price: MATRIX_PRICE,
      }),
      allow: { who: ['tech'], status: 201 },
    },
    {
      operationId: 'recordWorkTask',
      permission: 'technician.work-order.record',
      staff: false,
      method: 'POST',
      stage: 'IN_PROGRESS',
      path: (s) => `${wo(s)}/tasks`,
      body: (s) => ({
        expected_version: s.version,
        scope_version_id: s.scopeVersionId,
        description: 'Cleared.',
        completed_at: new Date().toISOString(),
      }),
      allow: TECH,
    },
    {
      operationId: 'recordInstalledPart',
      permission: 'technician.work-order.record',
      staff: false,
      method: 'POST',
      stage: 'IN_PROGRESS',
      path: (s) => `${wo(s)}/parts`,
      body: (s) => ({
        expected_version: s.version,
        description: 'A trap.',
        quantity: 1,
        installed_at: new Date().toISOString(),
      }),
      allow: TECH,
    },
    {
      operationId: 'requestCompletionEvidenceUpload',
      permission: 'technician.work-order.record',
      staff: false,
      method: 'POST',
      stage: 'IN_PROGRESS',
      path: (s) => `${wo(s)}/evidence`,
      body: () => ({ evidence_kind: 'AFTER', content_type: 'image/jpeg', size_bytes: 10 }),
      allow: { who: ['tech'], status: 201 },
    },
    {
      operationId: 'attachCompletionEvidence',
      permission: 'technician.work-order.record',
      staff: false,
      method: 'POST',
      stage: 'EVIDENCE_REQUESTED',
      path: (s) => `${wo(s)}/evidence/${String(s.evidenceId)}/attach`,
      allow: TECH,
    },
    {
      operationId: 'completeWork',
      permission: 'technician.work-order.progress',
      staff: false,
      method: 'POST',
      stage: 'IN_PROGRESS',
      path: (s) => `${wo(s)}/complete`,
      body: (s) => ({ expected_version: s.version }),
      // no governed list is composed (OD-W5-08): refused for a person, after authorization passed
      allow: { who: ['tech'], status: 422, code: 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED' },
    },
    {
      operationId: 'recordRejectionPathChoice',
      permission: 'technician.work-order.progress',
      staff: false,
      method: 'POST',
      stage: 'CUSTOMER_REJECTED',
      path: (s) => `${wo(s)}/rejection-path`,
      body: (s) => ({ expected_version: s.version, choice: 'RESUME' }),
      allow: { who: ['tech'], status: 201 },
    },
    // ---- homeowner, property-typed (the decision narrows to the request's creator) -----------------
    {
      operationId: 'listWorkOrdersForServiceRequest',
      permission: 'work-order.read',
      staff: false,
      method: 'GET',
      stage: 'CREATED',
      path: (s) => `/service-requests/${s.requestId}/work-orders`,
      allow: { who: HOUSEHOLD, status: 200 },
    },
    ...(
      [
        ['getWorkOrder', ''],
        ['getCurrentScope', '/scope'],
        ['getScopeHistory', '/scope-history'],
        ['getCustomerApprovalStatus', '/approval-status'],
      ] as const
    ).map(([operationId, suffix]): Row => ({
      operationId,
      permission: 'work-order.read',
      staff: false,
      method: 'GET',
      stage: 'CREATED',
      path: (s) => `${ho(s)}${suffix}`,
      allow: { who: HOUSEHOLD, status: 200 },
    })),
    // FIX-HO-014 D-2 (OD-W7-09 placeholder C): of the household only the request's creator reads
    // the outcome; the findings and parts only once the work is completed, which this composition
    // cannot reach (no completion policy), so here every caller meets the one refusal (the creator's
    // read of completed work: service-completion-policy.integration.test.ts)
    {
      operationId: 'getServiceOutcome',
      permission: 'work-order.read',
      staff: false,
      method: 'GET',
      stage: 'CREATED',
      path: (s) => `${ho(s)}/outcome`,
      allow: { who: ['owner'], status: 200 },
    },
    ...(
      [
        ['getTechnicianFindingsAsHomeowner', '/findings'],
        ['getInstalledPartsAsHomeowner', '/parts'],
      ] as const
    ).map(([operationId, suffix]): Row => ({
      operationId,
      permission: 'work-order.read',
      staff: false,
      method: 'GET',
      stage: 'IN_PROGRESS',
      path: (s) => `${ho(s)}${suffix}`,
      allow: { who: [], status: 200 },
    })),
    ...(['approve', 'reject'] as const).map((verb): Row => ({
      operationId: `${verb}ScopeChange`,
      permission: 'scope-change.decide',
      staff: false,
      method: 'POST',
      stage: 'SCOPE_CHANGE_PENDING',
      path: (s) => `${ho(s)}/scope-changes/${String(s.changeId)}/${verb}`,
      body: decision,
      allow: { who: ['owner'], status: 200 },
    })),
    // FIX-HO-014 Part 2: the homeowner's own sign-off (owner key; the command narrows to the creator)
    {
      operationId: 'recordCustomerSignoffAsHomeowner',
      permission: 'work-order.signoff',
      staff: false,
      method: 'POST',
      stage: 'IN_PROGRESS',
      path: (s) => `${ho(s)}/signoff`,
      body: (s) => ({ expected_version: s.version }),
      // the creator reaches the command; before completion the specified refusal, nothing written
      allow: { who: ['owner'], status: 409, code: 'SERVICE_INVALID_STATE_TRANSITION' },
    },
    // FIX-HO-014 Part 3: the homeowner's "report a problem" (owner key; the command narrows to the creator)
    {
      operationId: 'recordCustomerConcern',
      permission: 'work-order.concern.record',
      staff: false,
      method: 'POST',
      stage: 'IN_PROGRESS',
      path: (s) => `${ho(s)}/concerns`,
      body: (s) => ({ expected_version: s.version, statement: 'The drain still leaks.' }),
      // the creator reaches the command; before completion the state rule refuses, nothing written
      allow: { who: ['owner'], status: 409, code: 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE' },
    },
    // ---- staff (/manage): the audited path of OD-W5-02 and the homeowner-instruction path ----------
    {
      operationId: 'createWorkOrder',
      permission: 'work-order.create',
      staff: true,
      method: 'POST',
      stage: 'ASSIGNMENT',
      path: () => '/manage/work-orders',
      body: (s) => ({ assignment_id: s.assignmentId }),
      allow: { who: ['staff'], status: 201 },
    },
    {
      operationId: 'getWorkOrderAsStaff',
      permission: 'work-order.staff-read',
      staff: true,
      method: 'GET',
      stage: 'CREATED',
      path: (s) => `/manage/work-orders/${s.workOrderId}`,
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'listWorkOrdersForServiceRequestAsStaff',
      permission: 'work-order.staff-read',
      staff: true,
      method: 'GET',
      stage: 'CREATED',
      path: (s) => `/manage/service-requests/${s.requestId}/work-orders`,
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'getRejectionPath',
      permission: 'work-order.staff-read',
      staff: true,
      method: 'GET',
      stage: 'REJECTED_WITH_CHOICE',
      path: (s) => `/manage/work-orders/${s.workOrderId}/rejection-path`,
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'listPendingScopeChanges',
      permission: 'work-order.staff-read',
      staff: true,
      method: 'GET',
      stage: 'SCOPE_CHANGE_PENDING',
      path: () => '/manage/pending-scope-changes',
      allow: { who: ['staff'], status: 200 },
    },
    // G-TECH-009-1: the recorded paths awaiting a person (the sibling's key and session rules)
    {
      operationId: 'listUnconfirmedRejectionPaths',
      permission: 'work-order.staff-read',
      staff: true,
      method: 'GET',
      stage: 'REJECTED_WITH_CHOICE',
      path: () => '/manage/unconfirmed-rejection-paths',
      allow: { who: ['staff'], status: 200 },
    },
    // FIX-SVC-007 (OD-W5-02 option B): the records a person must look at (the same key and rules)
    {
      operationId: 'listNeedsPersonRecords',
      permission: 'work-order.staff-read',
      staff: true,
      method: 'GET',
      stage: 'IN_PROGRESS',
      path: () => '/manage/needs-person-records',
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'listRefusedCompletions',
      permission: 'work-order.staff-read',
      staff: true,
      method: 'GET',
      stage: 'IN_PROGRESS',
      path: () => '/manage/refused-completions',
      allow: { who: ['staff'], status: 200 },
    },
    // FIX-HO-014 Part 3: the open homeowner statements (the same key and rules)
    {
      operationId: 'listOpenCustomerConcerns',
      permission: 'work-order.staff-read',
      staff: true,
      method: 'GET',
      stage: 'IN_PROGRESS',
      path: () => '/manage/customer-concerns',
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'recordCustomerSignoff',
      permission: 'work-order.homeowner-instruction',
      staff: true,
      method: 'POST',
      stage: 'IN_PROGRESS',
      path: (s) => `/manage/work-orders/${s.workOrderId}/customer-signoff`,
      body: (s) => ({
        expected_version: s.version,
        instruction_reference: 'Homeowner phoned and asked us to sign off.',
        instruction_received_at: new Date().toISOString(),
      }),
      // nothing completes without the governed list: the specified refusal, never a forced sign-off
      allow: { who: ['staff'], status: 409, code: 'SERVICE_INVALID_STATE_TRANSITION' },
    },
    {
      operationId: 'confirmRejectionPath',
      permission: 'work-order.rejection-path.confirm',
      staff: true,
      method: 'POST',
      stage: 'REJECTED_WITH_CHOICE',
      path: (s) => `/manage/work-orders/${s.workOrderId}/rejection-path/confirm`,
      body: (s) => ({ expected_version: s.version }),
      allow: { who: ['staff'], status: 200 },
    },
    // OD-SVC-003-02 (founder round 21): the stranded work orders and their close
    {
      operationId: 'listEndedAssignmentWorkOrders',
      permission: 'work-order.staff-read',
      staff: true,
      method: 'GET',
      stage: 'CUSTOMER_REJECTED',
      path: () => '/manage/ended-assignment-work-orders',
      allow: { who: ['staff'], status: 200 },
    },
    {
      operationId: 'closeWorkOrderAfterAssignmentEnded',
      permission: 'work-order.ended-assignment.close',
      staff: true,
      method: 'POST',
      stage: 'CUSTOMER_REJECTED',
      path: (s) => `/manage/work-orders/${s.workOrderId}/close-after-assignment-ended`,
      body: (s) => ({ expected_version: s.version, reason_code: 'TEST_REASON_A' }),
      // the matrix's assignment is live: the specified refusal, never a forced close
      allow: { who: ['staff'], status: 409, code: 'SERVICE_PRECONDITION_NOT_MET' },
    },
  ];

  const call = (row: Row, s: Seed, kind: Kind) =>
    a().call({
      operationId: row.operationId,
      method: row.method,
      path: `/api/v1${row.path(s)}`,
      ...(people[kind] === undefined ? {} : { principal: person(kind).principal }),
      ...(row.method === 'POST' ? { key: randomUUID(), body: row.body?.(s) ?? {} } : {}),
    });

  function denial(row: Row, kind: Kind): [number, string] {
    if (kind === 'anonymous') return [401, 'AUTH_REQUIRED'];
    if (row.staff && kind === 'staffOneFactor') return [401, 'AUTH_MULTI_FACTOR_REQUIRED'];
    if (row.staff && kind === 'staffTooOld') return [401, 'AUTH_SESSION_TOO_OLD'];
    return [403, 'AUTH_FORBIDDEN'];
  }

  test('the inventory: the matrix covers exactly the 45 Service Execution routes, each with the permission it declares; the staff rows are exactly the /manage ones', () => {
    const routes = serviceExecutionRoutes(stubServiceExecutionRoutes());
    const declared = new Map(
      routes.map((r) => [
        r.operationId,
        (r.access as { permission: { key: string } }).permission.key,
      ]),
    );
    // FIX-TECH-011 D-3: 32 -> 33; G-TECH-009-1: 33 -> 34; OD-SVC-003-02: 34 -> 36; FIX-TECH-021 D-2: 36 -> 38
    // FIX-HO-014 D-2: 38 -> 40
    // FIX-SVC-007: 40 -> 42 (listNeedsPersonRecords, listRefusedCompletions)
    // FIX-HO-014 Part 2: 42 -> 43 (recordCustomerSignoffAsHomeowner)
    // FIX-HO-014 Part 3: 43 -> 45 (recordCustomerConcern, listOpenCustomerConcerns)
    // FIX-TECH-022 D-3: 45 -> 46 (getWorkTasksAsTechnician)
    expect(ROWS).toHaveLength(46);
    expect(new Map(ROWS.map((r) => [r.operationId, r.permission]))).toEqual(declared);
    for (const route of routes) {
      const row = ROWS.find((r) => r.operationId === route.operationId);
      expect(route.path.includes('/manage/'), route.operationId).toBe(row?.staff);
      expect(route.method, route.operationId).toBe(row?.method);
    }
  });

  for (const row of ROWS) {
    test(`${row.operationId} (${row.permission}): ${String(KINDS.length)} actor kinds, allow ${row.allow.who.join('+')}`, async () => {
      const mismatches: string[] = [];
      const s = await seed(row.stage);
      const before = await fingerprint(s);
      const forbidden = new Set<string>();
      for (const kind of KINDS) {
        if (row.allow.who.includes(kind)) continue;
        const [status, code] = denial(row, kind);
        const got = await call(row, s, kind);
        if (got.status !== status || got.code !== code) {
          mismatches.push(
            `${kind}: ${String(got.status)} ${String(got.code)} (wanted ${String(status)} ${code})`,
          );
        }
        if (got.status === 403) forbidden.add(answer(got));
        executed.deny += 1;
      }
      expect(await fingerprint(s)).toBe(before);
      // D-5: every 403 of the row is ONE answer, byte for byte, and an unknown id answers it too
      const named = row.path(s);
      if (!row.staff && (named.includes(s.workOrderId) || named.includes(s.requestId))) {
        const unknown: Seed = { ...s, workOrderId: randomUUID(), requestId: randomUUID() };
        const who = row.allow.who[0] ?? 'owner';
        forbidden.add(answer(await call(row, unknown, who)));
      }
      expect([...forbidden]).toHaveLength(1);
      expect([...forbidden][0]).toBe(await forbiddenAnswer());
      expect(JSON.parse([...forbidden][0] ?? '[]')).toEqual([
        403,
        expect.objectContaining({ code: 'AUTH_FORBIDDEN' }),
        'application/json; charset=utf-8',
        'no-store',
        null,
      ]);
      // then each allowed kind, on a fresh fixture of its own
      for (const kind of row.allow.who) {
        const fresh = kind === row.allow.who[0] ? s : await seed(row.stage);
        const got = await call(row, fresh, kind);
        if (got.status !== row.allow.status || got.code !== row.allow.code) {
          mismatches.push(
            `ALLOW ${kind}: ${String(got.status)} ${String(got.code)} (wanted ${String(row.allow.status)} ${String(row.allow.code)})`,
          );
        }
        executed.allow += 1;
      }
      expect(mismatches).toEqual([]);
    });
  }

  test('the matrix ran every cell: the allow and deny counts cannot shrink without this file changing', () => {
    const allowed = ROWS.reduce((n, r) => n + r.allow.who.length, 0);
    expect(executed.allow).toBe(allowed);
    expect(executed.deny).toBe(ROWS.length * KINDS.length - allowed);
  });

  /** The one non-participant answer: a stranger asking for a work order that does not exist. */
  let forbiddenReference: string | undefined;
  const forbiddenAnswer = async (): Promise<string> => {
    forbiddenReference ??= answer(
      await get('getWorkOrder', `/work-orders/${randomUUID()}`, person('stranger').principal),
    );
    return forbiddenReference;
  };

  // ---- beyond the cross product ------------------------------------------------------------------
  const technicianRows = () =>
    ROWS.filter((r) => r.allow.who.includes('tech') && r.operationId !== 'listMyWorkOrders');

  test('a suspended account is refused on every mutating route its role otherwise allows, and nothing is written', async () => {
    const mismatches: string[] = [];
    for (const row of ROWS.filter((r) => r.method === 'POST')) {
      const kind = row.allow.who[0] ?? 'owner';
      const who = person(kind);
      const s = await seed(row.stage);
      const before = await fingerprint(s);
      await sql("UPDATE identity.users SET status = 'SUSPENDED' WHERE id = $1", [who.userId]);
      try {
        const got = await call(row, s, kind);
        // review m5: exact, the one non-participant answer (status, error block and headers)
        if (answer(got) !== (await forbiddenAnswer()))
          mismatches.push(`${row.operationId}: ${answer(got)}`);
      } finally {
        await sql("UPDATE identity.users SET status = 'ACTIVE' WHERE id = $1", [who.userId]);
      }
      if ((await fingerprint(s)) !== before) mismatches.push(`${row.operationId} wrote`);
    }
    expect(mismatches).toEqual([]);
  });

  test('founder round 17 GAP-1 applied by FIX-SVC-002 D-13, and review M1: a SUSPENDED assignee row and a DISPLACED assignee (the assignment ended) each meet the one refusal on every technician route, and nothing is written', async () => {
    const mismatches: string[] = [];
    const reference = answer(
      await get(
        'getWorkOrderAsTechnician',
        `/technician/work-orders/${randomUUID()}`,
        person('tech').principal,
      ),
    );
    for (const row of technicianRows()) {
      for (const shape of ['suspended', 'displaced'] as const) {
        const s = await seed(row.stage);
        const before = await fingerprint(s);
        if (shape === 'suspended') {
          await sql("UPDATE supply.technicians SET status = 'SUSPENDED' WHERE id = $1", [
            technicianId,
          ]);
        } else {
          await sql(
            "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'STAFF_TAKEOVER' WHERE id = $1",
            [s.assignmentId],
          );
        }
        try {
          const got = await call(row, s, 'tech');
          if (answer(got) !== reference)
            mismatches.push(`${row.operationId} ${shape}: ${answer(got)}`);
        } finally {
          await sql("UPDATE supply.technicians SET status = 'ACTIVE' WHERE id = $1", [
            technicianId,
          ]);
        }
        if ((await fingerprint(s)) !== before) mismatches.push(`${row.operationId} ${shape} wrote`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  test('a technician whose membership ended is refused on every technician route (the grant is the membership, not the row)', async () => {
    const removed = await world.member(companyA.id, 'technician');
    const removedRow = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [removedRow, companyA.id, removed.userId],
    );
    const prepared: [Row, Seed][] = [];
    for (const row of technicianRows()) {
      prepared.push([row, await seed(row.stage, { row: removedRow, tech: removed.principal })]);
    }
    await sql(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_id = $2',
      [removed.userId, companyA.id],
    );
    await world.endMembership(companyA.id, removed.userId);
    const mismatches: string[] = [];
    for (const [row, s] of prepared) {
      const before = await fingerprint(s);
      const got = await a().call({
        operationId: row.operationId,
        method: row.method,
        path: `/api/v1${row.path(s)}`,
        principal: removed.principal,
        ...(row.method === 'POST' ? { key: randomUUID(), body: row.body?.(s) ?? {} } : {}),
      });
      if (answer(got) !== (await forbiddenAnswer()))
        mismatches.push(`${row.operationId}: ${answer(got)}`);
      if ((await fingerprint(s)) !== before) mismatches.push(`${row.operationId} wrote`);
    }
    expect(mismatches).toEqual([]);
  });

  test("F-1 over HTTP: a staff member who is the work order's technician can neither confirm the path nor record the sign-off; another staff member can; nothing is written by the refusals", async () => {
    const staffTech = await world.staffUser();
    await world.enroll(staffTech, companyA.id, 'technician');
    const ownRow = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [ownRow, companyA.id, staffTech.userId],
    );
    const s = await seed('REJECTED_WITH_CHOICE', { row: ownRow, tech: staffTech.principal });
    const before = await fingerprint(s);
    const deny = answer(
      await get('getWorkOrder', `/work-orders/${s.workOrderId}`, person('stranger').principal),
    );
    // review M1: the work order's own row decides, whatever its status (INACTIVE is not another person)
    for (const status of ['ACTIVE', 'SUSPENDED', 'INACTIVE'] as const) {
      await sql('UPDATE supply.technicians SET status = $2 WHERE id = $1', [ownRow, status]);
      const confirm = await post(
        'confirmRejectionPath',
        `/manage/work-orders/${s.workOrderId}/rejection-path/confirm`,
        staffTech.principal,
        { expected_version: s.version },
      );
      expect(answer(confirm), status).toBe(deny);
      const signoff = await post(
        'recordCustomerSignoff',
        `/manage/work-orders/${s.workOrderId}/customer-signoff`,
        staffTech.principal,
        {
          expected_version: s.version,
          instruction_reference: 'By phone.',
          instruction_received_at: new Date().toISOString(),
        },
      );
      expect(answer(signoff), status).toBe(deny);
    }
    expect(await fingerprint(s)).toBe(before);
    const other = await post(
      'confirmRejectionPath',
      `/manage/work-orders/${s.workOrderId}/rejection-path/confirm`,
      person('staff').principal,
      { expected_version: s.version },
    );
    expect(other.status).toBe(200);
  });

  test("F-2 over HTTP (OD-SVC-005-01, fail closed): a homeowner who is also the work order's technician cannot decide its scope change", async () => {
    const both = await homeowner(a());
    await world.enroll(
      { principal: both.principal, userId: both.userId },
      companyA.id,
      'technician',
    );
    const row = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [row, companyA.id, both.userId],
    );
    const property = String(
      (await createPropertyCall(a(), both.principal, both.householdId)).data.property_id,
    );
    await grantHousehold(a(), property, both.householdId);
    const s = await seed('SCOPE_CHANGE_PENDING', {
      row,
      tech: both.principal,
      requester: { userId: both.userId, principal: both.principal, property },
    });
    const before = await fingerprint(s);
    const deny = answer(
      await get('getWorkOrder', `/work-orders/${s.workOrderId}`, person('stranger').principal),
    );
    for (const status of ['ACTIVE', 'INACTIVE'] as const) {
      await sql('UPDATE supply.technicians SET status = $2 WHERE id = $1', [row, status]);
      for (const verb of ['approve', 'reject'] as const) {
        const got = await post(
          `${verb}ScopeChange`,
          `/work-orders/${s.workOrderId}/scope-changes/${String(s.changeId)}/${verb}`,
          both.principal,
          decision(s),
        );
        expect(answer(got), `${verb} ${status}`).toBe(deny);
      }
    }
    expect(await fingerprint(s)).toBe(before);
  });

  test("ADR-0014 decision 2: the creator's decision, the creator's own sign-off and concern and the staff sign-off need a sign-in within 15 minutes; the routine staff routes accept an older one; nothing is written by the refusals", async () => {
    const s = await seed('SCOPE_CHANGE_PENDING');
    const before = await fingerprint(s);
    for (const verb of ['approve', 'reject'] as const) {
      const got = await post(
        `${verb}ScopeChange`,
        `/work-orders/${s.workOrderId}/scope-changes/${String(s.changeId)}/${verb}`,
        sessionAs(person('owner').principal, 'not-recent'),
        decision(s),
      );
      expect([got.status, got.code], verb).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    }
    // FIX-HO-014 Part 2 (OD-W5-05): the creator's own sign-off too
    const own = await post(
      'recordCustomerSignoffAsHomeowner',
      `/work-orders/${s.workOrderId}/signoff`,
      sessionAs(person('owner').principal, 'not-recent'),
      { expected_version: s.version },
    );
    expect([own.status, own.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    // FIX-HO-014 Part 3 (OD-W5-05): the creator's "report a problem" too
    const concern = await post(
      'recordCustomerConcern',
      `/work-orders/${s.workOrderId}/concerns`,
      sessionAs(person('owner').principal, 'not-recent'),
      { expected_version: s.version, statement: 'The drain still leaks.' },
    );
    expect([concern.status, concern.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    const stale = sessionAs(person('staff').principal, 'not-recent');
    const signoff = await post(
      'recordCustomerSignoff',
      `/manage/work-orders/${s.workOrderId}/customer-signoff`,
      stale,
      {
        expected_version: s.version,
        instruction_reference: 'By phone.',
        instruction_received_at: new Date().toISOString(),
      },
    );
    expect([signoff.status, signoff.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    expect(await fingerprint(s)).toBe(before);
    expect(
      (await get('listPendingScopeChanges', '/manage/pending-scope-changes', stale)).status,
    ).toBe(200);
    // G-TECH-009-1: the awaiting-path list is a routine staff read too (its sibling's precedent)
    expect(
      (await get('listUnconfirmedRejectionPaths', '/manage/unconfirmed-rejection-paths', stale))
        .status,
    ).toBe(200);
    // FIX-SVC-007 D-9: both record lists are routine staff reads, not power actions
    for (const [operationId, path] of [
      ['listNeedsPersonRecords', '/manage/needs-person-records'],
      ['listRefusedCompletions', '/manage/refused-completions'],
      // FIX-HO-014 Part 3: the open statements, the same routine read
      ['listOpenCustomerConcerns', '/manage/customer-concerns'],
    ] as const) {
      expect((await get(operationId, path, stale)).status, operationId).toBe(200);
    }
    // OD-SVC-003-02: neither the stranded list nor the close is a power action (OD-HO-001-04 item
    // 6 lists neither): an older staff session passes the route and meets the command's own answer
    expect(
      (await get('listEndedAssignmentWorkOrders', '/manage/ended-assignment-work-orders', stale))
        .status,
    ).toBe(200);
    const rejected = await seed('CUSTOMER_REJECTED');
    const close = await post(
      'closeWorkOrderAfterAssignmentEnded',
      `/manage/work-orders/${rejected.workOrderId}/close-after-assignment-ended`,
      stale,
      { expected_version: rejected.version, reason_code: 'TEST_REASON_A' },
    );
    expect([close.status, close.code]).toEqual([409, 'SERVICE_PRECONDITION_NOT_MET']);
  });

  test('the same Idempotency-Key replays the stored answer once; the same key with another body is refused; one audit row', async () => {
    const s = await seed('IN_PROGRESS');
    const key = randomUUID();
    const send = (body: unknown) =>
      a().call({
        operationId: 'recordInstalledPart',
        method: 'POST',
        path: `/api/v1${wo(s)}/parts`,
        principal: person('tech').principal,
        key,
        body,
      });
    const body = {
      expected_version: s.version,
      description: 'A trap.',
      quantity: 1,
      installed_at: new Date().toISOString(),
    };
    const first = await send(body);
    expect(first.status).toBe(200);
    const replay = await send(body);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.data).toEqual(first.data);
    const reused = await send({ ...body, quantity: 2 });
    expect([reused.status, reused.code]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    const rows = await sql<{ n: string }>(
      "SELECT count(*) AS n FROM platform.audit_events WHERE resource_id = $1 AND action = 'work-order.part.record'",
      [s.workOrderId],
    );
    expect(rows[0]?.n).toBe('1');
  });

  test('no technician-facing answer holds the homeowner, the property or the address; no answer names a technician row, an assignment or a user', async () => {
    const leaks: string[] = [];
    for (const row of ROWS) {
      const s = await seed(row.stage);
      const kind = row.allow.who[0] ?? 'staff';
      const got = await call(row, s, kind);
      const text = JSON.stringify(got.body);
      for (const secret of [
        ownerUserId,
        propertyId,
        ownerHousehold,
        ADDRESS.line1,
        ADDRESS.city,
        technicianId,
        s.assignmentId,
      ]) {
        if (text.includes(secret)) leaks.push(`${row.operationId} (${kind}) leaked ${secret}`);
      }
      // the field NAMES of the answer (a signed upload link is a value and names its host and key by design)
      const keys = new Set<string>();
      const walk = (value: unknown) => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (typeof value === 'object' && value !== null) {
          for (const [k, v] of Object.entries(value)) {
            keys.add(k);
            walk(v);
          }
        }
      };
      walk(got.body);
      // FIX-SVC-006 (OD-W6-04 option A lifts OD-W5-04 for technician-confirmed prices only): the
      // closed price keys are allowed on the scope commands and reads, and nowhere else
      const priced = PRICED_OPERATIONS.has(row.operationId);
      const named = [...keys].filter(
        (k) =>
          /technician_id|assignment_id|user_id|requester|object_key|bucket|address|street|e-?mail|phone|price|amount/i.test(
            k,
          ) && !(priced && PRICE_KEYS.has(k)),
      );
      if (named.length > 0) leaks.push(`${row.operationId} (${kind}) names ${named.join(', ')}`);
    }
    expect(leaks).toEqual([]);
  });

  test('review m1: an object store that cannot sign or answer is the published, retryable 503 SERVICE_STORAGE_UNAVAILABLE on the upload request and the attach; nothing is written', async () => {
    const s = await seed('EVIDENCE_REQUESTED');
    const before = await fingerprint(s);
    storeDown = true;
    try {
      const asked = await post(
        'requestCompletionEvidenceUpload',
        `${wo(s)}/evidence`,
        person('tech').principal,
        { evidence_kind: 'AFTER', content_type: 'image/jpeg', size_bytes: 10 },
      );
      const attach = await post(
        'attachCompletionEvidence',
        `${wo(s)}/evidence/${String(s.evidenceId)}/attach`,
        person('tech').principal,
      );
      for (const got of [asked, attach]) {
        expect([
          got.status,
          got.code,
          (got.body as { error: { retryable: boolean } }).error.retryable,
        ]).toEqual([503, 'SERVICE_STORAGE_UNAVAILABLE', true]);
      }
    } finally {
      storeDown = false;
    }
    expect(await fingerprint(s)).toBe(before);
  });

  describe('D-10: the OD-W5-02 fallback (founder round 17, option A): forced failures reach a person, who acts only through the same commands', () => {
    /** Every page of the staff list, through its keyset cursor (review m4). */
    const pending = async () => {
      interface Item {
        work_order: { id: string; service_request_id: string; state: string };
        scope_change: { id: string };
        liveness: string;
      }
      const rows: Item[] = [];
      let after: string | null = null;
      do {
        const got = await get(
          'listPendingScopeChanges',
          `/manage/pending-scope-changes${after === null ? '' : `?after=${after}`}`,
          person('staff').principal,
        );
        const data = got.data as { pending: Item[]; next_after: string | null };
        rows.push(...data.pending);
        after = data.next_after;
      } while (after !== null);
      return rows;
    };
    const staffRead = async (s: Seed) =>
      (
        await get(
          'getWorkOrderAsStaff',
          `/manage/work-orders/${s.workOrderId}`,
          person('staff').principal,
        )
      ).data as { state: string; version: number };

    test('a scope change nobody answers is listed for the person with its request; the person reaches the homeowner (OD-W5-07 option B), who decides through the same route; it leaves the list; no limit or reminder applies', async () => {
      const s = await seed('SCOPE_CHANGE_PENDING');
      const listed = (await pending()).find((p) => p.work_order.id === s.workOrderId);
      expect(listed).toMatchObject({
        work_order: { service_request_id: s.requestId, state: 'SCOPE_CHANGE_PENDING' },
        scope_change: { id: s.changeId },
        liveness: 'AWAITING_HOMEOWNER',
      });
      // nothing moves on its own: still pending when read again
      expect((await staffRead(s)).state).toBe('SCOPE_CHANGE_PENDING');
      const approved = await post(
        'approveScopeChange',
        `/work-orders/${s.workOrderId}/scope-changes/${String(s.changeId)}/approve`,
        person('owner').principal,
        decision(s),
      );
      expect(workOrderOf(approved).state).toBe('IN_PROGRESS');
      expect((await pending()).some((p) => p.work_order.id === s.workOrderId)).toBe(false);
    });

    test('a suspended technician mid-job: refused, the work order waits frozen in its state, and its pending change still reaches the person; nobody force-advances it', async () => {
      const s = await seed('SCOPE_CHANGE_PENDING');
      await sql("UPDATE supply.technicians SET status = 'SUSPENDED' WHERE id = $1", [technicianId]);
      try {
        const start = await post('recordWorkTask', `${wo(s)}/tasks`, person('tech').principal, {
          expected_version: s.version,
          scope_version_id: s.scopeVersionId,
          description: 'More.',
          completed_at: new Date().toISOString(),
        });
        expect([start.status, start.code]).toEqual([403, 'AUTH_FORBIDDEN']);
        expect((await staffRead(s)).state).toBe('SCOPE_CHANGE_PENDING');
        expect((await pending()).some((p) => p.work_order.id === s.workOrderId)).toBe(true);
      } finally {
        await sql("UPDATE supply.technicians SET status = 'ACTIVE' WHERE id = $1", [technicianId]);
      }
    });

    test("completion refused for unconfigured evidence waits IN_PROGRESS for a person; the person cannot force a sign-off; a rejected change waits for the technician's path and the person's confirmation, audited with the signed-in person", async () => {
      const s = await seed('IN_PROGRESS');
      const refused = await post('completeWork', `${wo(s)}/complete`, person('tech').principal, {
        expected_version: s.version,
      });
      expect([refused.status, refused.code]).toEqual([
        422,
        'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
      ]);
      expect((await staffRead(s)).state).toBe('IN_PROGRESS');
      const forced = await post(
        'recordCustomerSignoff',
        `/manage/work-orders/${s.workOrderId}/customer-signoff`,
        person('staff').principal,
        {
          expected_version: s.version,
          instruction_reference: 'By phone.',
          instruction_received_at: new Date().toISOString(),
        },
      );
      expect([forced.status, forced.code]).toEqual([409, 'SERVICE_INVALID_STATE_TRANSITION']);

      const r = await seed('CUSTOMER_REJECTED');
      // nothing to confirm until the technician records the path
      const early = await post(
        'confirmRejectionPath',
        `/manage/work-orders/${r.workOrderId}/rejection-path/confirm`,
        person('staff').principal,
        { expected_version: r.version },
      );
      expect([early.status, early.code]).toEqual([409, 'SERVICE_PRECONDITION_NOT_MET']);
      const chose = await post(
        'recordRejectionPathChoice',
        `${wo(r)}/rejection-path`,
        person('tech').principal,
        {
          expected_version: r.version,
          choice: 'CANCEL',
        },
      );
      expect(chose.status).toBe(201);
      r.version = workOrderOf(chose).version;
      const view = await get(
        'getRejectionPath',
        `/manage/work-orders/${r.workOrderId}/rejection-path`,
        person('staff').principal,
      );
      expect((view.data as { rejection_path: { choice: string } }).rejection_path.choice).toBe(
        'CANCEL',
      );
      const confirmed = await post(
        'confirmRejectionPath',
        `/manage/work-orders/${r.workOrderId}/rejection-path/confirm`,
        person('staff').principal,
        { expected_version: r.version },
      );
      expect(workOrderOf(confirmed).state).toBe('CANCELLED');
      const rows = await sql<{
        actor_id: string;
        action: string;
        request_id: string | null;
        correlation_id: string;
      }>(
        "SELECT actor_id, action, request_id, correlation_id FROM platform.audit_events WHERE resource_id = $1 AND action = 'work-order.rejection-path.confirm'",
        [r.workOrderId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actor_id: person('staff').userId });
      expect(rows[0]?.request_id).not.toBeNull();
    });

    /** G-TECH-009-1: every page of the awaiting-path list, as `who` reads it. */
    interface AwaitingRow {
      work_order_id: string;
      service_request_id: string;
      scope_change_id: string;
      choice: string;
      chosen_at: string;
      work_order_version: number;
      liveness: string;
    }
    const awaiting = async (who: Principal = person('staff').principal) => {
      const rows: AwaitingRow[] = [];
      let after: string | null = null;
      do {
        const got = await get(
          'listUnconfirmedRejectionPaths',
          `/manage/unconfirmed-rejection-paths${after === null ? '' : `?after=${after}`}`,
          who,
        );
        expect(got.status, JSON.stringify(got.body)).toBe(200);
        const data = got.data as { rejection_paths: AwaitingRow[]; next_after: string | null };
        rows.push(...data.rejection_paths);
        after = data.next_after;
      } while (after !== null);
      return rows;
    };

    test('G-TECH-009-1 journey: the technician records the path; an independent person finds it through the staff list and confirms it with the version the row carries; it leaves the list; a malformed cursor is refused', async () => {
      const r = await seed('CUSTOMER_REJECTED');
      // nothing recorded yet: nothing for a person to confirm
      expect((await awaiting()).some((row) => row.work_order_id === r.workOrderId)).toBe(false);
      const chose = await post(
        'recordRejectionPathChoice',
        `${wo(r)}/rejection-path`,
        person('tech').principal,
        { expected_version: r.version, choice: 'RESUME' },
      );
      expect(chose.status).toBe(201);
      const found = (await awaiting()).find((row) => row.work_order_id === r.workOrderId);
      expect(found).toEqual({
        work_order_id: r.workOrderId,
        service_request_id: r.requestId,
        scope_change_id: r.changeId,
        choice: 'RESUME',
        chosen_at: found?.chosen_at,
        work_order_version: workOrderOf(chose).version,
        liveness: 'AWAITING_PERSON',
      });
      expect(Number.isNaN(Date.parse(String(found?.chosen_at)))).toBe(false);
      const confirmed = await post(
        'confirmRejectionPath',
        `/manage/work-orders/${String(found?.work_order_id)}/rejection-path/confirm`,
        person('staff').principal,
        { expected_version: found?.work_order_version },
      );
      expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
      expect(workOrderOf(confirmed).state).toBe('IN_PROGRESS');
      expect((await awaiting()).some((row) => row.work_order_id === r.workOrderId)).toBe(false);
      const bad = await get(
        'listUnconfirmedRejectionPaths',
        '/manage/unconfirmed-rejection-paths?after=not-a-uuid',
        person('staff').principal,
      );
      expect([bad.status, bad.code]).toEqual([400, 'SERVICE_REQUEST_INVALID']);
    });

    test("G-TECH-009-1 independence (FIX-SVC-005 D-11): the staff member who is the work order's technician sees the row, as every staff caller does, and the confirmation refuses them with the non-participant answer; another person confirms it", async () => {
      const staffTech = await world.staffUser();
      await world.enroll(staffTech, companyA.id, 'technician');
      const ownRow = randomUUID();
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [ownRow, companyA.id, staffTech.userId],
      );
      const s = await seed('REJECTED_WITH_CHOICE', { row: ownRow, tech: staffTech.principal });
      const seen = (await awaiting(staffTech.principal)).find(
        (row) => row.work_order_id === s.workOrderId,
      );
      expect(seen?.liveness).toBe('AWAITING_PERSON');
      const before = await fingerprint(s);
      const refused = await post(
        'confirmRejectionPath',
        `/manage/work-orders/${s.workOrderId}/rejection-path/confirm`,
        staffTech.principal,
        { expected_version: seen?.work_order_version },
      );
      expect(answer(refused)).toBe(await forbiddenAnswer());
      expect(await fingerprint(s)).toBe(before);
      const other = await post(
        'confirmRejectionPath',
        `/manage/work-orders/${s.workOrderId}/rejection-path/confirm`,
        person('staff').principal,
        { expected_version: seen?.work_order_version },
      );
      expect(other.status).toBe(200);
      expect((await awaiting()).some((row) => row.work_order_id === s.workOrderId)).toBe(false);
    });

    /** OD-SVC-003-02: every page of the stranded list, as `who` reads it. */
    interface StrandedRow {
      work_order_id: string;
      service_request_id: string;
      work_order_version: number;
      state: string;
      state_changed_at: string;
      rejected_at: string;
      recorded_path: string | null;
      assignment_ended_at: string | null;
      assignment_end_reason: string | null;
      status: string;
    }
    const strandedRows = async (who: Principal = person('staff').principal) => {
      const rows: StrandedRow[] = [];
      let after: string | null = null;
      let codes: unknown;
      do {
        const got = await get(
          'listEndedAssignmentWorkOrders',
          `/manage/ended-assignment-work-orders${after === null ? '' : `?after=${after}`}`,
          who,
        );
        expect(got.status, JSON.stringify(got.body)).toBe(200);
        const data = got.data as {
          work_orders: StrandedRow[];
          reason_codes: unknown;
          next_after: string | null;
        };
        rows.push(...data.work_orders);
        codes = data.reason_codes;
        after = data.next_after;
      } while (after !== null);
      return { rows, codes };
    };
    /** A cancellation during the visit, as those before G-FUL-002-1 left it; the API refuses it now. */
    const homeownerCancels = (r: Seed) =>
      cancelledDuringTheVisit(sql, r.requestId, () =>
        post(
          'cancelServiceRequest',
          `/service-requests/${r.requestId}/cancel`,
          person('owner').principal,
          { reason_code: 'NO_LONGER_NEEDED' },
        ),
      );
    const closeOver = (r: Seed, who: Principal, version: number | undefined) =>
      post(
        'closeWorkOrderAfterAssignmentEnded',
        `/manage/work-orders/${r.workOrderId}/close-after-assignment-ended`,
        who,
        { expected_version: version, reason_code: 'TEST_REASON_A' },
      );

    test('OD-SVC-003-02 journey: a rejection, then the homeowner cancels mid-visit; the work order is on no other list; an independent person finds it on the stranded list and closes it with the row version and a governed reason; audited, no event; it leaves the list', async () => {
      const r = await seed('CUSTOMER_REJECTED');
      expect((await strandedRows()).rows.some((row) => row.work_order_id === r.workOrderId)).toBe(
        false,
      );
      await homeownerCancels(r);
      // no reason list configured (production today): listed, and every close refused, nothing written
      closeReasons = null;
      const first = await strandedRows();
      expect(first.codes).toBeNull();
      const row = first.rows.find((x) => x.work_order_id === r.workOrderId);
      expect(row).toMatchObject({
        service_request_id: r.requestId,
        recorded_path: null,
        assignment_end_reason: 'REQUEST_CANCELLED',
        status: 'CLOSABLE',
      });
      const before = await fingerprint(r);
      const refused = await closeOver(r, person('staff').principal, row?.work_order_version);
      expect([refused.status, refused.code]).toEqual([422, 'SERVICE_CLOSE_REASONS_UNCONFIGURED']);
      expect(await fingerprint(r)).toBe(before);
      closeReasons = { listName: 'test', listVersion: 'test-1', codes: ['TEST_REASON_A'] };
      try {
        expect((await strandedRows()).codes).toEqual(['TEST_REASON_A']);
        // the request's creator and the work order's technician are refused like strangers
        for (const who of ['owner', 'tech'] as const) {
          const got = await closeOver(r, person(who).principal, row?.work_order_version);
          expect(answer(got), who).toBe(await forbiddenAnswer());
        }
        // review MAJOR-1, over the REAL Supply facade: a staff member whose row at the technician's
        // company is INACTIVE (absent from Supply's working-rows read) is still not independent
        const formerColleague = await world.staffUser();
        await sql(
          "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'INACTIVE')",
          [randomUUID(), companyA.id, formerColleague.userId],
        );
        const colleague = await closeOver(r, formerColleague.principal, row?.work_order_version);
        expect(answer(colleague)).toBe(await forbiddenAnswer());
        // OD-SVC-003-04 option D, over the REAL Customer & Identity facade: a staff member who is a
        // member of the request's household is refused exactly like a stranger
        const householdStaff = await world.staffUser();
        await sql(
          'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
          [ownerHousehold, householdStaff.userId, 'member'],
        );
        const relative = await closeOver(r, householdStaff.principal, row?.work_order_version);
        expect(answer(relative)).toBe(await forbiddenAnswer());
        // the same facade, 2026-12-30: a member of the technician's company without a technician row
        const officeStaff = await world.staffUser();
        await sql(
          'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
          [companyA.id, officeStaff.userId],
        );
        const office = await closeOver(r, officeStaff.principal, row?.work_order_version);
        expect(answer(office)).toBe(await forbiddenAnswer());
        expect(await fingerprint(r)).toBe(before);
        const closed = await closeOver(r, person('staff').principal, row?.work_order_version);
        expect(closed.status, JSON.stringify(closed.body)).toBe(200);
        expect(workOrderOf(closed).state).toBe('CANCELLED');
        expect((await strandedRows()).rows.some((x) => x.work_order_id === r.workOrderId)).toBe(
          false,
        );
        const audit = await sql<{ actor_id: string; reason: string; request_id: string | null }>(
          "SELECT actor_id, reason, request_id FROM platform.audit_events WHERE resource_id = $1 AND action = 'work-order.ended-assignment.close'",
          [r.workOrderId],
        );
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({
          actor_id: person('staff').userId,
          reason: 'TEST_REASON_A',
        });
        expect(audit[0]?.request_id).not.toBeNull();
        // G-COM-004-1 step 1: the close announces the cancellation, once, and nothing else
        const outbox = (text: string) => (JSON.parse(text) as { outbox: unknown[] }).outbox;
        expect(outbox(await fingerprint(r))).toEqual([
          ...outbox(before),
          {
            event_type: 'fixora.service_execution.work_order_cancelled',
            aggregate_id: r.workOrderId,
          },
        ]);
        const lists = await sql<{ n: string }>(
          "SELECT count(*)::text AS n FROM platform.audit_events WHERE actor_id = $1 AND action = 'work-order.ended-assignment.list'",
          [person('staff').userId],
        );
        expect(Number(lists[0]?.n)).toBeGreaterThan(0);
      } finally {
        closeReasons = null;
      }
    });

    test('OD-SVC-003-05 option A: the homeowner cancels during work; the work order IN_PROGRESS is listed with its state and closed by an independent person; while the assignment was live it was neither listed nor closable', async () => {
      const r = await seed('IN_PROGRESS');
      closeReasons = { listName: 'test', listVersion: 'test-1', codes: ['TEST_REASON_A'] };
      try {
        expect((await strandedRows()).rows.some((x) => x.work_order_id === r.workOrderId)).toBe(
          false,
        );
        const [current] = await sql<{ version: number }>(
          'SELECT version FROM service.work_orders WHERE id = $1',
          [r.workOrderId],
        );
        const live = await closeOver(r, person('staff').principal, current?.version);
        expect([live.status, live.code]).toEqual([409, 'SERVICE_PRECONDITION_NOT_MET']);
        await homeownerCancels(r);
        const row = (await strandedRows()).rows.find((x) => x.work_order_id === r.workOrderId);
        expect(row).toMatchObject({
          state: 'IN_PROGRESS',
          recorded_path: null,
          assignment_end_reason: 'REQUEST_CANCELLED',
          status: 'CLOSABLE',
        });
        expect(row?.rejected_at).toBe(row?.state_changed_at);
        const closed = await closeOver(r, person('staff').principal, row?.work_order_version);
        expect(closed.status, JSON.stringify(closed.body)).toBe(200);
        expect(workOrderOf(closed).state).toBe('CANCELLED');
      } finally {
        closeReasons = null;
      }
    });

    test("G-W5-09-1, over the real facades: a staff member of the technician's company or of the home does not record the homeowner's sign-off; another one gets the answer of the work order", async () => {
      const s = await seed('IN_PROGRESS');
      const [office, relative] = [await world.staffUser(), await world.staffUser()];
      await sql(
        'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
        [companyA.id, office.userId],
      );
      await sql(
        'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
        [ownerHousehold, relative.userId, 'member'],
      );
      const signoff = (principal: Parameters<typeof closeOver>[1]) =>
        post(
          'recordCustomerSignoff',
          `/manage/work-orders/${s.workOrderId}/customer-signoff`,
          principal,
          {
            expected_version: s.version,
            instruction_reference: 'By phone.',
            instruction_received_at: new Date().toISOString(),
          },
        );
      const before = await fingerprint(s);
      for (const tied of [office, relative]) {
        expect(answer(await signoff(tied.principal))).toBe(await forbiddenAnswer());
      }
      expect(await fingerprint(s)).toBe(before);
      const independent = await signoff(person('staff').principal);
      expect([independent.status, independent.code]).toEqual([
        409,
        'SERVICE_INVALID_STATE_TRANSITION',
      ]);
    });

    test('a live assignment with no work order (the Wave 4 backfill, FIX-SVC-002 D-4): the person creates it through the staff route, once', async () => {
      const s = await seed('ASSIGNMENT');
      const first = await post(
        'createWorkOrder',
        '/manage/work-orders',
        person('staff').principal,
        {
          assignment_id: s.assignmentId,
        },
      );
      const again = await post(
        'createWorkOrder',
        '/manage/work-orders',
        person('staff').principal,
        {
          assignment_id: s.assignmentId,
        },
      );
      expect([first.status, again.status]).toEqual([201, 200]);
      expect(workOrderOf(again).id).toBe(workOrderOf(first).id);
    });
  });
});
