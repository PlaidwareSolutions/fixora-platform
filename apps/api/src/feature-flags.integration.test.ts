import { randomUUID } from 'node:crypto';

import { defineFlag } from '@fixora/platform-feature-flags';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-PLAT-010 over the real pipeline, PostgreSQL and the real Customer & Identity `Authorizer`
 * (plan section 3):
 *
 * - AC-1: a `platform_admin` proposes a rollout and a second `platform_admin` approves it; the flag
 *   holds version 1; the list shows it; each step wrote one audit row with its reason.
 * - AC-2 (second person, founder round 27): the proposer approving their own rollout is refused.
 * - AC-3 (expected version): a stale proposal is `VERSION_CONFLICT` naming the current version.
 * - AC-4 (authorization, OD-W9-18 A): anonymous 401; a registered user with no role, a homeowner
 *   and an `ops_agent` 403 on all four routes; a `platform_admin` with one factor kind and one with
 *   an old sign-in (on the two power actions) refused by the staff rules; none writes anything.
 * - Rollback as a new version, the declared-flags-only rule and the path grammar over HTTP.
 */

const FLAG = defineFlag({
  key: 'API_TEST_FLOW',
  owner: 'FIX-PLAT-010',
  description: 'A flag the API suite declares.',
});
const LIST = '/api/v1/manage/feature-flags';
const rollouts = (key: string) => `${LIST}/${key}/rollouts`;
const MARKET_ON = [{ target: { market: 'houston' }, enabled: true }];
const OFF = [{ target: {}, enabled: false }];

