import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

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
  approveScopeChange: 'scope-change.decide',
  rejectScopeChange: 'scope-change.decide',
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
};

describe('serviceExecutionRoutes', () => {
  test('the thirty-six operations, each authenticated with the permission the plan names; no staff outcome or close route (review M5)', () => {
    expect([...byId.keys()].sort()).toEqual(Object.keys(EXPECTED).sort());
    // FIX-SVC-005 F-4: 31 -> 32 (listPendingScopeChanges); FIX-TECH-011 D-3: 32 -> 33 (getInstalledPartsAsTechnician)
    // G-TECH-009-1: 33 -> 34 (listUnconfirmedRejectionPaths)
    // FIX-TECH-021 D-2: 34 -> 36 (confirmScopeV2, requestScopeChangeV2)
    expect(ROUTES).toHaveLength(36);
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
    // FIX-TECH-011 D-3: 17 -> 18; FIX-TECH-021 D-2: 18 -> 20
    expect(ROUTES.filter((r) => r.path.startsWith('/api/v1/technician/'))).toHaveLength(20);
    // FIX-SVC-005 F-4: 6 -> 7; G-TECH-009-1: 7 -> 8
    expect(ROUTES.filter((r) => r.path.startsWith('/api/v1/manage/'))).toHaveLength(8);
  });

  test('the creator decision routes need a recent sign-in (OD-W5-05, ADR-0014 decision 2), and so does the staff-recorded sign-off (review M5, the stricter rule)', () => {
    const recent = ROUTES.filter((route) => route.access?.recentAuthentication === true)
      .map((route) => route.operationId)
      .sort();
    expect(recent).toEqual(['approveScopeChange', 'recordCustomerSignoff', 'rejectScopeChange']);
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
    expect(lines.map((line) => line.trim())).toEqual([
      "// FIX-SVC-006: the technician's price, checked by the command (D-3, D-4)",
      "const body = readBody(request.body, ['expected_version', 'work_description', 'price']);",
      'price: body.price,',
      "// FIX-SVC-006: the technician's price, checked by the command (D-3, D-4)",
      "const body = readBody(request.body, ['expected_version', 'work_description', 'price']);",
      'price: body.price,',
      // FIX-TECH-021 D-2: the two priced successors share one handler (absent is null, refused by name)
      "const body = readBody(request.body, ['expected_version', 'work_description', 'price']);",
      'price: body.price ?? null,',
    ]);
    expect(source).toMatch(/const actor = request\.actor/);
  });
});
