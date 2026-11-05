import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type CallInput,
  type CallResult,
  type IdentityApi,
  type Principal,
  startIdentityApi,
} from './test-support/identity-api.js';
import {
  PATHS,
  PLACEHOLDER_MARKET,
  REASON,
  RISK_KEYS,
  TEXAS,
  adminUser,
  auditRows,
  counts,
  fixturePolicies,
  placeHold,
  walk,
} from './test-support/risk-api.js';

/**
 * FIX-RISK-005 plan 1.5, H-6 and H-7: the criteria that were "partly met until FIX-ID-005" re-run
 * with the real Customer & Identity `Authorizer` and the real facade query `isSoleActivePlatformHolder`
 * (no fake authoriser, no sole-holder double). Two users are assigned the `platform_admin` role
 * (found by the permission it holds, never by role key, R10); a third holds a real `market`-scoped
 * assignment of a fixture role linked to all ten Trust & Risk keys (R9: a market role grants no
 * platform permission); a fourth is the homeowner every registration creates; a fifth stands for an
 * identity whose provider asserts `platform_admin` (R1: claims are never read). AC-01 to AC-05
 * (matrix), AC-15 (the keys exist and the real authoriser resolves them), AC-18 (sole holder).
 */

async function platformRoleFor(api: IdentityApi): Promise<string> {
  const [role] = await api.admin.rows<{ id: string }>(
    "SELECT r.id FROM identity.roles r JOIN identity.role_permissions rp ON rp.role_id = r.id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key = 'policy-version.approve' AND r.kind = 'staff' AND r.scope_type = 'platform'",
  );
  if (role === undefined) throw new Error('no platform role holds policy-version.approve');
  return role.id;
}

async function assignPlatform(api: IdentityApi, userId: string): Promise<void> {
  await api.admin.rows(
    "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id",
    [userId, await platformRoleFor(api)],
  );
}

/** A fixture `market`-scoped staff role linked to all ten keys, assigned for the seeded market. */
async function assignMarketOnly(api: IdentityApi, userId: string): Promise<void> {
  await api.admin.rows(
    "INSERT INTO identity.roles (key, kind, scope_type) VALUES ('risk005_market_fixture', 'staff', 'market') ON CONFLICT (key) DO NOTHING RETURNING id",
  );
  const [role] = await api.admin.rows<{ id: string }>(
    "SELECT id FROM identity.roles WHERE key = 'risk005_market_fixture'",
  );
  if (role === undefined) throw new Error('no market fixture role');
  await api.admin.rows(
    'INSERT INTO identity.role_permissions (role_id, permission_id) SELECT $1, id FROM identity.permissions WHERE key = ANY($2::text[]) ON CONFLICT DO NOTHING RETURNING role_id',
    [role.id, RISK_KEYS],
  );
  await api.admin.rows(
    "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) VALUES ($1, $2, 'market', $3) RETURNING id",
    [userId, role.id, PLACEHOLDER_MARKET],
  );
}

/** Ends every active platform assignment, so the next holder is the only one (a clean slate). */
async function endPlatformAssignments(api: IdentityApi): Promise<void> {
  await api.admin.rows(
    "UPDATE identity.role_assignments SET revoked_at = now() WHERE revoked_at IS NULL AND scope_type = 'platform' RETURNING id",
  );
}

const HIDDEN: Readonly<Record<string, string>> = {
  releaseRetentionHold: 'RETENTION_HOLD_NOT_FOUND',
  getPolicyDecision: 'POLICY_DECISION_NOT_FOUND',
};

