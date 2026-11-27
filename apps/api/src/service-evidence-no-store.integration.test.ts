import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-TECH-010 review m1 through the real pipeline: an API composed with the work-order evidence
 * limits but WITHOUT an object store (the five storage keys unset). The upload request can issue no
 * link (503 `SERVICE_STORAGE_UNAVAILABLE`), so the evidence read states no limits: the technician
 * screen then says photo upload is not available yet, never "try again" for ever.
 */
describe('FIX-TECH-010 review m1: evidence limits without an object store', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let staff: Person;
  let technician: Person;
  let technicianId = '';
  let owner: { userId: string; householdId: string };
  let propertyId = '';

  const sql = (text: string, params: readonly (string | null)[] = []) => world.sql(text, params);
  const call = (operationId: string, method: 'GET' | 'POST', path: string, body?: unknown) =>
    a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      principal: operationId === 'createWorkOrder' ? staff.principal : technician.principal,
      ...(method === 'POST' ? { key: randomUUID(), body: body ?? {} } : {}),
    });

  beforeAll(async () => {
    api = await startIdentityApi({
      serviceExecution: {
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 20_971_520 },
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    const company = await world.company();
    technician = company.tech;
    technicianId = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, technician.userId],
    );
    const home = await homeowner(a());
    owner = home;
    const property = await createPropertyCall(a(), home.principal, home.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  test('the read states no limits and the command refuses with the storage code; the state rule is unchanged', async () => {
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
      [candidateId, requestId, technicianId],
    );
    const assignmentId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    await sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now() + interval '1 day', now() + interval '1 day 2 hours', now(), now())`,
      [randomUUID(), requestId, assignmentId, technicianId],
    );
    const made = await call('createWorkOrder', 'POST', '/manage/work-orders', {
      assignment_id: assignmentId,
    });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    let order = (made.body as { data: { work_order: { id: string; version: number } } }).data
      .work_order;
    const base = `/technician/work-orders/${order.id}`;
    for (const [operationId, path, body] of [
      ['acceptWorkOrder', '/accept', {}],
      // FIX-TECH-021 D-1, D-2: every scope carries a price (TEST DATA)
      [
        'confirmScopeV2',
        '/scope/confirm/v2',
        {
          work_description: 'Replace the trap.',
          price: {
            lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
            total: { amount_minor: 12550, currency: 'USD' },
          },
        },
      ],
      ['startWork', '/start', {}],
    ] as const) {
      const moved = await call(operationId, 'POST', `${base}${path}`, {
        expected_version: order.version,
        ...body,
      });
      expect(moved.status, `${operationId} ${JSON.stringify(moved.body)}`).toBe(200);
      order = (moved.body as { data: { work_order: { id: string; version: number } } }).data
        .work_order;
    }
    const read = await call('getCompletionEvidence', 'GET', `${base}/evidence`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect((read.body as { data: unknown }).data).toEqual({
      work_order_id: order.id,
      evidence: [],
      can_add_evidence: true,
      evidence_limits: null,
      // FIX-TECH-012 D-3: this harness composes no completion policy port: not configured
      can_complete_work: false,
      work_order_version: expect.any(Number) as unknown,
      completion_check: {
        status: 'CONDITIONS_UNCONFIGURED',
        missing_kinds: [],
        required_evidence: [],
      },
    });
    const asked = await call('requestCompletionEvidenceUpload', 'POST', `${base}/evidence`, {
      evidence_kind: 'BEFORE',
      content_type: 'image/jpeg',
      size_bytes: 1000,
    });
    expect([asked.status, (asked.body as { error?: { code?: string } }).error?.code]).toEqual([
      503,
      'SERVICE_STORAGE_UNAVAILABLE',
    ]);
  });
});
