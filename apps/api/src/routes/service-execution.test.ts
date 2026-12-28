import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AppError, isAppError } from '@fixora/platform-errors';
import { SERVICE_RULE_ERRORS } from '@fixora/domain-service-execution/application';
import { describe, expect, test } from 'vitest';

import type { ApiRequest } from '../http/router.js';
import { stubServiceExecutionRoutes } from '../test-support/domains.js';
import { serviceExecutionRoutes } from './service-execution.js';

/**
 * The static shape of the Service Execution routes (FIX-SVC-002 plan sections 3, 4 and 6): every
 * route authenticated and authorised with the key the plan names; technician routes organization-
 * typed from the work order, homeowner routes property-typed, staff routes under /manage with the
 * staff rules; every POST idempotent and retried on serialization at most twice; the approve and
 * reject routes need a recent sign-in; no body field names an actor.
 */
const ROUTES = serviceExecutionRoutes(stubServiceExecutionRoutes());
const byId = new Map(ROUTES.map((route) => [route.operationId, route]));

const EXPECTED: Record<string, string> = {
  // technician
  listMyWorkOrders: 'technician.work-order.read',
  getWorkOrderAsTechnician: 'technician.work-order.read',
  getCurrentScopeAsTechnician: 'technician.work-order.read',
  getScopeHistoryAsTechnician: 'technician.work-order.read',
  getTechnicianFindings: 'technician.work-order.read',
  // FIX-TECH-011 D-3
  getInstalledPartsAsTechnician: 'technician.work-order.read',
  // FIX-TECH-022 D-3
  getWorkTasksAsTechnician: 'technician.work-order.read',
  getCompletionEvidence: 'technician.work-order.read',
  acceptWorkOrder: 'technician.work-order.progress',
  startWork: 'technician.work-order.progress',
  completeWork: 'technician.work-order.progress',
  recordTechnicianFinding: 'technician.work-order.record',
  recordWorkTask: 'technician.work-order.record',
  recordInstalledPart: 'technician.work-order.record',
  requestCompletionEvidenceUpload: 'technician.work-order.record',
  attachCompletionEvidence: 'technician.work-order.record',
  confirmScope: 'technician.work-order.scope',
  requestScopeChange: 'technician.work-order.scope',
  // FIX-TECH-021 D-2: the priced successors (the two above are retired in place, D-3)
  confirmScopeV2: 'technician.work-order.scope',
  requestScopeChangeV2: 'technician.work-order.scope',
  // homeowner
  listWorkOrdersForServiceRequest: 'work-order.read',
  getWorkOrder: 'work-order.read',
  getCurrentScope: 'work-order.read',
  getScopeHistory: 'work-order.read',
  getCustomerApprovalStatus: 'work-order.read',
  getServiceOutcome: 'work-order.read',
  // FIX-HO-014 D-2 (OD-W7-09 placeholder C): the creator's reads of completed work
  getTechnicianFindingsAsHomeowner: 'work-order.read',
  getInstalledPartsAsHomeowner: 'work-order.read',
  approveScopeChange: 'scope-change.decide',
  rejectScopeChange: 'scope-change.decide',
  // FIX-HO-014 Part 2 (G-HO-014-2 option A): the homeowner's own sign-off
  recordCustomerSignoffAsHomeowner: 'work-order.signoff',
  // FIX-HO-014 Part 3 (G-HO-014-1 option A): the homeowner's "report a problem"
  recordCustomerConcern: 'work-order.concern.record',
  // staff
  createWorkOrder: 'work-order.create',
  getWorkOrderAsStaff: 'work-order.staff-read',
  listWorkOrdersForServiceRequestAsStaff: 'work-order.staff-read',
  recordCustomerSignoff: 'work-order.homeowner-instruction',
  // review M3 (OD-W5-06 option A)
  recordRejectionPathChoice: 'technician.work-order.progress',
  getRejectionPath: 'work-order.staff-read',
  confirmRejectionPath: 'work-order.rejection-path.confirm',
  // FIX-SVC-005 F-4 (OD-W5-06 option A: a pending change surfaces to a person)
  listPendingScopeChanges: 'work-order.staff-read',
  // G-TECH-009-1
  listUnconfirmedRejectionPaths: 'work-order.staff-read',
  // OD-SVC-003-02 (founder round 21)
  listEndedAssignmentWorkOrders: 'work-order.staff-read',
  closeWorkOrderAfterAssignmentEnded: 'work-order.ended-assignment.close',
  // FIX-SVC-007 D-9 (OD-W5-02 option B)
  listNeedsPersonRecords: 'work-order.staff-read',
  listRefusedCompletions: 'work-order.staff-read',
  // FIX-HO-014 Part 3: the staff list of the open homeowner statements
  listOpenCustomerConcerns: 'work-order.staff-read',
};

