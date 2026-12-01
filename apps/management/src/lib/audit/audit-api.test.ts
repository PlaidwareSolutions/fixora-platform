import { describe, expect, it } from 'vitest';

import { keyOf, ok, problem, setup } from '../test-api';
import { readAuditEvents, revealAuditEvent } from './audit-api';
import { NO_FILTER } from './rules';

/**
 * The audit calls through the real `@fixora/api-client` and session controller (FIX-MGMT-013 D-1,
 * D-4): the path, method, query and body the server would receive, and no key on either.
 */
const BASE = 'https://api.example.test/api/v1/manage';
const ACTOR = '70000000-0000-4000-8000-000000000001';
const ROW = '73000000-0000-4000-8000-000000000001';
const AFTER = '73000000-0000-4000-8000-000000000009';

describe('the audit calls (FIX-MGMT-013 D-1, D-4)', () => {
  it('sends the list with only the filters given, and no key', async () => {
    const { deps, seen } = await setup([
      ok({ audit_events: [], next_after: null }),
      ok({ audit_events: [], next_after: null }),
    ]);
    await readAuditEvents(deps, NO_FILTER, undefined);
    await readAuditEvents(
      deps,
      {
        area: 'policy_version',
        actorId: ACTOR,
        from: '2026-11-01T00:00:00.000Z',
        before: '2026-12-01T00:00:00.000Z',
      },
      AFTER,
    );
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['GET', `${BASE}/audit`, undefined],
      [
        'GET',
        `${BASE}/audit?resource_type=policy_version&actor_id=${ACTOR}&occurred_from=2026-11-01T00%3A00%3A00.000Z&occurred_before=2026-12-01T00%3A00%3A00.000Z&after=${AFTER}`,
        undefined,
      ],
    ]);
    expect(seen.map(keyOf)).toEqual([undefined, undefined]);
  });

  it('sends the reveal as a POST with the reason in the body, no key, the id in the path only', async () => {
    const { deps, seen } = await setup([
      ok({ audit_id: ROW, reason: 'r', before_summary: null, after_summary: { a: 1 } }),
    ]);
    const result = await revealAuditEvent(deps, ROW, 'Complaint review');
    expect(result).toMatchObject({ ok: true, data: { audit_id: ROW, after_summary: { a: 1 } } });
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${BASE}/audit/${ROW}/reveal`, { reason: 'Complaint review' }],
    ]);
    expect(seen.map(keyOf)).toEqual([undefined]);
    expect(seen[0]?.url).not.toContain('Complaint');
  });

  it('a reveal refused for a fresh sign-in goes to the step-up and is never renewed and resent', async () => {
    const { deps, seen } = await setup([problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED')]);
    const result = await revealAuditEvent(deps, ROW, 'Complaint review');
    expect(result).toMatchObject({ ok: false, refusal: { effect: 'step_up' } });
    expect(seen).toHaveLength(1);
  });
});
