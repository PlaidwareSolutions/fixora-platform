import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HO-015 (plan D-2 to D-9; requirement amendment A-1) through the real pipeline, PostgreSQL and
 * the composed Customer & Identity `Authorizer`: `GET /api/v1/properties/{id}/service-history`.
 * The rows each owner holds are seeded as their own events and commands would have left them:
 * Fulfillment's request (with its trade), Service Execution's completed work order with its findings,
 * parts and outcome (with their text), and Home Intelligence's projection (ids only). The route reads
 * the projection for the caller (OD-W7-09 placeholder C, in the query), the trade from Fulfillment
 * and the text from Service Execution (A-1 (2)); a household member who did not book, a later owner
 * and a caller who may not read the property see nothing, the last exactly like an unknown property.
 */
describe('FIX-HO-015 the service-history route', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let owner: { principal: Principal; userId: string; householdId: string };
  let member: { principal: Principal; userId: string };
  let laterOwner: { principal: Principal; userId: string; householdId: string };
  let stranger: Principal;
  let propertyId = '';
  let otherPropertyId = '';
  /** The owner's completed job: one superseded and one current finding, a part, an outcome. */
  const job = {
    requestId: randomUUID(),
    workOrderId: randomUUID(),
    technicianId: randomUUID(),
    oldFindingId: randomUUID(),
    findingId: randomUUID(),
    partId: randomUUID(),
    outcomeId: randomUUID(),
  };
  /** The member's own completed job on the same house, with no record. */
  const memberJob = { requestId: randomUUID(), workOrderId: randomUUID() };

  const sql = (text: string, params: readonly (string | number | null)[] = []) =>
    a().admin.rows(text, params);

  /** Fulfillment's request, as `CreateServiceRequest` leaves it (the trade is its own). */
  async function seedRequest(requestId: string, requesterUserId: string, trade: string) {
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now() - interval '3 days', $2, $3, $4, $5, '77406', 'ASSIGNED')`,
      [requestId, requesterUserId, propertyId, randomUUID(), trade],
    );
  }

  /** Service Execution's completed work order. */
  async function seedWorkOrder(workOrderId: string, requestId: string, technicianId: string) {
    await sql(
      `INSERT INTO service.work_orders (id, service_request_id, assignment_id, technician_id, state)
       VALUES ($1, $2, $3, $4, 'COMPLETED')`,
      [workOrderId, requestId, randomUUID(), technicianId],
    );
  }

  /** Home Intelligence's projection of the request and its completion (ids and instants only). */
  async function seedProjection(
    requestId: string,
    requesterUserId: string,
    workOrderId: string,
    completedAt: string,
  ) {
    const provenance = [randomUUID(), randomUUID(), randomUUID()];
    await sql(
      `INSERT INTO home.service_request_links
         (service_request_id, property_id, requester_user_id, requested_at, actor_type, actor_id, source_event_id, recorded_by)
       VALUES ($1, $2, $3, now() - interval '3 days', 'user', $3, $4, $5)`,
      [requestId, propertyId, requesterUserId, provenance[0] ?? '', provenance[1] ?? ''],
    );
    await sql(
      `INSERT INTO home.service_history_entries
         (work_order_id, service_request_id, technician_completion_id, completed_at, source_type, actor_type, actor_id, source_event_id, recorded_by)
       VALUES ($1, $2, $3, $4::timestamptz, 'TECHNICIAN_CONFIRMED', 'user', $5, $6, $7)`,
      [
        workOrderId,
        requestId,
        randomUUID(),
        completedAt,
        randomUUID(),
        provenance[2] ?? '',
        randomUUID(),
      ],
    );
  }

  beforeAll(async () => {
    api = await startIdentityApi();
    // the composed Customer & Identity Authorizer decides every request (household roles, grants)
    a().authorizer.useReal();
    owner = await homeowner(a());
    const memberUser = await activeUser(a());
    member = { principal: memberUser.principal, userId: memberUser.userId };
    await sql(
      `INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'member')`,
      [owner.householdId, member.userId],
    );
    stranger = (await activeUser(a())).principal;
    const created = await createPropertyCall(a(), owner.principal, owner.householdId);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    propertyId = String(created.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    // another home, so a cursor of this property is not one of that one
    const other = await createPropertyCall(a(), owner.principal, owner.householdId);
    otherPropertyId = String(other.data.property_id);
    await grantHousehold(a(), otherPropertyId, owner.householdId);
    // a later owner of the house: another household that now has access to the property
    laterOwner = await homeowner(a());
    await grantHousehold(a(), propertyId, laterOwner.householdId);

    // the owner's job: the trade, the work order and its records (with text) in their owners
    await seedRequest(job.requestId, owner.userId, 'PLUMBING');
    await seedWorkOrder(job.workOrderId, job.requestId, job.technicianId);
    await sql(
      `INSERT INTO service.technician_findings (id, work_order_id, technician_id, description, observed_at)
       VALUES ($1, $2, $3, 'Slow drip at the valve', now() - interval '2 days')`,
      [job.oldFindingId, job.workOrderId, job.technicianId],
    );
    await sql(
      `INSERT INTO service.technician_findings (id, work_order_id, technician_id, description, observed_at, supersedes_finding_id)
       VALUES ($1, $2, $3, 'Corroded valve seat under the kitchen sink', now() - interval '2 days', $4)`,
      [job.findingId, job.workOrderId, job.technicianId, job.oldFindingId],
    );
    await sql(
      `INSERT INTO service.installed_parts (id, work_order_id, description, manufacturer, serial_number, quantity, installed_by_technician_id, installed_at)
       VALUES ($1, $2, 'Quarter-turn shut-off valve', 'Valve Maker', 'SN-7741', 2, $3, now() - interval '2 days')`,
      [job.partId, job.workOrderId, job.technicianId],
    );
    await sql(
      `INSERT INTO service.service_outcomes (id, work_order_id, outcome_code, summary, recorded_by_actor_id, recorded_at)
       VALUES ($1, $2, 'RESOLVED', 'Leak stopped; valve replaced', $3, now() - interval '1 day')`,
      [job.outcomeId, job.workOrderId, randomUUID()],
    );
    // ... and Home's projection of it: ids, quantity, code and instants only
    await seedProjection(job.requestId, owner.userId, job.workOrderId, '2026-11-20T15:00:00.000Z');
    const actor = () => [randomUUID(), randomUUID(), randomUUID()];
    for (const [findingId, supersedes] of [
      [job.oldFindingId, null],
      [job.findingId, job.oldFindingId],
    ] as const) {
      await sql(
        `INSERT INTO home.service_history_findings
           (finding_id, work_order_id, observed_at, supersedes_finding_id, source_type, actor_type, actor_id, source_event_id, recorded_by)
         VALUES ($1, $2, now() - interval '2 days', $3, 'TECHNICIAN_CONFIRMED', 'user', $4, $5, $6)`,
        [findingId, job.workOrderId, supersedes, ...actor()],
      );
    }
    await sql(
      `INSERT INTO home.installed_part_projections
         (installed_part_id, work_order_id, work_task_id, quantity, installed_at, source_type, actor_type, actor_id, source_event_id, recorded_by)
       VALUES ($1, $2, NULL, 2, now() - interval '2 days', 'TECHNICIAN_CONFIRMED', 'user', $3, $4, $5)`,
      [job.partId, job.workOrderId, ...actor()],
    );
    await sql(
      `INSERT INTO home.service_history_outcomes
         (service_outcome_id, work_order_id, outcome_code, recorded_at_source, supersedes_outcome_id, actor_type, actor_id, source_event_id, recorded_by)
       VALUES ($1, $2, 'RESOLVED', now() - interval '1 day', NULL, 'user', $3, $4, $5)`,
      [job.outcomeId, job.workOrderId, ...actor()],
    );

    // the member's own job on the same house (an older one, with no record)
    await seedRequest(memberJob.requestId, member.userId, 'ELECTRICAL');
    await seedWorkOrder(memberJob.workOrderId, memberJob.requestId, randomUUID());
    await seedProjection(
      memberJob.requestId,
      member.userId,
      memberJob.workOrderId,
      '2026-11-10T15:00:00.000Z',
    );
  }, 180_000);

  afterAll(async () => {
    await api?.close();
  });

  const history = (principal: Principal, id = propertyId, after?: string): Promise<CallResult> =>
    a().call({
      operationId: 'listServiceHistory',
      method: 'GET',
      path: `/api/v1/properties/${id}/service-history${after === undefined ? '' : `?after=${after}`}`,
      principal,
    });

  /** What a caller can compare of a refusal: status, the error block, the body's keys (no ids). */
  const refusal = (result: CallResult) => ({
    status: result.status,
    keys: Object.keys(result.body).sort(),
    error: (result.body as { error?: unknown }).error,
  });

  test('AC-1, D-4, D-5: the creator reads their completed work, with the trade from Fulfillment and the text from Service Execution', async () => {
    const result = await history(owner.principal);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.data).toEqual({
      property_id: propertyId,
      next_after: null,
      entries: [
        {
          work_order_id: job.workOrderId,
          service_request_id: job.requestId,
          completed_at: '2026-11-20T15:00:00.000Z',
          source_type: 'TECHNICIAN_CONFIRMED',
          trade_code: 'PLUMBING',
          findings: [
            {
              finding_id: job.oldFindingId,
              observed_at: expect.any(String) as unknown,
              source_type: 'TECHNICIAN_CONFIRMED',
              status: 'SUPERSEDED',
              superseded_by_finding_id: job.findingId,
              // the household reads only the current record (FIX-HO-014 review MINOR-1)
              description: null,
            },
            {
              finding_id: job.findingId,
              observed_at: expect.any(String) as unknown,
              source_type: 'TECHNICIAN_CONFIRMED',
              status: 'CURRENT',
              superseded_by_finding_id: null,
              description: 'Corroded valve seat under the kitchen sink',
            },
          ],
          installed_parts: [
            {
              installed_part_id: job.partId,
              work_task_id: null,
              quantity: 2,
              installed_at: expect.any(String) as unknown,
              source_type: 'TECHNICIAN_CONFIRMED',
              status: 'CURRENT',
              superseded_by_installed_part_id: null,
              description: 'Quarter-turn shut-off valve',
            },
          ],
          outcomes: [
            {
              service_outcome_id: job.outcomeId,
              outcome_code: 'RESOLVED',
              recorded_at: expect.any(String) as unknown,
              status: 'CURRENT',
              superseded_by_outcome_id: null,
              summary: 'Leak stopped; valve replaced',
            },
          ],
        },
      ],
    });
  });

  test('AC-3, W7-C10: no price, estimate or payment key (nor make, serial, actor or evidence) anywhere in the response', async () => {
    const result = await history(owner.principal);
    expect(result.status).toBe(200);
    const keys = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
          keys.add(key);
          walk(inner);
        }
      }
    };
    walk(result.body);
    for (const key of keys) {
      expect(key).not.toMatch(
        /price|amount|cost|fee|estimate|payment|invoice|currency|total|manufacturer|model|serial|actor|technician|evidence|photo/i,
      );
    }
    expect(JSON.stringify(result.data)).not.toMatch(/Valve Maker|SN-7741/);
  });

  test('A-1 (3): a household member who did not create the request sees no entry of it (only their own)', async () => {
    const result = await history(member.principal);
    expect(result.status).toBe(200);
    const entries = result.data.entries as { work_order_id: string; trade_code: string }[];
    expect(entries.map((entry) => [entry.work_order_id, entry.trade_code])).toEqual([
      [memberJob.workOrderId, 'ELECTRICAL'],
    ]);
    expect(JSON.stringify(result.data)).not.toContain(job.workOrderId);
    expect(JSON.stringify(result.data)).not.toContain('Corroded');
  });

  test('A-1 (3): a later owner of the house sees no entry', async () => {
    const result = await history(laterOwner.principal);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.data).toEqual({ property_id: propertyId, entries: [], next_after: null });
  });

  test('AC-2: a property the caller may not read answers exactly like an unknown one', async () => {
    const hidden = await history(stranger);
    const unknown = await history(stranger, randomUUID());
    expect(refusal(hidden)).toEqual({
      status: 404,
      keys: ['error', 'meta'],
      error: expect.objectContaining({ code: 'HOME_PROPERTY_NOT_FOUND' }) as unknown,
    });
    expect(refusal(hidden)).toEqual(refusal(unknown));
    // and the owner reading an unknown property gets the same answer
    expect(refusal(await history(owner.principal, randomUUID()))).toEqual(refusal(unknown));
    expect(JSON.stringify(hidden.body)).not.toContain(job.workOrderId);
  });

  test('D-8: a cursor that is not one of the caller’s entries on this property is refused HOME_REQUEST_INVALID', async () => {
    for (const after of [memberJob.workOrderId, 'not-a-uuid']) {
      const result = await history(owner.principal, propertyId, after);
      expect([result.status, result.code], after).toEqual([400, 'HOME_REQUEST_INVALID']);
    }
    const foreign = await history(owner.principal, otherPropertyId, job.workOrderId);
    expect([foreign.status, foreign.code]).toEqual([400, 'HOME_REQUEST_INVALID']);
    // its own last entry is a valid cursor: an empty last page
    const next = await history(owner.principal, propertyId, job.workOrderId);
    expect(next.data).toEqual({ property_id: propertyId, entries: [], next_after: null });
  });

  test('anonymous is refused 401 before anything is read', async () => {
    const result = await a().call({
      operationId: 'listServiceHistory',
      method: 'GET',
      path: `/api/v1/properties/${propertyId}/service-history`,
    });
    expect([result.status, result.code]).toEqual([401, 'AUTH_REQUIRED']);
  });
});