describe('serviceExecutionRoutes', () => {
  test('the forty-six operations, each authenticated with the permission the plan names; no staff outcome or close route (review M5)', () => {
    expect([...byId.keys()].sort()).toEqual(Object.keys(EXPECTED).sort());
    // FIX-SVC-005 F-4: 31 -> 32 (listPendingScopeChanges); FIX-TECH-011 D-3: 32 -> 33 (getInstalledPartsAsTechnician)
    // G-TECH-009-1: 33 -> 34 (listUnconfirmedRejectionPaths)
    // OD-SVC-003-02: 34 -> 36 (listEndedAssignmentWorkOrders, closeWorkOrderAfterAssignmentEnded)
    // FIX-TECH-021 D-2: 36 -> 38 (confirmScopeV2, requestScopeChangeV2)
    // FIX-HO-014 D-2: 38 -> 40 (getTechnicianFindingsAsHomeowner, getInstalledPartsAsHomeowner)
    // FIX-SVC-007: 40 -> 42 (listNeedsPersonRecords, listRefusedCompletions)
    // FIX-HO-014 Part 2: 42 -> 43 (recordCustomerSignoffAsHomeowner)
    // FIX-HO-014 Part 3: 43 -> 45 (recordCustomerConcern, listOpenCustomerConcerns)
    // FIX-TECH-022 D-3: 45 -> 46 (getWorkTasksAsTechnician)
    expect(ROUTES).toHaveLength(46);
    expect(byId.has('recordServiceOutcome')).toBe(false);
    expect(byId.has('closeWorkOrder')).toBe(false);
    for (const route of ROUTES) {
      expect(route.auth, route.operationId).toBe('authenticated');
      expect(route.access?.permission.key, route.operationId).toBe(EXPECTED[route.operationId]);
    }
  });

  test('every POST is idempotent and retries a serialization failure at most twice; every work-order mutation but creation and the upload steps carries expected_version', () => {
    const unversioned = new Set([
      'createWorkOrder',
      'requestCompletionEvidenceUpload',
      'attachCompletionEvidence',
    ]);
    for (const route of ROUTES) {
      if (route.method === 'POST') {
        expect(route.idempotency, route.operationId).toBe('required');
        expect(route.serializationRetries, route.operationId).toBe(2);
        expect(route.concurrency, route.operationId).toBe(
          unversioned.has(route.operationId) ? 'none' : 'expected-version',
        );
      } else {
        expect(route.serializationRetries, route.operationId).toBe(0);
      }
    }
  });

  test('technician routes are organization-typed, homeowner routes property-typed, staff routes under /manage with the staff rules', () => {
    for (const route of ROUTES) {
      const staff = route.path.startsWith('/api/v1/manage/');
      const technician = route.path.startsWith('/api/v1/technician/');
      expect(route.access?.requiredFactors === 'multi', route.operationId).toBe(staff);
      expect(route.access?.sessionAge === 'staff', route.operationId).toBe(staff);
      if (technician) {
        expect(route.access?.organization, route.operationId).toBeDefined();
        expect(route.access?.resource, route.operationId).toBeUndefined();
      } else if (!staff) {
        expect(route.access?.resource, route.operationId).toBeDefined();
        expect(route.access?.organization, route.operationId).toBeUndefined();
      }
    }
    // FIX-TECH-011 D-3: 17 -> 18; FIX-TECH-021 D-2: 18 -> 20; FIX-TECH-022 D-3: 20 -> 21
    expect(ROUTES.filter((r) => r.path.startsWith('/api/v1/technician/'))).toHaveLength(21);
    // FIX-SVC-005 F-4: 6 -> 7; G-TECH-009-1: 7 -> 8; OD-SVC-003-02: 8 -> 10; FIX-SVC-007: 10 -> 12
    // FIX-HO-014 Part 3: 12 -> 13 (listOpenCustomerConcerns)
    expect(ROUTES.filter((r) => r.path.startsWith('/api/v1/manage/'))).toHaveLength(13);
  });

  test('the creator decision routes need a recent sign-in (OD-W5-05, ADR-0014 decision 2), and so does the staff-recorded sign-off (review M5, the stricter rule)', () => {
    const recent = ROUTES.filter((route) => route.access?.recentAuthentication === true)
      .map((route) => route.operationId)
      .sort();
    // FIX-HO-014 Part 2: + the homeowner's own sign-off (OD-W5-05: a recent sign-in)
    expect(recent).toEqual([
      'approveScopeChange',
      // FIX-HO-014 Part 3: + the homeowner's "report a problem" (OD-W5-05: a recent sign-in)
      'recordCustomerConcern',
      'recordCustomerSignoff',
      'recordCustomerSignoffAsHomeowner',
      'rejectScopeChange',
    ]);
  });

  test('review m2: the list route is authorised in the contractor its path names, never in "the first of the user\'s"', () => {
    const list = byId.get('listMyWorkOrders');
    expect(list?.path).toBe('/api/v1/technician/contractors/:contractorId/work-orders');
    expect(list?.access?.organization).toBeDefined();
  });

  test("review m1: no route publishes SERVICE_ACTOR_NOT_PERMITTED; the non-participant answer is the Authorizer's", () => {
    for (const route of ROUTES) {
      expect(
        route.errors.map((e) => e.code),
        route.operationId,
      ).not.toContain('SERVICE_ACTOR_NOT_PERMITTED');
    }
  });

  test("no route reads an actor, user, technician or requester id from a body; the only money field is the scope commands' price, passed through unread (OD-W5-04, FIX-SVC-006)", () => {
    const source = readFileSync(
      fileURLToPath(new URL('./service-execution.ts', import.meta.url)),
      'utf8',
    );
    expect(source).not.toMatch(
      /body\.(actor|user_id|userId|technician_id|requester|signed_off_by)/,
    );
    expect(source).not.toMatch(/amount|payment|estimate|\bcurrency\b|\bfee\b/i);
    // FIX-SVC-006 D-3: the route names `price` only to admit it to the two scope bodies and hand
    // it to the command, which parses it (ADR-0018 M-8): the route never reads a figure itself
    const lines = source.split('\n').filter((line) => /price/i.test(line));
    // G-SVC-006-1: the two refusals of a price are listed for the four operations, by code only
    const listed = 'errors: [...COMMAND_ERRORS, ...SCOPE_ERRORS, ...PRICE_ERRORS],';
    expect(lines.map((line) => line.trim())).toEqual([
      '/** G-SVC-006-1: the two operations that take a price, in both published versions. */',
      'const PRICE_ERRORS: readonly ErrorDefinition[] = Object.freeze([',
      "error('SERVICE_MINIMUM_PRICE_NOT_USABLE'),",
      "error('SERVICE_PRICE_BELOW_MINIMUM'),",
      listed,
      "// FIX-SVC-006: the technician's price, checked by the command (D-3, D-4)",
      "const body = readBody(request.body, ['expected_version', 'work_description', 'price']);",
      'price: body.price,',
      listed,
      "// FIX-SVC-006: the technician's price, checked by the command (D-3, D-4)",
      "const body = readBody(request.body, ['expected_version', 'work_description', 'price']);",
      'price: body.price,',
      listed,
      // FIX-TECH-021 D-2: the two priced successors share one handler (absent is null, refused by name)
      "const body = readBody(request.body, ['expected_version', 'work_description', 'price']);",
      'price: body.price ?? null,',
    ]);
    expect(source).toMatch(/const actor = request\.actor/);
  });
});