describe('FIX-RISK-005 authorization matrix with the real Authorizer (AC-01 to AC-05, AC-15)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const { policies, declared } = fixturePolicies(2);
  const [policy, other] = policies;
  if (policy === undefined || other === undefined) throw new Error('no fixture policy');
  let admin: Principal;
  let second: Principal;
  let homeowner: Principal;
  let marketOnly: Principal;
  let claimsOnly: Principal;
  let versionId = '';
  let draftVersion = 0;
  let holdId = '';
  const subjectId = randomUUID();

  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal?: Principal,
    body?: unknown,
  ): CallInput => ({
    operationId,
    method,
    path,
    ...(principal === undefined ? {} : { principal }),
    ...(body === undefined ? {} : { body }),
  });
  const routes = (principal?: Principal): { id: string; hidden: boolean; input: CallInput }[] => [
    {
      id: 'listPolicies',
      hidden: false,
      input: call('listPolicies', 'GET', '/api/v1/manage/policies', principal),
    },
    {
      id: 'createPolicyVersion',
      hidden: false,
      input: call('createPolicyVersion', 'POST', PATHS.create(other.name), principal, {
        scope: TEXAS,
        values: { limit: 1 },
      }),
    },
    {
      id: 'getPolicyVersion',
      hidden: false,
      input: call('getPolicyVersion', 'GET', PATHS.version(versionId), principal),
    },
    ...(['validate', 'approve', 'activate', 'retire'] as const).map((step) => ({
      id: `${step}PolicyVersion`,
      hidden: false,
      input: call(
        `${step}PolicyVersion`,
        'POST',
        PATHS.transition(versionId, step),
        principal,
        step === 'validate'
          ? { expected_version: draftVersion }
          : { expected_version: draftVersion, reason: REASON },
      ),
    })),
    {
      id: 'getPolicyDecision',
      hidden: true,
      input: call('getPolicyDecision', 'GET', PATHS.decision(randomUUID()), principal),
    },
    {
      id: 'placeRetentionHold',
      hidden: false,
      input: call('placeRetentionHold', 'POST', PATHS.holds, principal, {
        subject_type: 'property',
        subject_id: randomUUID(),
        kind: 'claim',
        reason: 'Claim opened',
      }),
    },
    {
      id: 'releaseRetentionHold',
      hidden: true,
      input: call('releaseRetentionHold', 'POST', PATHS.release(holdId), principal, {
        expected_version: 1,
        reason: 'Matter closed',
      }),
    },
    {
      id: 'getRetentionHolds',
      hidden: false,
      input: call(
        'getRetentionHolds',
        'GET',
        `${PATHS.holds}?subject_type=property&subject_id=${subjectId}`,
        principal,
      ),
    },
    {
      id: 'listRiskQueue',
      hidden: false,
      input: call('listRiskQueue', 'GET', '/api/v1/manage/risk-findings', principal),
    },
  ];

  async function refusedWithNothingWritten(
    input: CallInput,
    expected: readonly [number, string],
  ): Promise<CallResult> {
    const before = await counts(a());
    const result = await a().call(input);
    expect([result.status, result.code], input.operationId).toEqual(expected);
    expect(await counts(a()), input.operationId).toEqual(before);
    return result;
  }

  beforeAll(async () => {
    api = await startIdentityApi({ declared, environment: 'staging' });
    const first = await adminUser(a());
    const secondAdmin = await adminUser(a());
    admin = first.principal;
    second = secondAdmin.principal;
    homeowner = (await adminUser(a())).principal;
    const marketUser = await adminUser(a());
    marketOnly = marketUser.principal;
    claimsOnly = (await adminUser(a())).principal;
    await assignPlatform(a(), first.userId);
    await assignPlatform(a(), secondAdmin.userId);
    await assignMarketOnly(a(), marketUser.userId);
    a().authorizer.useReal();
    expect(a().authorizer.real).toBe(true);
    await walk(a(), admin, second, policy.name);
    const draft = await walk(a(), admin, second, other.name, { until: 'DRAFT' });
    versionId = draft.policy_version_id as string;
    draftVersion = draft.version as number;
    holdId = (await placeHold(a(), admin, { type: 'property', id: subjectId })).data
      .hold_id as string;
  });

  afterAll(async () => {
    await api?.close();
  });

  test('AC-01: anonymous is 401 on every route; nothing is written', async () => {
    for (const route of routes()) {
      await refusedWithNothingWritten(route.input, [401, 'AUTH_REQUIRED']);
    }
  });

  test('AC-01, AC-02, AC-03: a homeowner and a market-only assignment are refused on every route (403, 404 on the hidden two); nothing is written', async () => {
    for (const principal of [homeowner, marketOnly]) {
      for (const route of routes(principal)) {
        await refusedWithNothingWritten(
          route.input,
          route.hidden ? [404, HIDDEN[route.id] ?? ''] : [403, 'AUTH_FORBIDDEN'],
        );
      }
    }
  });

  test('AC-05: an identity whose provider asserts platform_admin, with no grant here, is refused on every route', async () => {
    for (const route of routes(claimsOnly)) {
      const before = await counts(a());
      const result = await a().call(route.input);
      expect(result.status, route.id).toBe(route.hidden ? 404 : 403);
      expect(await counts(a()), route.id).toEqual(before);
    }
  });

  test('AC-02: a hidden decision or hold answers a refused caller exactly the body of an unknown id', async () => {
    const unknownHold = await a().call(
      call('releaseRetentionHold', 'POST', PATHS.release(randomUUID()), homeowner, {
        expected_version: 1,
        reason: 'Matter closed',
      }),
    );
    const hiddenHold = await a().call(
      call('releaseRetentionHold', 'POST', PATHS.release(holdId), homeowner, {
        expected_version: 1,
        reason: 'Matter closed',
      }),
    );
    expect(hiddenHold.status).toBe(404);
    expect(unknownHold.status).toBe(404);
    const strip = (body: Record<string, unknown>): unknown => {
      const error = { ...(body.error as Record<string, unknown>) };
      delete error.request_id;
      delete error.correlation_id;
      return error;
    };
    expect(strip(hiddenHold.body)).toEqual(strip(unknownHold.body));
    const decision = await a().call(
      call('getPolicyDecision', 'GET', PATHS.decision(randomUUID()), homeowner),
    );
    expect(decision.status).toBe(404);
  });

  test('AC-03: a platform_admin assignment holds every route (the real Authorizer resolves all twelve keys, AC-15)', async () => {
    for (const route of routes(admin)) {
      if (route.id === 'approvePolicyVersion') continue; // the creator may not approve (AC-04)
      const result = await a().call(route.input);
      expect([401, 403], route.id).not.toContain(result.status);
      expect(['AUTH_FORBIDDEN', 'AUTH_REQUIRED'], route.id).not.toContain(result.code);
    }
    // the decision read, hidden from a refused caller, answers an administrator
    const unknown = await a().call(
      call('getPolicyDecision', 'GET', PATHS.decision(randomUUID()), admin),
    );
    expect(unknown.status).toBe(404);
    expect(unknown.code).toBe('POLICY_DECISION_NOT_FOUND');
  });

  test('AC-04: in staging the creator is refused approval, whatever they hold; a second administrator approves and the audit row has no self-approval mark', async () => {
    const created = await walk(a(), admin, second, policies[0]?.name ?? policy.name, {
      until: 'VALIDATED',
    });
    const id = created.policy_version_id as string;
    const before = await counts(a());
    const refused = await a().call(
      call('approvePolicyVersion', 'POST', PATHS.transition(id, 'approve'), admin, {
        expected_version: created.version,
        reason: REASON,
      }),
    );
    expect([refused.status, refused.code]).toEqual([409, 'POLICY_APPROVAL_SEPARATION_REQUIRED']);
    expect(await counts(a())).toEqual(before);
    const approved = await a().call(
      call('approvePolicyVersion', 'POST', PATHS.transition(id, 'approve'), second, {
        expected_version: created.version,
        reason: REASON,
      }),
    );
    expect(approved.status).toBe(200);
    const row = (await auditRows(a(), id)).find(
      (entry) => entry.action === 'policy-version.approve',
    );
    expect(row?.after_summary).not.toHaveProperty('selfApproval');
  });
});

