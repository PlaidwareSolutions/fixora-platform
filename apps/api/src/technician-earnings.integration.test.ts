import { randomUUID } from 'node:crypto';

import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './composition/commerce.js';
import { type IdentityApi, sessionAs, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/** Masks UUIDs so a word check over a JSON body never matches random hex ("fee" is valid hex). */
const withoutIds = (json: string): string =>
  json.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>');

/**
 * FIX-TECH-013 (plan D-3 to D-8; section 3) over the real HTTP pipeline, the real PostgreSQL with
 * the migrated seeds, the real Customer & Identity `Authorizer` and the real Supply and Service
 * Execution reads composed as the bootstrap composes them. The technician sees the jobs their own
 * ACTIVE technician row in the path's company completed, and nothing of a colleague's, another
 * company's or a suspended row's. This suite creates no payout, so every job lists no
 * payout; the statuses of seeded payouts are proved in Commerce's `earnings.integration.test.ts`.
 * `payout-reads.integration.test.ts` asks both reads about a payout the system created.
 */
describe('FIX-TECH-013: GET /api/v1/technician/contractors/{contractorId}/earnings', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;
  let other: Company;
  let colleague: Person;
  let suspended: Person;
  let myRow = '';
  let colleagueRow = '';

  const sql = <R extends Record<string, unknown>>(text: string, params: readonly string[] = []) =>
    world.sql<R>(text, params);

  async function technicianRow(
    person: Person,
    contractorId: string,
    status: 'ACTIVE' | 'SUSPENDED',
  ): Promise<string> {
    const id = randomUUID();
    await sql(
      'INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, $4)',
      [id, contractorId, person.userId, status],
    );
    return id;
  }

  /** A work order of the technician row, completed by it `minutes` ago. */
  async function completedBy(technicianId: string, minutes: number): Promise<string> {
    const [row] = await sql<{ id: string }>(
      'INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id) VALUES ($1, $2, $3) RETURNING id',
      [randomUUID(), randomUUID(), technicianId],
    );
    const id = row?.id ?? '';
    await sql(
      `INSERT INTO service.technician_completions (work_order_id, completed_by_technician_id, completed_at)
       VALUES ($1, $2, now() - make_interval(mins => $3::int))`,
      [id, technicianId, String(minutes)],
    );
    return id;
  }

  const earnings = (who: Person | undefined, contractorId: string) =>
    a().call({
      operationId: 'getMyEarnings',
      method: 'GET',
      path: `/api/v1/technician/contractors/${contractorId}/earnings`,
      ...(who === undefined ? {} : { principal: who.principal }),
    });

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies(COMMERCE_POLICY_DEFINITIONS),
      commerce: {},
      sessions: {
        'too-old': {
          authenticatedAt: new Date(Date.now() - 60_000).toISOString(),
          factors: ['email_code'],
          emailVerified: true,
          sessionStartedAt: new Date(Date.now() - 13 * 3_600_000).toISOString(),
        },
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    other = await world.company();
    colleague = await world.member(company.id, 'technician');
    suspended = await world.member(company.id, 'technician');
    myRow = await technicianRow(company.tech, company.id, 'ACTIVE');
    colleagueRow = await technicianRow(colleague, company.id, 'ACTIVE');
    await technicianRow(suspended, company.id, 'SUSPENDED');
    // the same person is also an active technician of the other company, with its own job there
    await world.enroll(company.tech, other.id, 'technician');
    await completedBy(await technicianRow(company.tech, other.id, 'ACTIVE'), 1);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  test("my completed jobs in this company only, newest first, each with no payout recorded; never a colleague's", async () => {
    const older = await completedBy(myRow, 30);
    const newer = await completedBy(myRow, 10);
    await completedBy(colleagueRow, 5);
    // a work order of mine that is not completed is not listed
    await sql(
      'INSERT INTO service.work_orders (service_request_id, assignment_id, technician_id) VALUES ($1, $2, $3)',
      [randomUUID(), randomUUID(), myRow],
    );
    const got = await earnings(company.tech, company.id);
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    const data = got.data as {
      contractor_id: string;
      has_more: boolean;
      jobs: { work_order_id: string; payouts: unknown[] }[];
    };
    expect(data.contractor_id).toBe(company.id);
    expect(data.has_more).toBe(false);
    expect(data.jobs.map((j) => j.work_order_id)).toEqual([newer, older]);
    expect(data.jobs.every((j) => j.payouts.length === 0)).toBe(true);
    // status only, never an amount (OD-W6-20 A)
    expect(withoutIds(JSON.stringify(got.data))).not.toMatch(
      /amount|minor|currency|fee|share|payee|payment/i,
    );
    expect(got.headers.get('cache-control')).toBe('no-store');
  });

  test("the same person reads the other company's jobs only under that company's path", async () => {
    const got = await earnings(company.tech, other.id);
    expect(got.status).toBe(200);
    const jobs = (got.data as { jobs: unknown[] }).jobs;
    expect(jobs).toHaveLength(1);
  });

  test('refused alike: a company I do not work for, an unknown company, a suspended technician, a non-technician of the company', async () => {
    const third = await world.company();
    const answers = [
      await earnings(colleague, other.id),
      await earnings(company.tech, randomUUID()),
      await earnings(suspended, company.id),
      await earnings(company.admin, company.id),
      await earnings(world.reviewer, company.id),
      await earnings(company.tech, third.id),
    ];
    for (const got of answers) {
      expect(got.status, JSON.stringify(got.body)).toBe(403);
      expect(got.code).toBe('AUTH_FORBIDDEN');
    }
    // byte for byte one answer (no existence or membership oracle)
    const shape = (got: (typeof answers)[number]) =>
      JSON.stringify([
        got.status,
        (got.body as { error?: { code?: string; message?: string } }).error?.code,
        (got.body as { error?: { message?: string } }).error?.message,
      ]);
    expect(new Set(answers.map(shape)).size).toBe(1);
  });

  test('anonymous is 401; a technician session older than 12 hours is refused (ADR-0014)', async () => {
    expect((await earnings(undefined, company.id)).status).toBe(401);
    const old = await earnings(
      { ...company.tech, principal: sessionAs(company.tech.principal, 'too-old') },
      company.id,
    );
    expect(old.status).toBe(401);
    expect(old.code).toBe('AUTH_SESSION_TOO_OLD');
  });

  test('a path id that is not a uuid is a 400 before anything is read', async () => {
    const got = await earnings(company.tech, 'not-a-uuid');
    expect(got.status).toBe(400);
  });
});
