import { randomUUID } from 'node:crypto';

import { WORK_ORDER_STATES } from '@fixora/domain-service-execution';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-CON-009 Part 1 (plan section 4): `getContractorJobReport` over the real pipeline, the real
 * PostgreSQL, the real Customer & Identity `Authorizer` with the migrated seeds (the key
 * `contractor.job-report.read`, `contractor_admin` only) and the three real owner reads. The counts
 * are the company's own only; every refused caller gets the one 403 (D-6) and nothing is written; a
 * failed owner read fails the request with no partial report (D-7).
 */

const FORBIDDEN = { status: 403, code: 'AUTH_FORBIDDEN' } as const;
const ZERO_REASONS = { REQUEST_CANCELLED: 0, STAFF_TAKEOVER: 0, WORK_COMPLETED: 0, UNRECORDED: 0 };
const zeroStates = (): Record<string, number> =>
  Object.fromEntries(WORK_ORDER_STATES.map((state) => [state, 0]));

describe('FIX-CON-009: the contractor job report', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let companyA: Company;
  let companyB: Company;
  let homeowner: Person;
  let noRole: Person;
  let removed: Person;
  /** A's technician rows: two invited slots (any status counts). */
  let rowsA: readonly string[];
  let rowB: string;

  /** One request, admission and assignment of `technicianId`; ended with `reason` unless live. */
  const assignment = async (
    technicianId: string,
    end: 'live' | 'WORK_COMPLETED' | 'REQUEST_CANCELLED' | 'STAFF_TAKEOVER',
  ): Promise<string> => {
    const request = randomUUID();
    const candidate = randomUUID();
    const id = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code)
       VALUES ($1, now(), $2, $3, $4, 'FIXTURE_TRADE', '77406')`,
      [request, randomUUID(), randomUUID(), randomUUID()],
    );
    await world.sql(
      `INSERT INTO fulfillment.match_candidates
         (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now())`,
      [candidate, request, technicianId],
    );
    await world.sql(
      `INSERT INTO fulfillment.assignments
         (id, match_candidate_id, service_request_id, technician_id, assigned_at, ended_at, end_reason)
       VALUES ($1, $2, $3, $4, now() - interval '1 hour',
               CASE WHEN $5::text IS NULL THEN NULL ELSE now() END, $5::text)`,
      [id, candidate, request, technicianId, end === 'live' ? null : end],
    );
    return id;
  };

  const workOrder = async (technicianId: string, state: string): Promise<void> => {
    await world.sql(
      `INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id, state)
       VALUES ($1, $2, $3, $4)`,
      [randomUUID(), randomUUID(), technicianId, state],
    );
  };

  const report = (who: Person | undefined, contractorId: string) =>
    world.get(who, 'getContractorJobReport', `/contractors/${contractorId}/job-report`);

  /** Everything a request could have written: audit, outbox and idempotency rows. */
  const written = async (): Promise<string> =>
    JSON.stringify(
      await world.sql(
        `SELECT (SELECT count(*) FROM platform.audit_events)::text AS audit,
                (SELECT count(*) FROM platform.outbox_events)::text AS outbox,
                (SELECT count(*) FROM platform.idempotency_records)::text AS idempotency`,
      ),
    );

  beforeAll(async () => {
    api = await startIdentityApi();
    world = new SupplyWorld(a());
    await world.start();
    companyA = await world.company();
    companyB = await world.company();
    rowsA = [(await world.invite(companyA)).id, (await world.invite(companyA)).id];
    rowB = (await world.invite(companyB)).id;
    // A: two live, two completed, one cancelled; work orders closed, in progress, cancelled
    await assignment(rowsA[0] ?? '', 'live');
    await assignment(rowsA[1] ?? '', 'live');
    await assignment(rowsA[0] ?? '', 'WORK_COMPLETED');
    await assignment(rowsA[1] ?? '', 'WORK_COMPLETED');
    await assignment(rowsA[1] ?? '', 'REQUEST_CANCELLED');
    await workOrder(rowsA[0] ?? '', 'CLOSED');
    await workOrder(rowsA[1] ?? '', 'CLOSED');
    await workOrder(rowsA[1] ?? '', 'IN_PROGRESS');
    await workOrder(rowsA[0] ?? '', 'CANCELLED');
    // B's rows never move A's numbers
    await assignment(rowB, 'live');
    await assignment(rowB, 'STAFF_TAKEOVER');
    await workOrder(rowB, 'CLOSED');
    await workOrder(rowB, 'SCHEDULED');
    // a registered person holds the homeowner role (sign-up); `noRole` has it revoked
    homeowner = await world.user();
    noRole = await world.user();
    await world.sql(
      "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND role_id = (SELECT id FROM identity.roles WHERE key = 'homeowner')",
      [noRole.userId],
    );
    // a former administrator of A: the assignment revoked, then the membership ended
    removed = await world.member(companyA.id, 'contractor_admin');
    await world.sql(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_id = $2',
      [removed.userId, companyA.id],
    );
    await world.endMembership(companyA.id, removed.userId);
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    world.reset();
    a().jobReport.fail('supply', undefined);
    a().jobReport.fail('fulfillment', undefined);
    a().jobReport.fail('service', undefined);
  });

  test("A's administrator reads exactly A's counts and closed statuses, nothing more", async () => {
    const before = Date.now();
    const answer = await report(companyA.admin, companyA.id);
    expect(answer.status).toBe(200);
    expect(answer.data).toEqual({
      contractor_id: companyA.id,
      as_of: expect.any(String) as unknown,
      assignments: {
        live: 2,
        ended_by_reason: { ...ZERO_REASONS, WORK_COMPLETED: 2, REQUEST_CANCELLED: 1 },
      },
      work_orders: {
        by_state: { ...zeroStates(), CLOSED: 2, IN_PROGRESS: 1, CANCELLED: 1 },
      },
    });
    const asOf = Date.parse(answer.data.as_of as string);
    expect(asOf).toBeGreaterThanOrEqual(before - 1000);
    expect(asOf).toBeLessThanOrEqual(Date.now());
    // no identifier but the company's own, no name, homeowner, amount or per-technician figure
    const text = JSON.stringify(answer.data);
    for (const id of [...rowsA, rowB, homeowner.userId]) expect(text).not.toContain(id);
    expect(text).not.toMatch(/technician|name|amount|price|rate|rank|score|homeowner|postal/i);
  });

  test("B's administrator reads B's counts only", async () => {
    const answer = await report(companyB.admin, companyB.id);
    expect(answer.status).toBe(200);
    expect(answer.data.assignments).toEqual({
      live: 1,
      ended_by_reason: { ...ZERO_REASONS, STAFF_TAKEOVER: 1 },
    });
    expect(answer.data.work_orders).toEqual({
      by_state: { ...zeroStates(), CLOSED: 1, SCHEDULED: 1 },
    });
  });

  test('a company with no technician rows reads all zero', async () => {
    const empty = await world.company();
    const answer = await report(empty.admin, empty.id);
    expect(answer.status).toBe(200);
    expect(answer.data.assignments).toEqual({ live: 0, ended_by_reason: ZERO_REASONS });
    expect(answer.data.work_orders).toEqual({ by_state: zeroStates() });
  });

  test('every refused caller gets the one answer, and nothing is written (D-6)', async () => {
    const before = await written();
    const cases: readonly { label: string; who: Person | undefined; id: string }[] = [
      { label: 'a technician-role member of A', who: companyA.tech, id: companyA.id },
      { label: 'the administrator of B', who: companyB.admin, id: companyA.id },
      { label: 'a technician of B', who: companyB.tech, id: companyA.id },
      { label: 'a homeowner', who: homeowner, id: companyA.id },
      { label: 'a signed-in person with no role', who: noRole, id: companyA.id },
      {
        label: 'staff (platform_admin holds no job-report key)',
        who: world.reviewer,
        id: companyA.id,
      },
      { label: 'a removed administrator of A', who: removed, id: companyA.id },
      { label: "A's administrator on an unknown company", who: companyA.admin, id: randomUUID() },
    ];
    for (const attempt of cases) {
      const answer = await report(attempt.who, attempt.id);
      expect([answer.status, answer.code], attempt.label).toEqual([
        FORBIDDEN.status,
        FORBIDDEN.code,
      ]);
      expect(answer.body.data, attempt.label).toBeUndefined();
    }
    const anonymous = await report(undefined, companyA.id);
    expect([anonymous.status, anonymous.code]).toEqual([401, 'AUTH_REQUIRED']);
    const malformed = await report(companyA.admin, 'not-a-uuid');
    expect([malformed.status, malformed.code]).toEqual([400, 'SUPPLY_REQUEST_INVALID']);
    expect(await written()).toBe(before);
  });

  test('the key is seeded for contractor_admin only', async () => {
    expect(
      await world.sql(
        `SELECT r.key FROM identity.role_permissions rp
         JOIN identity.roles r ON r.id = rp.role_id
         JOIN identity.permissions p ON p.id = rp.permission_id
         WHERE p.key = 'contractor.job-report.read' ORDER BY r.key`,
      ),
    ).toEqual([{ key: 'contractor_admin' }]);
  });

  test('a failed owner read fails the request with no partial report (D-7)', async () => {
    for (const source of ['supply', 'fulfillment', 'service'] as const) {
      a().jobReport.fail(source, new Error(`${source} read failed`));
      const answer = await report(companyA.admin, companyA.id);
      expect(answer.status, source).toBe(500);
      expect(answer.body.data, source).toBeUndefined();
      a().jobReport.fail(source, undefined);
    }
    expect((await report(companyA.admin, companyA.id)).status).toBe(200);
  });
});
