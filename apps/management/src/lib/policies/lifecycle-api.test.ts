import { describe, expect, it } from 'vitest';

import { keyOf, ok, problem, setup } from '../test-api';
import {
  activateVersion,
  approveVersion,
  previewPolicy,
  retireVersion,
  validateVersion,
} from './lifecycle-api';

/**
 * The lifecycle calls through the real `@fixora/api-client` and session controller (FIX-MGMT-005
 * D-2): the path, method, body and `Idempotency-Key` the server would receive.
 */
const BASE = 'https://api.example.test/api/v1/manage';
const ID = '60000000-0000-4000-8000-000000000002';
const NAME = 'trust-risk.deletion-veto-window';
const answer = {
  policy_version_id: ID,
  policy_name: NAME,
  policy_version: 'v2',
  state: 'VALIDATED',
  version: 2,
  effective_from: null,
  effective_to: null,
};

describe('the lifecycle calls (FIX-MGMT-005 D-2)', () => {
  it('sends each step at the version read, with a reason where the route takes one, and a key', async () => {
    const { deps, seen } = await setup([
      ok(answer),
      ok({ ...answer, state: 'APPROVED' }),
      ok({ ...answer, state: 'ACTIVE' }),
      ok({ ...answer, state: 'RETIRED', operation: 'retire' }),
    ]);
    await validateVersion(deps, ID, 1);
    await approveVersion(deps, ID, 2, 'Reviewed');
    await activateVersion(deps, ID, 3, 'Go live');
    await retireVersion(deps, ID, 4, 'Replaced');
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${BASE}/policy-versions/${ID}/validate`, { expected_version: 1 }],
      [
        'POST',
        `${BASE}/policy-versions/${ID}/approve`,
        { expected_version: 2, reason: 'Reviewed' },
      ],
      [
        'POST',
        `${BASE}/policy-versions/${ID}/activate`,
        { expected_version: 3, reason: 'Go live' },
      ],
      ['POST', `${BASE}/policy-versions/${ID}/retire`, { expected_version: 4, reason: 'Replaced' }],
    ]);
    const keys = seen.map(keyOf);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(keys).size).toBe(4);
  });

  it('a step refused for a fresh sign-in is sent again with the same key and body', async () => {
    const { deps, seen } = await setup([
      problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED'),
      ok({ ...answer, state: 'APPROVED' }),
    ]);
    const first = await approveVersion(deps, ID, 2, 'Reviewed');
    expect(first.ok).toBe(false);
    await approveVersion(deps, ID, 2, 'Reviewed');
    expect(keyOf(seen[1])).toBe(keyOf(seen[0]));
  });

  it('the preview is a POST with no key; nothing is recorded', async () => {
    const { deps, seen } = await setup([
      ok({ policy_name: NAME, policy_version: 'v1', outcome: 'allow', reason_codes: [] }),
    ]);
    const body = { subject_type: 'property', subject_id: 'p-1', scope: {}, context: {} };
    const result = await previewPolicy(deps, NAME, body);
    expect(result.ok).toBe(true);
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${BASE}/policies/${NAME}/preview`, body],
    ]);
    expect(keyOf(seen[0])).toBeUndefined();
  });
});
