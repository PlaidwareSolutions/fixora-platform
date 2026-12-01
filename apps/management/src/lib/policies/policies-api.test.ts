import { describe, expect, it } from 'vitest';

import { keyOf, ok, problem, setup } from '../test-api';
import {
  createVersion,
  readDecision,
  readPolicies,
  readVersion,
  readVersions,
} from './policies-api';

/**
 * The policy calls through the real `@fixora/api-client` and the real session controller
 * (FIX-MGMT-004 D-3): the path, method, body and `Idempotency-Key` the server would receive.
 */
const BASE = 'https://api.example.test/api/v1/manage';
const VERSION = '60000000-0000-4000-8000-000000000001';
const DECISION = '70000000-0000-4000-8000-000000000001';
const NAME = 'trust-risk.deletion-veto-window';

const created = {
  policy_version_id: VERSION,
  policy_name: NAME,
  policy_version: 'v2',
  state: 'DRAFT',
  version: 1,
  effective_from: null,
  effective_to: null,
};

describe('the policy calls (FIX-MGMT-004 D-3)', () => {
  it('reads with GETs and no key', async () => {
    const { deps, seen } = await setup([
      ok({ policies: [] }),
      ok({ policy_name: NAME, versions: [] }),
      ok({}),
      ok({}),
    ]);
    await readPolicies(deps);
    await readVersions(deps, NAME);
    await readVersion(deps, VERSION);
    await readDecision(deps, DECISION);
    expect(seen.map((s) => [s.method, s.url])).toEqual([
      ['GET', `${BASE}/policies`],
      ['GET', `${BASE}/policies/${NAME}/versions`],
      ['GET', `${BASE}/policy-versions/${VERSION}`],
      ['GET', `${BASE}/policy-decisions/${DECISION}`],
    ]);
    for (const s of seen) expect(keyOf(s)).toBeUndefined();
  });

  it('creates a draft with the contract fields only, the window only when set, and a key', async () => {
    const { deps, seen } = await setup([ok(created, 201), ok(created, 201)]);
    await createVersion(deps, NAME, {
      scope: {},
      values: { vetoWindowHours: 24 },
      effectiveFrom: null,
      effectiveTo: null,
    });
    await createVersion(deps, NAME, {
      scope: { country: 'US' },
      values: { vetoWindowHours: { kind: 'unresolved', decision: 'FD-09' } },
      effectiveFrom: '2027-01-01T00:00:00.000Z',
      effectiveTo: '2027-02-01T00:00:00.000Z',
    });
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${BASE}/policies/${NAME}/versions`, { scope: {}, values: { vetoWindowHours: 24 } }],
      [
        'POST',
        `${BASE}/policies/${NAME}/versions`,
        {
          scope: { country: 'US' },
          values: { vetoWindowHours: { kind: 'unresolved', decision: 'FD-09' } },
          effective_from: '2027-01-01T00:00:00.000Z',
          effective_to: '2027-02-01T00:00:00.000Z',
        },
      ],
    ]);
    for (const s of seen) expect(keyOf(s)).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyOf(seen[0])).not.toBe(keyOf(seen[1]));
  });

  it('a second identical draft after a success gets a new key, not the first one replayed', async () => {
    const { deps, seen } = await setup([ok(created, 201), ok(created, 201)]);
    const version = { scope: {}, values: { limit: 1 }, effectiveFrom: null, effectiveTo: null };
    await createVersion(deps, NAME, version);
    await createVersion(deps, NAME, version);
    expect(seen[0]?.body).toEqual(seen[1]?.body);
    expect(keyOf(seen[0])).not.toBe(keyOf(seen[1]));
  });

  it('a refused body keeps its key for a retry of the same body; a changed body gets a new one', async () => {
    const { deps, seen } = await setup([
      problem(400, 'RISK_REQUEST_INVALID', { fields: ['values'] }),
      problem(400, 'RISK_REQUEST_INVALID', { fields: ['values'] }),
      ok(created, 201),
    ]);
    const version = { scope: {}, values: { limit: 1 }, effectiveFrom: null, effectiveTo: null };
    const first = await createVersion(deps, NAME, version);
    expect(first).toMatchObject({
      ok: false,
      refusal: { id: 'request_invalid', fields: ['values'] },
    });
    await createVersion(deps, NAME, version);
    await createVersion(deps, NAME, { ...version, values: { limit: 2 } });
    const [a, b, c] = seen.map(keyOf);
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });
});