describe('OD-SVC-003-02: the staff close and its staff list', () => {
  const USER = '00000000-0000-4000-8000-00000000b001';
  const WORK_ORDER = '00000000-0000-4000-8000-00000000b002';
  const NOT_PERMITTED = SERVICE_RULE_ERRORS.find((e) => e.code === 'SERVICE_ACTOR_NOT_PERMITTED');
  const request = (overrides: Partial<ApiRequest>): ApiRequest =>
    ({
      method: 'POST',
      path: '/',
      params: { workOrderId: WORK_ORDER },
      query: new URLSearchParams(),
      header: () => undefined,
      context: { correlation_id: 'c' },
      principal: { kind: 'authenticated', identity: { provider: 'fake', subject: 's' } },
      actor: { kind: 'user', id: USER, status: 'ACTIVE' },
      authorizer: { name: 'none', decide: () => Promise.resolve({ kind: 'deny' }) },
      body: {},
      signal: new AbortController().signal,
      transaction: {} as never,
      expectedVersion: 5,
      ...overrides,
    }) as ApiRequest;
  const codeOf = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      if (isAppError(error)) return error.code;
      throw error;
    }
    throw new Error('expected a refusal');
  };
  /** The routes over the stub application with the two entries replaced by recording fakes. */
  function routesWith(fakes: {
    close?: (input: Record<string, unknown>) => Promise<unknown>;
    list?: (viewer: string, after?: string) => Promise<unknown>;
  }) {
    const calls: unknown[][] = [];
    const base = stubServiceExecutionRoutes();
    const application = {
      ...base.application,
      commands: {
        ...base.application.commands,
        closeWorkOrderAfterAssignmentEnded: (tx: unknown, input: Record<string, unknown>) => {
          calls.push(['close', tx, input]);
          return (fakes.close ?? (() => Promise.resolve({ data: { work_order: {} } })))(input);
        },
      },
      queries: {
        ...base.application.queries,
        listWorkOrdersWithEndedAssignment: (viewer: string, after?: string) => {
          calls.push(['list', viewer, after]);
          return (fakes.list ?? (() => Promise.resolve({ work_orders: [] })))(viewer, after);
        },
      },
    } as never;
    const table = new Map(
      serviceExecutionRoutes({ ...base, application }).map((r) => [r.operationId, r]),
    );
    return { calls, table };
  }

  test('both are staff routes under /manage with the staff rules and no recent sign-in: neither is a power action (OD-HO-001-04 item 6 does not list them)', () => {
    const close = byId.get('closeWorkOrderAfterAssignmentEnded');
    const list = byId.get('listEndedAssignmentWorkOrders');
    expect(close?.path).toBe(
      '/api/v1/manage/work-orders/:workOrderId/close-after-assignment-ended',
    );
    expect(list?.path).toBe('/api/v1/manage/ended-assignment-work-orders');
    for (const route of [close, list]) {
      expect(route?.access?.requiredFactors).toBe('multi');
      expect(route?.access?.sessionAge).toBe('staff');
      expect(route?.access?.recentAuthentication ?? false).toBe(false);
      expect(route?.access?.resource).toBeUndefined();
      expect(route?.access?.organization).toBeUndefined();
    }
    expect(close?.method).toBe('POST');
    expect(close?.concurrency).toBe('expected-version');
    expect(close?.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining([
        'SERVICE_CLOSE_REASONS_UNCONFIGURED',
        'SERVICE_ASSIGNMENT_NOT_FOUND',
        'SERVICE_PRECONDITION_NOT_MET',
        'SERVICE_INVALID_STATE_TRANSITION',
        'VERSION_CONFLICT',
      ]),
    );
    expect(list?.method).toBe('GET');
  });

  test('the close hands the command the request actor, the path id, the version and the reason code; never a body actor', async () => {
    const { calls, table } = routesWith({});
    await table
      .get('closeWorkOrderAfterAssignmentEnded')
      ?.handle(request({ body: { expected_version: 5, reason_code: 'TEST_REASON_A' } }));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[2]).toMatchObject({
      actor: { type: 'user', userId: USER },
      workOrderId: WORK_ORDER,
      expectedVersion: 5,
      reasonCode: 'TEST_REASON_A',
    });
    expect((calls[0]?.[2] as { operationId: string }).operationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('a body with another key or a malformed path id is refused before the command runs', async () => {
    const { calls, table } = routesWith({});
    const close = table.get('closeWorkOrderAfterAssignmentEnded');
    expect(
      await codeOf(
        Promise.resolve(
          close?.handle(
            request({ body: { expected_version: 5, reason_code: 'A', actor: { id: USER } } }),
          ),
        ),
      ),
    ).toBe('SERVICE_REQUEST_INVALID');
    expect(
      await codeOf(
        Promise.resolve(
          close?.handle(
            request({ params: { workOrderId: 'nope' }, body: { reason_code: 'TEST_REASON_A' } }),
          ),
        ),
      ),
    ).toBe('SERVICE_REQUEST_INVALID');
    expect(calls).toEqual([]);
  });

  test("the command's non-participant answer leaves the route as the Authorizer's deny", async () => {
    if (NOT_PERMITTED === undefined) throw new Error('no SERVICE_ACTOR_NOT_PERMITTED');
    const { table } = routesWith({ close: () => Promise.reject(new AppError(NOT_PERMITTED)) });
    expect(
      await codeOf(
        Promise.resolve(
          table
            .get('closeWorkOrderAfterAssignmentEnded')
            ?.handle(request({ body: { expected_version: 5, reason_code: 'TEST_REASON_A' } })),
        ),
      ),
    ).toBe('AUTH_FORBIDDEN');
  });

  test('the list reads as the request actor (its audit row names them) with the cursor; a malformed cursor is refused before the query', async () => {
    const { calls, table } = routesWith({});
    const list = table.get('listEndedAssignmentWorkOrders');
    const after = '00000000-0000-4000-8000-00000000b003';
    await list?.handle(request({ method: 'GET', query: new URLSearchParams({ after }) }));
    await list?.handle(request({ method: 'GET' }));
    expect(calls).toEqual([
      ['list', USER, after],
      ['list', USER, undefined],
    ]);
    expect(
      await codeOf(
        Promise.resolve(
          list?.handle(request({ method: 'GET', query: new URLSearchParams({ after: 'x' }) })),
        ),
      ),
    ).toBe('SERVICE_REQUEST_INVALID');
    expect(calls).toHaveLength(2);
  });
});