describe('FIX-RISK-005 development self-approval with the real facade query (AC-18)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const { policies, declared } = fixturePolicies(4);
  const name = (index: number): string => {
    const found = policies[index];
    if (found === undefined) throw new Error('no fixture policy');
    return found.name;
  };
  let sole: Principal;
  let soleId = '';
  let colleague: Principal;
  let colleagueId = '';

  async function validated(index: number): Promise<{ id: string; version: number }> {
    const data = await walk(a(), sole, sole, name(index), { until: 'VALIDATED' });
    return { id: data.policy_version_id as string, version: data.version as number };
  }
  const approve = (id: string, version: number, principal: Principal, reason?: string) =>
    a().call({
      operationId: 'approvePolicyVersion',
      method: 'POST',
      path: PATHS.transition(id, 'approve'),
      principal,
      body:
        reason === undefined
          ? { expected_version: version }
          : { expected_version: version, reason },
    });

  beforeAll(async () => {
    api = await startIdentityApi({ declared, environment: 'development' });
    const first = await adminUser(a());
    const other = await adminUser(a());
    sole = first.principal;
    soleId = first.userId;
    colleague = other.principal;
    colleagueId = other.userId;
    // a clean slate: only this user holds the approval permission through a platform assignment
    await endPlatformAssignments(a());
    await assignPlatform(a(), soleId);
    a().authorizer.useReal();
    a().soleHolder.real();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('AC-18: the only ACTIVE holder approves their own version with a reason; the audit row marks it', async () => {
    const { id, version } = await validated(0);
    const approved = await approve(id, version, sole, REASON);
    expect([approved.status, approved.data.state]).toEqual([200, 'APPROVED']);
    expect(a().soleHolder.reads.at(-1)).toEqual({
      userId: soleId,
      permissionKey: 'policy-version.approve',
    });
    const row = (await auditRows(a(), id)).find(
      (entry) => entry.action === 'policy-version.approve',
    );
    expect(row?.after_summary).toMatchObject({ selfApproval: true, state: 'APPROVED' });
    expect(row?.actor_id).toBe(soleId);
  });

  test('AC-18: without a reason the self-approval is RISK_TRANSITION_REASON_REQUIRED; nothing is written', async () => {
    const { id, version } = await validated(1);
    const before = await counts(a());
    const refused = await approve(id, version, sole);
    expect([refused.status, refused.code]).toEqual([400, 'RISK_TRANSITION_REASON_REQUIRED']);
    expect(await counts(a())).toEqual(before);
  });

  test('AC-18: once a second ACTIVE holder exists the self-approval is refused; the second approves without the mark', async () => {
    await assignPlatform(a(), colleagueId);
    const { id, version } = await validated(2);
    const before = await counts(a());
    const refused = await approve(id, version, sole, REASON);
    expect([refused.status, refused.code]).toEqual([409, 'POLICY_APPROVAL_SEPARATION_REQUIRED']);
    expect((refused.body.error as { details?: unknown }).details).toEqual({
      reason: 'self-approval-not-sole-holder',
    });
    expect(await counts(a())).toEqual(before);
    const approved = await approve(id, version, colleague, REASON);
    expect(approved.status).toBe(200);
    const row = (await auditRows(a(), id)).find(
      (entry) => entry.action === 'policy-version.approve',
    );
    expect(row?.after_summary).not.toHaveProperty('selfApproval');
  });

  test('AC-18: a holder whose assignment ended is ignored by the real query, so the remaining one is the sole holder', async () => {
    await a().admin.rows(
      "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_type = 'platform' AND revoked_at IS NULL RETURNING id",
      [colleagueId],
    );
    const { id, version } = await validated(3);
    const approved = await approve(id, version, sole, REASON);
    expect(approved.status).toBe(200);
  });
});
