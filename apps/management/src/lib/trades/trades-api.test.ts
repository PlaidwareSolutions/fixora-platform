import { describe, expect, it } from 'vitest';

import { json, keyOf, ok, problem, setup } from '../test-api';
import { createSkill, createTrade, readTrades, retireSkill, retireTrade } from './trades-api';

/**
 * The trade calls through the real `@fixora/api-client` and the real session controller
 * (FIX-MGMT-003 D-2): the path, method, body and `Idempotency-Key` the server would receive, and
 * what a power-action refusal does.
 */
const TRADE = '40000000-0000-4000-8000-000000000001';
const SKILL = '50000000-0000-4000-8000-000000000001';
const BASE = 'https://api.example.test/api/v1/manage';

const trade = { id: TRADE, trade_code: 'PLUMBING', retired_at: null };
const skill = {
  id: SKILL,
  trade_id: TRADE,
  trade_code: 'PLUMBING',
  skill_code: 'LEAK_REPAIR',
  retired_at: null,
};

describe('the trade calls (FIX-MGMT-003 D-2)', () => {
  it('reads the trades with a GET and no key', async () => {
    const { deps, seen } = await setup([ok({ trades: [] })]);
    expect(await readTrades(deps)).toEqual({ ok: true, data: { trades: [] }, replayed: false });
    expect(seen.map((s) => [s.method, s.url])).toEqual([['GET', `${BASE}/trades`]]);
    expect(keyOf(seen[0])).toBeUndefined();
  });

  it('every command goes to its route with the contract fields only and a key', async () => {
    const { deps, seen } = await setup([ok(trade, 201), ok(skill, 201), ok(trade), ok(skill)]);
    await createTrade(deps, 'PLUMBING');
    await createSkill(deps, TRADE, 'LEAK_REPAIR');
    await retireTrade(deps, TRADE, 'MISTYPED');
    await retireSkill(deps, SKILL, 'MISTYPED');
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${BASE}/trades`, { trade_code: 'PLUMBING' }],
      ['POST', `${BASE}/trades/${TRADE}/skills`, { skill_code: 'LEAK_REPAIR' }],
      ['POST', `${BASE}/trades/${TRADE}/retire`, { reason_code: 'MISTYPED' }],
      ['POST', `${BASE}/skills/${SKILL}/retire`, { reason_code: 'MISTYPED' }],
    ]);
    for (const s of seen) expect(keyOf(s), s.url).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a code that exists is one request, a refusal that reads again, never resent', async () => {
    const { deps, seen } = await setup([problem(409, 'SUPPLY_WRITE_CONFLICT')]);
    expect(await createTrade(deps, 'PLUMBING')).toMatchObject({
      ok: false,
      refusal: { id: 'code_exists', effect: 'refetch' },
    });
    expect(seen).toHaveLength(1);
  });

  it('a power action without a recent sign-in is refused once (no renewal, no resend) and the same body keeps its key (the sign-in itself: browser AC-3)', async () => {
    const { deps, seen } = await setup([
      problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED'),
      ok(trade, 201),
    ]);
    const first = await createTrade(deps, 'PLUMBING');
    expect(first).toMatchObject({
      ok: false,
      refusal: { id: 'recent_sign_in', effect: 'step_up' },
    });
    // one request: the session controller did not renew and resend on this refusal
    expect(seen).toHaveLength(1);
    const second = await createTrade(deps, 'PLUMBING');
    expect(second.ok).toBe(true);
    expect(seen).toHaveLength(2);
    expect(keyOf(seen[0])).toBe(keyOf(seen[1]));
  });

  it('a 503 is retried by the runner with the same key, so the trade is created once', async () => {
    const { deps, seen } = await setup([
      json(503, {
        error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
      }),
      ok(trade, 201),
    ]);
    expect((await createTrade(deps, 'PLUMBING')).ok).toBe(true);
    expect(seen).toHaveLength(2);
    expect(keyOf(seen[0])).toBe(keyOf(seen[1]));
  });

  it('an edited code gets a new key; each trade and skill has its own', async () => {
    const { deps, seen } = await setup([
      problem(400, 'SUPPLY_REQUEST_INVALID'),
      problem(400, 'SUPPLY_REQUEST_INVALID'),
      problem(400, 'SUPPLY_REQUEST_INVALID'),
      problem(400, 'SUPPLY_REQUEST_INVALID'),
    ]);
    await createTrade(deps, 'PLUMBIN');
    await createTrade(deps, 'PLUMBING');
    await retireSkill(deps, SKILL, 'MISTYPED');
    await retireSkill(deps, '50000000-0000-4000-8000-000000000002', 'MISTYPED');
    const [a, b, c, d] = seen.map(keyOf);
    expect(a).not.toBe(b);
    expect(c).not.toBe(d);
  });
});