describe('FIX-SVC-007: the staff lists of the needs-person records and the refused completions', () => {
  const USER = '00000000-0000-4000-8000-00000000c001';
  const WORK_ORDER = '00000000-0000-4000-8000-00000000c002';
  const request = (overrides: Partial<ApiRequest>): ApiRequest =>
    ({
      method: 'GET',
      path: '/',
      params: { workOrderId: WORK_ORDER },
      query: new URLSearchParams(),
      header: () => undefined,
      context: { correlation_id: 'c' },
      principal: { kind: 'authenticated', identity: { provider: 'fake', subject: 's' } },
      actor: { kind: 'user', id: USER, status: 'ACTIVE' },
      authorizer: { name: 'none', decide: () => Promise.resolve({ kind: 'deny' }) },
      body: {},
      signal: new AbortController().signal,
      transaction: {} as never,
      ...overrides,
    }) as ApiRequest;
  const codeOf = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      if (isAppError(error)) return error.code;
      throw error;
    }
    throw new Error('expected a refusal');
  };
  function routesRecording() {
    const calls: unknown[][] = [];
    const base = stubServiceExecutionRoutes();
    const application = {
      ...base.application,
      commands: {
        ...base.application.commands,
        completeWork: (tx: unknown, input: Record<string, unknown>) => {
          calls.push(['completeWork', input]);
          return Promise.resolve({ data: { work_order: {} } });
        },
      },
      queries: {
        ...base.application.queries,
        listNeedsPersonRecords: (viewer: string, after?: string) => {
          calls.push(['needs-person', viewer, after]);
          return Promise.resolve({ records: [], next_after: null });
        },
        listRefusedCompletions: (viewer: string, after?: string) => {
          calls.push(['refused', viewer, after]);
          return Promise.resolve({ refused_completions: [], next_after: null });
        },
        listOpenCustomerConcerns: (viewer: string, after?: string) => {
          calls.push(['concerns', viewer, after]);
          return Promise.resolve({ concerns: [], next_after: null });
        },
      },
    } as never;
    const table = new Map(
      serviceExecutionRoutes({ ...base, application }).map((r) => [r.operationId, r]),
    );
    return { calls, table };
  }

  test('both are GET staff routes under /manage with the staff rules, work-order.staff-read and no recent sign-in (not power actions)', () => {
    const paths = {
      listNeedsPersonRecords: '/api/v1/manage/needs-person-records',
      listRefusedCompletions: '/api/v1/manage/refused-completions',
      // FIX-HO-014 Part 3: the same rules
      listOpenCustomerConcerns: '/api/v1/manage/customer-concerns',
    };
    for (const [operationId, path] of Object.entries(paths)) {
      const route = byId.get(operationId);
      expect(route?.path, operationId).toBe(path);
      expect(route?.method, operationId).toBe('GET');
      expect(route?.access?.permission.key, operationId).toBe('work-order.staff-read');
      expect(route?.access?.requiredFactors, operationId).toBe('multi');
      expect(route?.access?.sessionAge, operationId).toBe('staff');
      expect(route?.access?.recentAuthentication ?? false, operationId).toBe(false);
      expect(route?.access?.resource, operationId).toBeUndefined();
      expect(route?.access?.organization, operationId).toBeUndefined();
      expect(
        route?.errors.map((e) => e.code),
        operationId,
      ).toEqual(['SERVICE_REQUEST_INVALID']);
    }
  });

  test('each list reads as the request actor (its audit row names them) with the cursor; a malformed cursor is refused before the query', async () => {
    const { calls, table } = routesRecording();
    const after = '00000000-0000-4000-8000-00000000c003';
    for (const [operationId, tag] of [
      ['listNeedsPersonRecords', 'needs-person'],
      ['listRefusedCompletions', 'refused'],
      ['listOpenCustomerConcerns', 'concerns'],
    ] as const) {
      calls.length = 0;
      const route = table.get(operationId);
      await route?.handle(request({ query: new URLSearchParams({ after }) }));
      await route?.handle(request({}));
      expect(calls, operationId).toEqual([
        [tag, USER, after],
        [tag, USER, undefined],
      ]);
      expect(
        await codeOf(
          Promise.resolve(route?.handle(request({ query: new URLSearchParams({ after: 'x' }) }))),
        ),
        operationId,
      ).toBe('SERVICE_REQUEST_INVALID');
      expect(calls, operationId).toHaveLength(2);
    }
  });

  test('D-6: the completion route hands the request Idempotency-Key to the command as the attempt key, and none when absent', async () => {
    const { calls, table } = routesRecording();
    const complete = table.get('completeWork');
    await complete?.handle(
      request({
        method: 'POST',
        body: { expected_version: 3 },
        expectedVersion: 3,
        header: (name: string) => (name === 'idempotency-key' ? 'key-1' : undefined),
      }),
    );
    await complete?.handle(
      request({ method: 'POST', body: { expected_version: 3 }, expectedVersion: 3 }),
    );
    expect(calls[0]?.[1]).toMatchObject({ attemptKey: 'key-1', workOrderId: WORK_ORDER });
    expect(calls[1]?.[1]).not.toHaveProperty('attemptKey');
  });
});

