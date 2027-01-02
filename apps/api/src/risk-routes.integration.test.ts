import { randomUUID } from 'node:crypto';

import { POLICY_VERSION_RETIRED_COUNT } from '@fixora/domain-trust-risk/application';
import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import {
  PATHS,
  PLACEHOLDER_MARKET,
  PLACEHOLDER_REGION,
  REASON,
  TEXAS,
  adminUser,
  admins,
  auditRows,
  counts,
  createVersion,
  expectNothingWritten,
  fixturePolicies,
  outboxRows,
  placeHold,
  transition,
  walk,
} from './test-support/risk-api.js';

/**
 * FIX-RISK-005 AC-13 and AC-14 through the real pipeline over PostgreSQL (decisions D2, D3, D7, D9,
 * D14): each lifecycle route end to end (`DRAFT` to `RETIRED`, and abandonment); a Market- and a
 * Service Region-scoped version created with the path read from Home Intelligence's geography query
 * over the seeded placeholder nodes; an unknown node, a failed, timed-out or malformed read and a
 * trade scope refused with nothing written; the hold routes; idempotent replays with no second
 * audit or outbox row, a reused key with another body, a missing key, and a stale version.
 */
describe('FIX-RISK-005 authoring routes (AC-13, AC-14)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const { policies, declared } = fixturePolicies(8);
  const policy = (index: number): string => {
    const found = policies[index];
    if (found === undefined) throw new Error('no fixture policy');
    return found.name;
  };
  let author: Principal;
  let approver: Principal;

  beforeAll(async () => {
    api = await startIdentityApi({ declared, environment: 'staging' });
    author = (await adminUser(a())).principal;
    approver = (await adminUser(a())).principal;
    admins(a(), [author, approver]);
  });

  afterAll(async () => {
    await api?.close();
  });

  test('a version walks DRAFT to RETIRED through the routes; the version read shows each state; activation and retirement append their events', async () => {
    const draft = await walk(a(), author, approver, policy(0), { until: 'DRAFT' });
    const id = draft.policy_version_id as string;
    expect(draft).toMatchObject({ policy_name: policy(0), policy_version: 'v1', state: 'DRAFT' });
    const read = await a().call({
      operationId: 'getPolicyVersion',
      method: 'GET',
      path: PATHS.version(id),
      principal: author,
    });
    expect(read.status).toBe(200);
    expect(read.data).toMatchObject({
      state: 'DRAFT',
      scope: { geography: TEXAS },
      values: { limit: 3 },
      approved_at: null,
    });
    expect(JSON.stringify(read.data)).not.toMatch(/created_by|approved_by|actor/);

    const validated = await transition(a(), author, 'validate', id, {
      expected_version: draft.version,
    });
    expect(validated.data.state).toBe('VALIDATED');
    const approved = await transition(a(), approver, 'approve', id, {
      expected_version: validated.data.version,
      reason: REASON,
    });
    expect(approved.data.state).toBe('APPROVED');
    const activated = await transition(a(), approver, 'activate', id, {
      expected_version: approved.data.version,
      reason: REASON,
    });
    expect(activated.status).toBe(200);
    expect(activated.data.state).toBe('ACTIVE');
    const list = await a().call({
      operationId: 'listPolicies',
      method: 'GET',
      path: '/api/v1/manage/policies',
      principal: author,
    });
    expect(list.status).toBe(200);
    const listed = (
      list.data.policies as {
        name: string;
        active_versions: string[];
        parameters: Record<string, string> | null;
      }[]
    ).find((entry) => entry.name === policy(0));
    expect(listed?.active_versions).toEqual(['v1']);
    // FIX-MGMT-004 D-2: the declared parameters' kinds, never a value
    expect(listed?.parameters).toEqual({ limit: 'integer' });

    const retiredBefore = retiredCount();
    const retired = await transition(a(), approver, 'retire', id, {
      expected_version: activated.data.version,
      reason: REASON,
    });
    expect(retired.status).toBe(200);
    expect(retired.data).toMatchObject({ state: 'RETIRED', operation: 'retire' });
    // D9 (H-3): one committed retirement counted with path=command, after the commit
    await waitFor(() => retiredCount() === retiredBefore + 1);
    expect((await outboxRows(a(), id)).map((row) => row.event_type)).toEqual([
      'fixora.trust_risk.policy_version_activated',
      'fixora.trust_risk.policy_version_retired',
    ]);
    expect((await auditRows(a(), id)).map((row) => row.action)).toEqual([
      'policy-version.create',
      'policy-version.validate',
      'policy-version.approve',
      'policy-version.activate',
      'policy-version.retire',
    ]);
  });

  test('a version that was never ACTIVE is abandoned through the retire route: no event, no retirement count', async () => {
    const approved = await walk(a(), author, approver, policy(1), { until: 'APPROVED' });
    const id = approved.policy_version_id as string;
    const before = retiredCount();
    const abandoned = await transition(a(), author, 'retire', id, {
      expected_version: approved.version,
      reason: REASON,
    });
    expect(abandoned.data).toMatchObject({ state: 'RETIRED', operation: 'abandon' });
    expect(await outboxRows(a(), id)).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(retiredCount()).toBe(before);
  });

  test('a Market- and a Service Region-scoped version store the path read from Home Intelligence', async () => {
    const reads = a().geography.reads;
    const market = await createVersion(a(), author, policy(2), {
      scope: { market: PLACEHOLDER_MARKET },
      values: { limit: 2 },
    });
    expect(market.status).toBe(201);
    const region = await createVersion(a(), author, policy(2), {
      scope: { service_region: PLACEHOLDER_REGION },
      values: { limit: 2 },
    });
    expect(region.status).toBe(201);
    expect(a().geography.reads).toBe(reads + 2);
    const stored = await a().admin.rows<{ id: string; scope_geography: unknown }>(
      'SELECT id::text AS id, jsonb_build_object($2::text, scope_country, $3::text, scope_state, $4::text, scope_market_id, $5::text, scope_service_region_id) AS scope_geography FROM risk.policy_versions WHERE id = ANY($1::uuid[]) ORDER BY version_number',
      [
        [market.data.policy_version_id as string, region.data.policy_version_id as string],
        'country',
        'state',
        'market',
        'serviceRegion',
      ],
    );
    expect(stored.map((row) => row.scope_geography)).toEqual([
      { country: 'US', state: 'US-TX', market: PLACEHOLDER_MARKET, serviceRegion: null },
      {
        country: 'US',
        state: 'US-TX',
        market: PLACEHOLDER_MARKET,
        serviceRegion: PLACEHOLDER_REGION,
      },
    ]);
    const read = await a().call({
      operationId: 'getPolicyVersion',
      method: 'GET',
      path: PATHS.version(region.data.policy_version_id as string),
      principal: author,
    });
    expect(read.data.scope).toEqual({
      geography: {
        country: 'US',
        state: 'US-TX',
        market: PLACEHOLDER_MARKET,
        service_region: PLACEHOLDER_REGION,
      },
    });
  });

  test('an unknown node, a node of the other level, and a trade or mixed scope are refused; nothing is written', async () => {
    const before = await counts(a());
    const unknown = await createVersion(a(), author, policy(3), {
      scope: { market: randomUUID() },
      values: { limit: 1 },
    });
    expect([unknown.status, unknown.code]).toEqual([400, 'POLICY_SCOPE_INVALID']);
    expect((unknown.body.error as { details?: unknown }).details).toEqual({
      reason: 'unknown-node',
    });
    const wrongLevel = await createVersion(a(), author, policy(3), {
      scope: { market: PLACEHOLDER_REGION },
      values: { limit: 1 },
    });
    expect((wrongLevel.body.error as { details?: unknown }).details).toEqual({
      reason: 'unknown-node',
    });
    for (const scope of [
      { trade: 'plumbing' },
      { country: 'US', market: PLACEHOLDER_MARKET },
      { market: 'not-a-uuid' },
      'global',
    ]) {
      const refused = await createVersion(a(), author, policy(3), { scope, values: { limit: 1 } });
      expect([refused.status, refused.code], JSON.stringify(scope)).toEqual([
        400,
        'RISK_REQUEST_INVALID',
      ]);
      expect((refused.body.error as { details?: unknown }).details).toEqual({ fields: ['scope'] });
    }
    const malformedState = await createVersion(a(), author, policy(3), {
      scope: { country: 'US', state: 'TX' },
      values: { limit: 1 },
    });
    expect([malformedState.status, malformedState.code]).toEqual([400, 'POLICY_SCOPE_INVALID']);
    await expectNothingWritten(a(), before);
  });

  test('a failed or malformed geography read is RISK_INPUT_SOURCE_UNAVAILABLE (503, retryable); nothing is written', async () => {
    const before = await counts(a());
    try {
      a().geography.fail(new AppError(DATABASE_UNAVAILABLE));
      const failed = await createVersion(a(), author, policy(4), {
        scope: { market: PLACEHOLDER_MARKET },
        values: { limit: 1 },
      });
      expect([failed.status, failed.code]).toEqual([503, 'RISK_INPUT_SOURCE_UNAVAILABLE']);
      expect(failed.body.error).toMatchObject({
        retryable: true,
        details: { source: 'geography' },
      });
      a().geography.real();
      for (const answer of [
        null,
        { found: 'yes' },
        { found: true, level: 'market', path: { country: 'US', state: 'US-TX' } },
        {
          found: true,
          level: 'market',
          path: { country: 'US', state: 'US-TX', market: randomUUID() },
        },
      ]) {
        a().geography.answer(answer);
        const malformed = await createVersion(a(), author, policy(4), {
          scope: { market: PLACEHOLDER_MARKET },
          values: { limit: 1 },
        });
        expect([malformed.status, malformed.code], JSON.stringify(answer)).toEqual([
          503,
          'RISK_INPUT_SOURCE_UNAVAILABLE',
        ]);
      }
    } finally {
      a().geography.real();
    }
    await expectNothingWritten(a(), before);
  });

  test('a geography read that cannot acquire the held one-connection decision pool times out closed; nothing is written', async () => {
    const held = await startIdentityApi({
      declared,
      decisionPool: { max: 1, acquireTimeoutMs: 150 },
    });
    try {
      const user = (await adminUser(held)).principal;
      admins(held, [user]);
      const before = await counts(held);
      let release: () => void = () => undefined;
      const holding = held.decision.transaction(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      try {
        const timedOut = await createVersion(held, user, policy(5), {
          scope: { market: PLACEHOLDER_MARKET },
          values: { limit: 1 },
        });
        expect([timedOut.status, timedOut.code]).toEqual([503, 'RISK_INPUT_SOURCE_UNAVAILABLE']);
      } finally {
        release();
        await holding;
      }
      await expectNothingWritten(held, before);
    } finally {
      await held.close();
    }
    // the shared test database was reset by the second instance: re-register this suite's users
    api = await restart(api);
  });

  test('a retried mutation replays the stored result with no second audit or outbox row; another body with the key is IDEMPOTENCY_KEY_REUSED; a missing key is refused', async () => {
    const key = `key-${randomUUID()}`;
    const first = await createVersion(a(), author, policy(6), undefined, key);
    expect(first.status).toBe(201);
    const id = first.data.policy_version_id as string;
    const afterFirst = await counts(a());
    const replay = await createVersion(a(), author, policy(6), undefined, key);
    expect(replay.status).toBe(201);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.data).toEqual(first.data);
    expect(await counts(a())).toEqual(afterFirst);
    const reused = await createVersion(
      a(),
      author,
      policy(6),
      { scope: TEXAS, values: { limit: 9 } },
      key,
    );
    expect([reused.status, reused.code]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);
    const missing = await a().call({
      operationId: 'createPolicyVersion',
      method: 'POST',
      path: PATHS.create(policy(6)),
      principal: author,
      key: null,
      body: { scope: TEXAS, values: { limit: 3 } },
    });
    expect([missing.status, missing.code]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);

    // an activation replay appends no second event
    const validated = await transition(a(), author, 'validate', id, {
      expected_version: first.data.version,
    });
    const approved = await transition(a(), approver, 'approve', id, {
      expected_version: validated.data.version,
      reason: REASON,
    });
    const activateKey = `key-${randomUUID()}`;
    const body = { expected_version: approved.data.version, reason: REASON };
    const activated = await transition(a(), approver, 'activate', id, body, activateKey);
    expect(activated.status).toBe(200);
    const again = await transition(a(), approver, 'activate', id, body, activateKey);
    expect(again.headers.get('idempotency-replayed')).toBe('true');
    expect((await outboxRows(a(), id)).length).toBe(1);
    expect(
      (await auditRows(a(), id)).filter((row) => row.action === 'policy-version.activate'),
    ).toHaveLength(1);
  });

  test('a stale expected_version is VERSION_CONFLICT and writes nothing; a body without it is refused by the pipeline', async () => {
    const draft = await walk(a(), author, approver, policy(7), { until: 'DRAFT' });
    const id = draft.policy_version_id as string;
    const before = await counts(a());
    const stale = await transition(a(), author, 'validate', id, {
      expected_version: (draft.version as number) + 5,
    });
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    const missing = await transition(a(), author, 'validate', id, {});
    expect([missing.status, missing.code]).toEqual([400, 'EXPECTED_VERSION_REQUIRED']);
    const extra = await transition(a(), author, 'validate', id, {
      expected_version: draft.version,
      reason: 'not taken here',
    });
    expect([extra.status, extra.code]).toEqual([400, 'RISK_REQUEST_INVALID']);
    await expectNothingWritten(a(), before);
  });

  test('a hold is placed, read (audited) and released through the routes; the list never returns a reason', async () => {
    const subject = { type: 'property', id: randomUUID() };
    const placed = await placeHold(a(), author, subject);
    expect(placed.status).toBe(201);
    expect(placed.data).toMatchObject({ kind: 'legal', state: 'ACTIVE', version: 1 });
    const holdId = placed.data.hold_id as string;
    const listed = await a().call({
      operationId: 'getRetentionHolds',
      method: 'GET',
      path: `${PATHS.holds}?subject_type=property&subject_id=${subject.id}`,
      principal: author,
    });
    expect(listed.status).toBe(200);
    expect(listed.data).toEqual({
      held: true,
      holds: [{ hold_id: holdId, kind: 'legal', placed_at: placed.data.placed_at, version: 1 }],
    });
    expect(JSON.stringify(listed.body)).not.toMatch(/Litigation/);
    const released = await a().call({
      operationId: 'releaseRetentionHold',
      method: 'POST',
      path: PATHS.release(holdId),
      principal: approver,
      body: { expected_version: 1, reason: 'Matter closed by counsel' },
    });
    expect(released.status).toBe(200);
    expect(released.data).toMatchObject({ state: 'RELEASED', version: 2 });
    const again = await a().call({
      operationId: 'releaseRetentionHold',
      method: 'POST',
      path: PATHS.release(holdId),
      principal: approver,
      body: { expected_version: 2, reason: 'Matter closed by counsel' },
    });
    expect([again.status, again.code]).toEqual([409, 'RETENTION_HOLD_TRANSITION_INVALID']);
    const unknownHold = await a().call({
      operationId: 'releaseRetentionHold',
      method: 'POST',
      path: PATHS.release(randomUUID()),
      principal: approver,
      body: { expected_version: 1, reason: 'Matter closed by counsel' },
    });
    expect([unknownHold.status, unknownHold.code]).toEqual([404, 'RETENTION_HOLD_NOT_FOUND']);
    for (const query of ['', '?subject_type=property', `?subject_type=Bad&subject_id=x`, '?x=1']) {
      const invalid = await a().call({
        operationId: 'getRetentionHolds',
        method: 'GET',
        path: `${PATHS.holds}${query}`,
        principal: author,
      });
      expect([invalid.status, invalid.code], query).toEqual([400, 'RISK_REQUEST_INVALID']);
    }
  });

  test('a hold names a known person or home: a closed account is accepted; another kind, an unknown id and a failed read are refused with nothing written', async () => {
    const person = await adminUser(a());
    admins(a(), [author, approver]); // registering a person replaced the authoriser
    await a().admin.rows('ALTER TABLE identity.users DISABLE TRIGGER USER');
    await a().admin.rows("UPDATE identity.users SET status = 'CLOSED' WHERE id = $1", [
      person.userId,
    ]);
    await a().admin.rows('ALTER TABLE identity.users ENABLE TRIGGER USER');
    const placed = await placeHold(a(), author, {
      type: 'user',
      id: person.userId.toUpperCase(),
    });
    expect(placed.status).toBe(201);
    const [stored] = await a().admin.rows<{ subject_id: string }>(
      'SELECT subject_id FROM risk.retention_holds WHERE id = $1',
      [placed.data.hold_id as string],
    );
    expect(stored?.subject_id).toBe(person.userId);

    const before = await counts(a());
    const refusal = async (subject_type: string, subject_id: string) => {
      const response = await a().call({
        operationId: 'placeRetentionHold',
        method: 'POST',
        path: PATHS.holds,
        principal: author,
        body: { subject_type, subject_id, kind: 'legal', reason: 'Notice received' },
      });
      return [response.status, response.code];
    };
    expect(await refusal('users', person.userId)).toEqual([400, 'RISK_REQUEST_INVALID']);
    expect(await refusal('user', 'nobody')).toEqual([400, 'RISK_REQUEST_INVALID']);
    // an id of the other kind is as unknown as an invented one
    for (const [type, id] of [
      ['user', randomUUID()],
      ['property', randomUUID()],
      ['property', person.userId],
    ] as const) {
      expect(await refusal(type, id)).toEqual([422, 'RETENTION_HOLD_SUBJECT_UNKNOWN']);
    }
    a().holdSubject.fail(new Error('the owning domain is down'));
    try {
      expect(await refusal('user', person.userId)).toEqual([503, 'RISK_INPUT_SOURCE_UNAVAILABLE']);
    } finally {
      a().holdSubject.fail(undefined);
    }
    await expectNothingWritten(a(), before);
  });

  test('a stored hold on another kind stays readable and can be released', async () => {
    const id = randomUUID();
    const [hold] = await a().admin.rows<{ id: string }>(
      "INSERT INTO risk.retention_holds (subject_type, subject_id, kind, reason, placed_by_actor_type, placed_by_actor_id, placed_at) VALUES ('case', $1, 'legal', 'Placed before', 'user', $2, now()) RETURNING id",
      [id, randomUUID()],
    );
    const listed = await a().call({
      operationId: 'getRetentionHolds',
      method: 'GET',
      path: `${PATHS.holds}?subject_type=case&subject_id=${id}`,
      principal: author,
    });
    expect(listed.data).toMatchObject({ held: true });
    const released = await a().call({
      operationId: 'releaseRetentionHold',
      method: 'POST',
      path: PATHS.release(hold?.id ?? ''),
      principal: approver,
      body: { expected_version: 1, reason: 'Matter closed' },
    });
    expect(released.status).toBe(200);
  });

  /** The `trust_risk.policy_version.retired{path=command}` recordings so far. */
  function retiredCount(): number {
    return a().metrics.filter(
      (record) =>
        record.kind === 'metric' &&
        record.name === POLICY_VERSION_RETIRED_COUNT.name &&
        record.labels.path === 'command',
    ).length;
  }

  async function restart(current: IdentityApi | undefined): Promise<IdentityApi> {
    await current?.close();
    const next = await startIdentityApi({ declared, environment: 'staging' });
    author = (await adminUser(next)).principal;
    approver = (await adminUser(next)).principal;
    admins(next, [author, approver]);
    return next;
  }
});

async function waitFor(condition: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