describe('FIX-PLAT-010 the feature flag routes', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let proposer: Principal;
  let proposerId = '';
  let approver: Principal;
  let approverId = '';
  let nobody: Principal;
  let homeowner: Principal;
  let opsAgent: Principal;

  const list = (principal: Principal | undefined) =>
    a().call({
      operationId: 'listFeatureFlags',
      method: 'GET',
      path: LIST,
      ...(principal === undefined ? {} : { principal }),
    });
  const propose = (principal: Principal | undefined, body: unknown, key = FLAG.key) =>
    a().call({
      operationId: 'proposeFeatureFlagRollout',
      method: 'POST',
      path: rollouts(key),
      body,
      ...(principal === undefined ? {} : { principal }),
    });
  const decide = (
    verb: 'approve' | 'decline',
    principal: Principal | undefined,
    rolloutId: string,
    reason = 'checked by a second person',
    key = FLAG.key,
  ) =>
    a().call({
      operationId: verb === 'approve' ? 'approveFeatureFlagRollout' : 'declineFeatureFlagRollout',
      method: 'POST',
      path: `${rollouts(key)}/${rolloutId}/${verb}`,
      body: { reason },
      ...(principal === undefined ? {} : { principal }),
    });
  const counts = async () =>
    (
      await a().admin.rows<{ rollouts: number; states: number; audits: number }>(
        "SELECT (SELECT count(*)::int FROM platform.feature_flag_rollouts) AS rollouts, (SELECT count(*)::int FROM platform.feature_flags) AS states, (SELECT count(*)::int FROM platform.audit_events WHERE action LIKE 'platform.feature_flag.%') AS audits",
      )
    )[0];
  const currentVersion = async () =>
    (
      await a().admin.rows<{ version: number }>(
        'SELECT COALESCE(max(version), 0)::int AS version FROM platform.feature_flags WHERE flag = $1',
        [FLAG.key],
      )
    )[0]?.version ?? 0;
  /** Proposed by the proposer, approved by the approver: the next version. */
  const apply = async (rules: unknown) => {
    const version = await currentVersion();
    const proposed = await propose(proposer, {
      kind: 'change',
      ...(version === 0 ? {} : { expected_version: version }),
      rules,
      reason: 'roll out',
    });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    const id = String(proposed.data.feature_flag_rollout_id);
    const approved = await decide('approve', approver, id);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    return id;
  };

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 AND NOT EXISTS (SELECT 1 FROM identity.role_assignments x WHERE x.user_id = $1 AND x.role_id = r.id AND x.revoked_at IS NULL) RETURNING id",
      [userId, roleKey],
    );
  }

  beforeAll(async () => {
    const longAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    api = await startIdentityApi({
      flagDefinitions: [FLAG],
      sessions: {
        'one-factor': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code'],
          emailVerified: false,
          sessionStartedAt: new Date().toISOString(),
        },
        // two factor kinds and a fresh staff session, but the sign-in is an hour old
        'old-sign-in': {
          authenticatedAt: longAgo,
          factors: ['email_code', 'totp'],
          emailVerified: false,
          sessionStartedAt: longAgo,
        },
      },
    });
    const first = await activeUser(a());
    proposer = first.principal;
    proposerId = first.userId;
    await assignRole(proposerId, 'platform_admin');
    const second = await activeUser(a());
    approver = second.principal;
    approverId = second.userId;
    await assignRole(approverId, 'platform_admin');
    nobody = (await activeUser(a())).principal;
    const owner = await activeUser(a());
    homeowner = owner.principal;
    await assignRole(owner.userId, 'homeowner');
    const agent = await activeUser(a());
    opsAgent = agent.principal;
    await assignRole(agent.userId, 'ops_agent');
    // the real Customer & Identity Authorizer over the seeded permissions (migration 0112)
    a().authorizer.useReal();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('AC-4: anonymous, no role, homeowner and ops_agent are refused on all four routes, and nothing is written', async () => {
    const before = await counts();
    const rolloutId = randomUUID();
    const body = { kind: 'change', rules: MARKET_ON, reason: 'x' };
    for (const [principal, status, code] of [
      [undefined, 401, 'AUTH_REQUIRED'],
      [nobody, 403, 'AUTH_FORBIDDEN'],
      [homeowner, 403, 'AUTH_FORBIDDEN'],
      [opsAgent, 403, 'AUTH_FORBIDDEN'],
    ] as const) {
      const label = principal === undefined ? 'anonymous' : principal.subject;
      for (const result of [
        await list(principal),
        await propose(principal, body),
        await decide('approve', principal, rolloutId),
        await decide('decline', principal, rolloutId),
      ]) {
        expect([result.status, result.code], label).toEqual([status, code]);
      }
    }
    expect(await counts()).toEqual(before);
  });

  test('AC-4: the staff rules: one factor kind is refused everywhere; an old sign-in is refused on propose and approve only', async () => {
    const before = await counts();
    const oneFactor = sessionAs(proposer, 'one-factor');
    expect((await list(oneFactor)).code).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    expect((await propose(oneFactor, { kind: 'change', rules: MARKET_ON, reason: 'x' })).code).toBe(
      'AUTH_MULTI_FACTOR_REQUIRED',
    );
    const old = sessionAs(proposer, 'old-sign-in');
    expect((await list(old)).status).toBe(200);
    expect((await propose(old, { kind: 'change', rules: MARKET_ON, reason: 'x' })).code).toBe(
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );
    expect((await decide('approve', old, randomUUID())).code).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    // a decline changes nothing: not a power action, so it reaches the command (an unknown rollout)
    expect((await decide('decline', old, randomUUID())).code).toBe(
      'FEATURE_FLAG_ROLLOUT_NOT_FOUND',
    );
    expect(await counts()).toEqual(before);
  });

  test('AC-1, AC-2: proposed by one platform_admin, refused to the proposer, approved by a second; version 1 listed; one audit row per step', async () => {
    const before = await counts();
    const proposed = await propose(proposer, {
      kind: 'change',
      rules: MARKET_ON,
      reason: 'pilot market first',
    });
    expect(proposed.status).toBe(201);
    expect(proposed.data).toMatchObject({
      flag_key: FLAG.key,
      kind: 'change',
      expected_version: 0,
      status: 'PROPOSED',
      proposed_by: proposerId,
    });
    const id = String(proposed.data.feature_flag_rollout_id);
    const own = await decide('approve', proposer, id);
    expect([own.status, own.code]).toEqual([409, 'FEATURE_FLAG_SECOND_PERSON_REQUIRED']);
    const listed = await list(approver);
    expect(listed.status).toBe(200);
    expect(listed.data.feature_flags).toEqual([
      expect.objectContaining({
        flag_key: FLAG.key,
        version: 0,
        rules: [],
        open_rollouts: [expect.objectContaining({ feature_flag_rollout_id: id })],
      }),
    ]);
    const approved = await decide('approve', approver, id, 'looks right');
    expect(approved.status).toBe(200);
    expect(approved.data).toMatchObject({
      status: 'APPROVED',
      decided_by: approverId,
      applied_version: 1,
    });
    const after = await list(proposer);
    expect(after.data.feature_flags).toEqual([
      expect.objectContaining({
        flag_key: FLAG.key,
        version: 1,
        rules: MARKET_ON,
        open_rollouts: [],
      }),
    ]);
    const rows = await a().admin.rows<{ action: string; actor_id: string; reason: string }>(
      "SELECT action, actor_id, reason FROM platform.audit_events WHERE resource_type = 'feature_flag_rollout' AND resource_id = $1 ORDER BY occurred_at, audit_id",
      [id],
    );
    expect(rows).toEqual([
      {
        action: 'platform.feature_flag.propose',
        actor_id: proposerId,
        reason: 'pilot market first',
      },
      { action: 'platform.feature_flag.approve', actor_id: approverId, reason: 'looks right' },
    ]);
    expect(await counts()).toEqual({
      rollouts: (before?.rollouts ?? 0) + 1,
      states: (before?.states ?? 0) + 1,
      audits: (before?.audits ?? 0) + 2,
    });
  });

  test('AC-3: a stale expected version is VERSION_CONFLICT naming the current version; nothing is written', async () => {
    const version = await currentVersion();
    expect(version).toBeGreaterThan(0);
    const before = await counts();
    const stale = await propose(proposer, {
      kind: 'change',
      expected_version: version + 5,
      rules: OFF,
      reason: 'stale',
    });
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(stale.body).toMatchObject({ error: { details: { current_version: version } } });
    const absent = await propose(proposer, { kind: 'change', rules: OFF, reason: 'no read' });
    expect([absent.status, absent.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(await counts()).toEqual(before);
  });

  test('rollback restores the previous state as a new version; decline by the proposer withdraws', async () => {
    await apply(OFF);
    const version = await currentVersion();
    const proposed = await propose(proposer, {
      kind: 'rollback',
      expected_version: version,
      reason: 'switch it back',
    });
    expect(proposed.status).toBe(201);
    expect(proposed.data).toMatchObject({ kind: 'rollback', restores_version: version - 1 });
    const withdrawn = await decide(
      'decline',
      proposer,
      String(proposed.data.feature_flag_rollout_id),
    );
    expect(withdrawn.data).toMatchObject({ status: 'DECLINED', decided_by: proposerId });
    // the decline writes its own audit row: the decider, the reason, PROPOSED to DECLINED
    const declineRows = await a().admin.rows<{
      action: string;
      actor_id: string;
      reason: string;
      before_summary: unknown;
      after_summary: Record<string, unknown>;
    }>(
      "SELECT action, actor_id, reason, before_summary, after_summary FROM platform.audit_events WHERE resource_type = 'feature_flag_rollout' AND resource_id = $1 AND action = 'platform.feature_flag.decline'",
      [String(proposed.data.feature_flag_rollout_id)],
    );
    expect(declineRows).toEqual([
      {
        action: 'platform.feature_flag.decline',
        actor_id: proposerId,
        reason: 'checked by a second person',
        before_summary: { status: 'PROPOSED' },
        after_summary: expect.objectContaining({
          kind: 'ROLLBACK',
          status: 'DECLINED',
          applied_version: null,
        }) as unknown,
      },
    ]);
    const again = await propose(proposer, {
      kind: 'rollback',
      expected_version: version,
      reason: 'switch it back',
    });
    const approved = await decide('approve', approver, String(again.data.feature_flag_rollout_id));
    expect(approved.data).toMatchObject({ status: 'APPROVED', applied_version: version + 1 });
    const previous = await a().admin.rows<{ rules: unknown }>(
      'SELECT rules FROM platform.feature_flags WHERE flag = $1 AND version = $2',
      [FLAG.key, version - 1],
    );
    const restored = await a().admin.rows<{ rules: unknown }>(
      'SELECT rules FROM platform.feature_flags WHERE flag = $1 AND version = $2',
      [FLAG.key, version + 1],
    );
    expect(restored).toEqual(previous);
  });

  test('D-16: a proposer whose staff role was revoked before the approval is refused FEATURE_FLAG_PROPOSER_INELIGIBLE; nothing is applied and the rollout can be declined', async () => {
    const leaver = await activeUser(a());
    await assignRole(leaver.userId, 'platform_admin');
    const version = await currentVersion();
    const proposed = await propose(leaver.principal, {
      kind: 'change',
      ...(version === 0 ? {} : { expected_version: version }),
      rules: MARKET_ON,
      reason: 'before leaving',
    });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    const id = String(proposed.data.feature_flag_rollout_id);
    await a().admin.rows(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [leaver.userId],
    );
    const before = await counts();
    const refused = await decide('approve', approver, id);
    expect([refused.status, refused.code]).toEqual([409, 'FEATURE_FLAG_PROPOSER_INELIGIBLE']);
    expect(await counts()).toEqual(before);
    expect(await currentVersion()).toBe(version);
    const declined = await decide('decline', approver, id, 'proposer left');
    expect(declined.data).toMatchObject({ status: 'DECLINED', decided_by: approverId });
  });

  test('only declared flags; the path grammar and the five targeting dimensions are checked', async () => {
    const before = await counts();
    const undeclared = await propose(
      proposer,
      { kind: 'change', rules: MARKET_ON, reason: 'x' },
      'NOT_DECLARED_FLOW',
    );
    expect([undeclared.status, undeclared.code]).toEqual([404, 'FEATURE_FLAG_NOT_DECLARED']);
    const malformed = await propose(
      proposer,
      { kind: 'change', rules: MARKET_ON, reason: 'x' },
      'lower-case',
    );
    expect([malformed.status, malformed.code]).toEqual([400, 'FEATURE_FLAG_REQUEST_INVALID']);
    const community = await propose(proposer, {
      kind: 'change',
      expected_version: await currentVersion(),
      rules: [{ target: { community: 'oak-park' }, enabled: true }],
      reason: 'x',
    });
    expect([community.status, community.code]).toEqual([400, 'FEATURE_FLAG_REQUEST_INVALID']);
    const badId = await decide('approve', approver, 'not-a-uuid');
    expect([badId.status, badId.code]).toEqual([400, 'FEATURE_FLAG_REQUEST_INVALID']);
    expect(await counts()).toEqual(before);
  });
});
