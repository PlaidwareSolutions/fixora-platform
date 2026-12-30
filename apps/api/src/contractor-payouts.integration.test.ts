import { randomUUID } from 'node:crypto';

import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { COMMERCE_POLICY_DEFINITIONS } from './composition/commerce.js';
import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-CON-010 (plan D-2 to D-6; section 3) over the real HTTP pipeline, the real PostgreSQL with the
 * migrated seeds (migration 0126) and the real Customer & Identity `Authorizer`. The company's
 * administrator reads the company's payouts; a technician of the company, another company's
 * administrator, an unknown company, a person with no role and staff are refused alike. This suite
 * creates no payout, so the list is empty; amounts and every state of seeded payouts,
 * and the payee filter, are proved in Commerce's `contractor-payouts.integration.test.ts`.
 * `payout-reads.integration.test.ts` asks both reads about a payout the system created.
 */
describe('FIX-CON-010: GET /api/v1/contractors/{contractorId}/payouts', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;
  let other: Company;

  const payouts = (who: Person | undefined, contractorId: string) =>
    a().call({
      operationId: 'listContractorPayoutsV2',
      method: 'GET',
      path: `/api/v1/contractors/${contractorId}/payouts/v2`,
      ...(who === undefined ? {} : { principal: who.principal }),
    });

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies(COMMERCE_POLICY_DEFINITIONS),
      commerce: {},
    });
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    other = await world.company();
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  test("the company's administrator reads the company's payouts: none recorded yet (G-COM-002-6)", async () => {
    const got = await payouts(company.admin, company.id);
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    const data = got.data as {
      contractor_id: string;
      has_more: boolean;
      payouts: unknown[];
      unfinished_jobs: unknown[];
    };
    expect(Object.keys(data).sort()).toEqual([
      'as_of',
      'contractor_id',
      'has_more',
      'pay_waiting',
      'payouts',
      'unfinished_jobs',
    ]);
    // FIX-COM-005 box 4: a finished job with no payout yet is told apart from "no payouts"
    expect(data.unfinished_jobs).toEqual([]);
    expect(data.contractor_id).toBe(company.id);
    expect(data.has_more).toBe(false);
    expect(data.payouts).toEqual([]);
    expect(got.headers.get('cache-control')).toBe('no-store');
  });

  test("refused alike: a technician of the company, another company's administrator, an unknown company, no role, staff", async () => {
    const answers = [
      await payouts(company.tech, company.id),
      await payouts(other.admin, company.id),
      await payouts(company.admin, other.id),
      await payouts(company.admin, randomUUID()),
      await payouts(await world.user(), company.id),
      await payouts(world.reviewer, company.id),
    ];
    for (const got of answers) {
      expect(got.status, JSON.stringify(got.body)).toBe(403);
      expect(got.code).toBe('AUTH_FORBIDDEN');
    }
    // byte for byte one answer (no existence or membership oracle)
    const shape = (got: (typeof answers)[number]) =>
      JSON.stringify([
        got.status,
        (got.body as { error?: { code?: string } }).error?.code,
        (got.body as { error?: { message?: string } }).error?.message,
      ]);
    expect(new Set(answers.map(shape)).size).toBe(1);
  });

  test('anonymous is 401; a path id that is not a uuid is a 400', async () => {
    expect((await payouts(undefined, company.id)).status).toBe(401);
    expect((await payouts(company.admin, 'not-a-uuid')).status).toBe(400);
  });
});
