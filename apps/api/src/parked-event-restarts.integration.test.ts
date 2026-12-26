import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * G-PROD-006-2 over the real pipeline, PostgreSQL and the real `Authorizer`: a `platform_admin` starts
 * a parked event again (200, the row due at once, its failure record resolved, one audit row with the
 * reason, all in one transaction), and everything else is refused and writes nothing: an unknown
 * event, one that is not parked, one past the 30 days less an hour, a malformed body, and everyone
 * without the right or the recent sign-in. Two requests at once start it once.
 */
const PATH = '/api/v1/manage/event-restarts';
const ACTION = 'event.parked.restart';
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const WINDOW_MINUTES = 30 * 24 * 60;

describe('G-PROD-006-2 the staff restart of a parked event', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let admin: Principal;
  let adminId = '';
  let secondAdmin: Principal;
  let nobody: Principal;
  let homeowner: Principal;
  let opsAgent: Principal;

  const ask = (principal: Principal | undefined, body: unknown, key?: string) =>
    a().call({
      operationId: 'restartParkedEvent',
      method: 'POST',
      path: PATH,
      body,
      ...(key === undefined ? {} : { key }),
      ...(principal === undefined ? {} : { principal }),
    });

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 AND NOT EXISTS (SELECT 1 FROM identity.role_assignments x WHERE x.user_id = $1 AND x.role_id = r.id AND x.revoked_at IS NULL) RETURNING id",
      [userId, roleKey],
    );
  }

  /** An outbox row recorded `ageMinutes` ago in the given state, with the parked row's open record. */
  async function event(
    state: 'pending' | 'retrying' | 'parked' | 'published' = 'parked',
    ageMinutes = 60,
  ): Promise<string> {
    const id = randomUUID();
    await a().admin.rows(
      `INSERT INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id, published_at, parked_at, next_attempt_at, attempt_count, last_error)
       VALUES ($1, 'fixora.trust_risk.claim_closed', 2, 'Claim', $2, '{"claim_id":"x"}', '{}', $3, $3, $4, NULL, NULL, 'user', $5, $6::timestamptz, $7::timestamptz, $8::timestamptz, $9::int, $10::text) RETURNING id`,
      [
        id,
        randomUUID(),
        minutes(ageMinutes),
        randomUUID(),
        randomUUID(),
        state === 'published' ? minutes(ageMinutes) : null,
        state === 'parked' ? minutes(1) : null,
        state === 'retrying' ? minutes(-5) : null,
        state === 'parked' ? 10 : state === 'retrying' ? 3 : 0,
        state === 'parked' || state === 'retrying' ? 'OUTBOX_PUBLISH_TIMEOUT' : null,
      ],
    );
    if (state === 'parked') {
      await a().admin.rows(
        `INSERT INTO platform.job_failures (job_type, job_id, entity_type, entity_id, last_error_code, attempt_count, first_failed_at, last_failed_at, correlation_id)
         VALUES ('outbox-dispatch', $1, 'Claim', NULL, 'OUTBOX_PUBLISH_TIMEOUT', 10, now(), now(), 'c') RETURNING id`,
        [id],
      );
    }
    return id;
  }
  /** Everything a restart may touch, and the event columns it may not. */
  const stored = async (id: string) => ({
    row: (await a().admin.rows('SELECT * FROM platform.outbox_events WHERE id = $1', [id]))[0],
    record: (
      await a().admin.rows<{ status: string }>(
        "SELECT status FROM platform.job_failures WHERE job_type = 'outbox-dispatch' AND job_id = $1",
        [id],
      )
    )[0]?.status,
  });
  const audits = (id: string) =>
    a().admin.rows(
      'SELECT actor_type, actor_id, resource_type, resource_id, reason, before_summary, after_summary FROM platform.audit_events WHERE action = $1 AND resource_id = $2',
      [ACTION, id],
    );
  const auditTotal = async () =>
    (
      await a().admin.rows<{ n: string }>(
        'SELECT count(*)::text AS n FROM platform.audit_events WHERE action = $1',
        [ACTION],
      )
    )[0]?.n;

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: {
        'one-factor': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code'],
          emailVerified: false,
          sessionStartedAt: new Date().toISOString(),
        },
        stale: {
          authenticatedAt: minutes(60),
          factors: ['email_code', 'totp'],
          emailVerified: false,
          sessionStartedAt: minutes(60),
        },
      },
    });
    const first = await activeUser(a());
    admin = first.principal;
    adminId = first.userId;
    await assignRole(adminId, 'platform_admin');
    const second = await activeUser(a());
    secondAdmin = second.principal;
    await assignRole(second.userId, 'platform_admin');
    nobody = (await activeUser(a())).principal;
    const owner = await activeUser(a());
    homeowner = owner.principal;
    await assignRole(owner.userId, 'homeowner');
    const agent = await activeUser(a());
    opsAgent = agent.principal;
    await a().admin.rows(
      "INSERT INTO identity.roles (key, kind, scope_type) VALUES ('ops_agent', 'staff', 'platform') ON CONFLICT (key) DO NOTHING RETURNING id",
    );
    await assignRole(agent.userId, 'ops_agent');
    a().authorizer.useReal();
  });

  afterAll(async () => {
    await api?.close();
  });

  test('an administrator starts it again: due at once, its record resolved, one audit row with the reason, the event itself unchanged', async () => {
    const id = await event();
    const before = await stored(id);
    const reason = 'Redis was down this morning and is back.';
    const answer = await ask(admin, { event_id: id.toUpperCase(), reason });
    expect(answer.status).toBe(200);
    expect(answer.data).toEqual({ event_id: id, restarted_at: expect.any(String) as string });
    expect(JSON.stringify(answer.body)).not.toContain(reason);
    const after = await stored(id);
    expect(after).toEqual({
      row: {
        ...before.row,
        parked_at: null,
        next_attempt_at: null,
        attempt_count: 0,
        last_error: null,
      },
      record: 'resolved',
    });
    expect(await audits(id)).toEqual([
      {
        actor_type: 'user',
        actor_id: adminId,
        resource_type: 'outbox_event',
        resource_id: id,
        reason,
        before_summary: {
          status: 'parked',
          attempt_count: 10,
          last_error_code: 'OUTBOX_PUBLISH_TIMEOUT',
        },
        after_summary: { status: 'pending' },
      },
    ]);
  });

  test('a repeat with the same key replays the answer; with another key it is refused; either way it is started once', async () => {
    const id = await event();
    const key = `key-${randomUUID()}`;
    const body = { event_id: id, reason: 'replay check' };
    const first = await ask(admin, body, key);
    const again = await ask(admin, body, key);
    expect([again.status, again.data]).toEqual([200, first.data]);
    const fresh = await ask(admin, body);
    expect([fresh.status, fresh.code]).toEqual([409, 'EVENT_RESTART_NOT_PARKED']);
    expect(await audits(id)).toHaveLength(1);
  });

  test('two administrators at once: one starts it, the other is told it is not parked, one audit row', async () => {
    for (let round = 0; round < 10; round += 1) {
      const id = await event();
      const answers = await Promise.all(
        [admin, secondAdmin].map((who) => ask(who, { event_id: id, reason: 'race' })),
      );
      expect(answers.map((x) => x.status).sort()).toEqual([200, 409]);
      expect(answers.find((x) => x.status === 409)?.code).toBe('EVENT_RESTART_NOT_PARKED');
      expect(await audits(id)).toHaveLength(1);
    }
  });

  test('an unknown event, one that is not parked, one too old and a malformed body are refused, and nothing is written', async () => {
    const parked = await event();
    const old = await event('parked', WINDOW_MINUTES - 59);
    const cases: [unknown, number, string][] = [
      [{ event_id: randomUUID(), reason: 'r' }, 404, 'EVENT_RESTART_EVENT_NOT_FOUND'],
      [{ event_id: await event('pending'), reason: 'r' }, 409, 'EVENT_RESTART_NOT_PARKED'],
      [{ event_id: await event('retrying'), reason: 'r' }, 409, 'EVENT_RESTART_NOT_PARKED'],
      [{ event_id: await event('published'), reason: 'r' }, 409, 'EVENT_RESTART_NOT_PARKED'],
      [{ event_id: old, reason: 'r' }, 409, 'EVENT_RESTART_EXPIRED'],
      [{ event_id: parked }, 400, 'EVENT_RESTART_REQUEST_INVALID'],
      [{ event_id: parked, reason: '  ' }, 400, 'EVENT_RESTART_REQUEST_INVALID'],
      [{ event_id: parked, reason: 'x'.repeat(501) }, 400, 'EVENT_RESTART_REQUEST_INVALID'],
      [{ event_id: 'nope', reason: 'r' }, 400, 'EVENT_RESTART_REQUEST_INVALID'],
      [{ event_id: parked, reason: 'r', force: true }, 400, 'EVENT_RESTART_REQUEST_INVALID'],
    ];
    const total = await auditTotal();
    const before = [await stored(parked), await stored(old)];
    for (const [body, status, code] of cases) {
      const answer = await ask(admin, body);
      expect([answer.status, answer.code], JSON.stringify(body)).toEqual([status, code]);
    }
    expect([await stored(parked), await stored(old)]).toEqual(before);
    expect(await auditTotal()).toBe(total);
    // just inside the limit it is still started
    const young = await event('parked', WINDOW_MINUTES - 65);
    expect((await ask(admin, { event_id: young, reason: 'r' })).status).toBe(200);
  });

  test('without the right, two factors or a recent sign-in it is refused, and nothing is written', async () => {
    const id = await event();
    const body = { event_id: id, reason: 'r' };
    const before = await stored(id);
    expect((await ask(undefined, body)).status).toBe(401);
    for (const principal of [nobody, homeowner, opsAgent]) {
      const refused = await ask(principal, body);
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    expect((await ask(sessionAs(admin, 'one-factor'), body)).code).toBe(
      'AUTH_MULTI_FACTOR_REQUIRED',
    );
    const stale = await ask(sessionAs(admin, 'stale'), body);
    expect([stale.status, stale.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    expect(await stored(id)).toEqual(before);
    expect(await audits(id)).toEqual([]);
  });

  test('when the audit row cannot be written the event stays parked', async () => {
    const id = await event();
    const before = await stored(id);
    a().faults.onStatement((sql) => {
      if (sql.startsWith('INSERT INTO platform.audit_events'))
        throw new Error('audit write refused');
    });
    try {
      expect((await ask(admin, { event_id: id, reason: 'r' })).status).toBe(500);
    } finally {
      a().faults.onStatement(undefined);
    }
    expect(await stored(id)).toEqual(before);
  });
});