describe('FIX-HO-014 Part 3: the homeowner reports a problem', () => {
  const USER = '00000000-0000-4000-8000-00000000e001';
  const WORK_ORDER = '00000000-0000-4000-8000-00000000e002';
  const request = (body: unknown): ApiRequest =>
    ({
      method: 'POST',
      path: '/',
      params: { workOrderId: WORK_ORDER },
      query: new URLSearchParams(),
      header: () => undefined,
      context: { correlation_id: 'c' },
      principal: { kind: 'authenticated', identity: { provider: 'fake', subject: 's' } },
      actor: { kind: 'user', id: USER, status: 'ACTIVE' },
      authorizer: { name: 'none', decide: () => Promise.resolve({ kind: 'deny' }) },
      body,
      // the pipeline reads `expected_version` from the body (FIX-API-004)
      expectedVersion: 3,
      signal: new AbortController().signal,
      transaction: {} as never,
    }) as unknown as ApiRequest;
  const recording = () => {
    const calls: unknown[] = [];
    const base = stubServiceExecutionRoutes();
    const application = {
      ...base.application,
      commands: {
        ...base.application.commands,
        recordCustomerConcern: (_tx: unknown, input: unknown) => {
          calls.push(input);
          return Promise.resolve({ data: { work_order: {} } });
        },
      },
    } as never;
    const route = serviceExecutionRoutes({ ...base, application }).find(
      (r) => r.operationId === 'recordCustomerConcern',
    );
    return { calls, route };
  };

  test('a property-typed homeowner POST on the work order with a recent sign-in, idempotent, versioned; the command errors only', () => {
    const route = byId.get('recordCustomerConcern');
    expect(route?.method).toBe('POST');
    expect(route?.path).toBe('/api/v1/work-orders/:workOrderId/concerns');
    expect(route?.access?.permission.key).toBe('work-order.concern.record');
    expect(route?.access?.recentAuthentication).toBe(true);
    expect(route?.idempotency).toBe('required');
    expect(route?.concurrency).toBe('expected-version');
    expect(route?.errors.map((e) => e.code)).not.toContain(
      'SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED',
    );
  });

  test('the route hands the statement and the version to the command as the request actor; any other body field is refused before the command', async () => {
    const { calls, route } = recording();
    await route?.handle(request({ expected_version: 3, statement: 'Still leaking.' }));
    expect(calls).toEqual([
      expect.objectContaining({
        actor: { type: 'user', userId: USER },
        workOrderId: WORK_ORDER,
        expectedVersion: 3,
        statement: 'Still leaking.',
      }),
    ]);
    let code = '';
    try {
      await route?.handle(request({ expected_version: 3, statement: 'x', actor_id: USER }));
    } catch (error) {
      code = isAppError(error) ? error.code : 'other';
    }
    expect(code).toBe('SERVICE_REQUEST_INVALID');
    expect(calls).toHaveLength(1);
  });
});
