import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { QueryParam } from '@fixora/platform-database';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-DIAG-012 over the real pipeline, PostgreSQL, the migrated seeds and the real Customer &
 * Identity `Authorizer`: `GET /api/v1/manage/ai-cost` answers a calendar month's recorded AI
 * provider cost beside the $50 monthly ceiling (OD-W2-12) to a platform administrator only, is a
 * plain read (no recent sign-in, no audit row) and refuses a malformed query. The homeowner and the
 * other callers are cells of the Diagnosis matrix (`diagnosis-matrix.integration.test.ts`).
 */
const PATH = '/api/v1/manage/ai-cost';

describe('FIX-DIAG-012: the AI cost route', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const sql = <T extends Record<string, unknown>>(
    text: string,
    params: readonly QueryParam[] = [],
  ) => a().admin.rows<T>(text, params);
  let admin!: Principal;
  let agent!: Principal;

  async function staffWith(role: string): Promise<Principal> {
    const user = await activeUser(a());
    await sql(
      `INSERT INTO identity.role_assignments (user_id, role_id, scope_type)
       SELECT $1, id, 'platform' FROM identity.roles WHERE key = $2 AND kind = 'staff' RETURNING id`,
      [user.userId, role],
    );
    return user.principal;
  }
  const call = (principal: Principal, query = '') =>
    a().call({ operationId: 'getAiCost', method: 'GET', path: `${PATH}${query}`, principal });
  const stored = (recordedAt: string, input: number, output: number, cost: number | null) =>
    sql(
      `INSERT INTO diagnosis.ai_provider_calls (id, input_units, output_units, cost_micro_usd, recorded_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [randomUUID(), input, output, cost, recordedAt],
    );
  const auditRows = async (): Promise<number> => {
    const [row] = await sql<{ n: string }>('SELECT count(*)::text AS n FROM platform.audit_events');
    return Number(row?.n ?? '0');
  };

  beforeAll(async () => {
    api = await startIdentityApi();
    a().authorizer.useReal();
    admin = await staffWith('platform_admin');
    agent = await staffWith('ops_agent');
    await stored('2031-07-01T00:00:00.000Z', 1000, 200, 4400);
    await stored('2031-07-31T23:59:59.999Z', 500, 100, 2200);
    await stored('2031-07-15T10:00:00.000Z', 7, 3, null);
    await stored('2031-08-01T00:00:00.000Z', 9, 9, 999);
  });
  afterAll(async () => {
    await api?.close();
  });

  test('a platform administrator reads a month: sums, the unpriced count and the ceiling, with no audit row', async () => {
    const before = await auditRows();
    const result = await call(admin, '?month=2031-07');
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.data).toEqual({
      month: '2031-07',
      period_start: '2031-07-01T00:00:00.000Z',
      period_end: '2031-08-01T00:00:00.000Z',
      currency: 'USD',
      calls: 3,
      unpriced_calls: 1,
      input_units: 1507,
      output_units: 303,
      unanswered_calls: 0,
      cost_micro_usd: 6600,
      label_reading_cost_micro_usd: 0,
      monthly_ceiling_micro_usd: 50_000_000,
    });
    expect(await auditRows()).toBe(before);
  });

  test('no month: the current month in UTC; a month with no call answers zeros', async () => {
    const current = await call(admin);
    expect(current.status).toBe(200);
    expect(current.data.month).toBe(new Date().toISOString().slice(0, 7));
    const empty = await call(admin, '?month=2030-01');
    expect(empty.data).toMatchObject({
      calls: 0,
      unpriced_calls: 0,
      input_units: 0,
      output_units: 0,
      cost_micro_usd: 0,
      monthly_ceiling_micro_usd: 50_000_000,
    });
  });

  test('a malformed month, a repeated month and an unknown parameter are refused', async () => {
    for (const query of [
      '?month=2031-13',
      '?month=2031-7',
      '?month=',
      '?month=2031-07-01',
      '?month=2031-07&month=2031-08',
      '?from=2031-07-01',
      '?month=2031-07&environment=production',
    ]) {
      const result = await call(admin, query);
      expect([result.status, result.code], query).toEqual([400, 'DIAGNOSIS_REQUEST_INVALID']);
    }
  });

  test('the operations agent holds no AI permission and no session is refused', async () => {
    const refused = await call(agent, '?month=2031-07');
    expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const anonymous = await fetch(`${a().base}${PATH}`);
    expect(anonymous.status).toBe(401);
  });
});
