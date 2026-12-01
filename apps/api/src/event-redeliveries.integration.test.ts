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
 * G-PLAT-EVT-REDELIVER-1 over the real pipeline, PostgreSQL and the real Customer & Identity
 * `Authorizer` (plan D-1, D-3, D-8; acceptance 4 and 5):
 *
 * - a `platform_admin` requests a redelivery: 202, one REQUESTED row, and in the same transaction
 *   one audit row `event.redelivery.request` naming the operator, the request, the event, the
 *   consumer and the reason; the read answers the request and writes `event.redelivery.read`;
 * - an unknown event (404), an unpublished one, an expired one and a pending duplicate (409) are
 *   refused, and a malformed body (400), each writing nothing;
 * - a registered user with no role, a homeowner and an `ops_agent` are refused 403, a
 *   `platform_admin` with one factor kind is refused by the staff rules and one signed in an hour
 *   ago by the power-action rule (a sign-in within 15 minutes), and none of them writes anything;
 * - a request whose audit row cannot be written leaves no request either.
 */

const PATH = '/api/v1/manage/event-redeliveries';
const CONSUMER = 'commerce.claim-closed';
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();

describe('G-PLAT-EVT-REDELIVER-1 the staff redelivery routes', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let admin: Principal;
  let adminId = '';
  let nobody: Principal;
  let homeowner: Principal;
  let opsAgent: Principal;

  const ask = (principal: Principal | undefined, body: unknown, key?: string) =>
    a().call({
      operationId: 'requestEventRedelivery',
      method: 'POST',
      path: PATH,
      body,
      ...(key === undefined ? {} : { key }),
      ...(principal === undefined ? {} : { principal }),
    });
  const read = (principal: Principal | undefined, id: string) =>
    a().call({
      operationId: 'getEventRedelivery',
      method: 'GET',
      path: `${PATH}/${id}`,
      ...(principal === undefined ? {} : { principal }),
    });
  const requests = async () =>
    Number(
      (
        await a().admin.rows<{ n: string }>(
          'SELECT count(*)::text AS n FROM platform.event_redeliveries',
        )
      )[0]?.n,
    );
  const audits = (action: string) =>
    a().admin.rows<{
      actor_type: string;
      actor_id: string;
      resource_type: string | null;
      resource_id: string | null;
      reason: string | null;
      after_summary: unknown;
    }>(
      'SELECT actor_type, actor_id, resource_type, resource_id, reason, after_summary FROM platform.audit_events WHERE action = $1 ORDER BY occurred_at, audit_id',
      [action],
    );

  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await a().admin.rows(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 AND NOT EXISTS (SELECT 1 FROM identity.role_assignments x WHERE x.user_id = $1 AND x.role_id = r.id AND x.revoked_at IS NULL) RETURNING id",
      [userId, roleKey],
    );
  }

  /** An outbox row of the given publication instant (`null`: unpublished); events are fixtures. */
  async function event(publishedAt: string | null): Promise<string> {
    const id = randomUUID();
    await a().admin.rows(
      `INSERT INTO platform.outbox_events (id, event_type, event_version, aggregate_type, aggregate_id, payload_json, metadata_json, occurred_at, recorded_at, correlation_id, causation_id, market_id, actor_type, actor_id, published_at)
       VALUES ($1, 'fixora.trust_risk.claim_closed', 2, 'Claim', $2, '{"claim_id":"x"}', '{}', now(), now(), $3, NULL, NULL, 'user', $4, $5::timestamptz) RETURNING id`,
      [id, randomUUID(), randomUUID(), randomUUID(), publishedAt],
    );
    return id;
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: {
        'one-factor': {
          authenticatedAt: new Date().toISOString(),
          factors: ['email_code'],
          emailVerified: false,
          sessionStartedAt: new Date().toISOString(),
        },
        // a sign-in an hour old: fine for the read, refused by the power action (ADR-0014 decision 2)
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

  test('D-1, D-3, D-8: a platform_admin requests a redelivery (202, one REQUESTED row, one audit row with the reason) and reads it back (audited)', async () => {
    const eventId = await event(minutes(5));
    const reason = 'Exhausted during the database outage of the morning.';
    const asked = await ask(admin, { event_id: eventId.toUpperCase(), consumer: CONSUMER, reason });
    expect(asked.status).toBe(202);
    expect(asked.data).toMatchObject({
      event_id: eventId,
      consumer: CONSUMER,
      requested_by_user_id: adminId,
      status: 'REQUESTED',
      outcome_code: null,
      completed_at: null,
    });
    const id = String(asked.data.redelivery_id);
    expect(
      await a().admin.rows('SELECT status FROM platform.event_redeliveries WHERE id = $1', [id]),
    ).toEqual([{ status: 'REQUESTED' }]);
    expect((await audits('event.redelivery.request')).at(-1)).toEqual({
      actor_type: 'user',
      actor_id: adminId,
      resource_type: 'event_redelivery',
      resource_id: id,
      reason,
      after_summary: { event_id: eventId, consumer: CONSUMER, status: 'REQUESTED' },
    });

    const before = (await audits('event.redelivery.read')).length;
    const got = await read(admin, id);
    expect(got.status).toBe(200);
    expect(got.data).toEqual(asked.data);
    expect(JSON.stringify(got.body)).not.toContain(reason);
    const reads = await audits('event.redelivery.read');
    expect(reads).toHaveLength(before + 1);
    expect(reads.at(-1)).toEqual({
      actor_type: 'user',
      actor_id: adminId,
      resource_type: 'event_redelivery',
      resource_id: id,
      reason: null,
      after_summary: { status: 'REQUESTED' },
    });
    // the read works for an hour-old sign-in: it is not a power action
    expect((await read(sessionAs(admin, 'stale'), id)).status).toBe(200);
    // an unknown or malformed id is not found, and nothing is audited
    const unknown = await read(admin, randomUUID());
    expect([unknown.status, unknown.code]).toEqual([404, 'EVENT_REDELIVERY_NOT_FOUND']);
    expect((await read(admin, 'not-an-id')).code).toBe('EVENT_REDELIVERY_NOT_FOUND');
  });

  test('D-3: an unknown, an unpublished and an expired event, a pending duplicate and a malformed body are refused and nothing is written', async () => {
    const pendingEvent = await event(minutes(5));
    expect(
      (await ask(admin, { event_id: pendingEvent, consumer: CONSUMER, reason: 'first' })).status,
    ).toBe(202);
    const before = await requests();
    const auditsBefore = (await audits('event.redelivery.request')).length;
    const cases: [unknown, number, string][] = [
      [
        { event_id: randomUUID(), consumer: CONSUMER, reason: 'r' },
        404,
        'EVENT_REDELIVERY_EVENT_NOT_FOUND',
      ],
      [
        { event_id: await event(null), consumer: CONSUMER, reason: 'r' },
        409,
        'EVENT_REDELIVERY_NOT_PUBLISHED',
      ],
      // published 30 days less 59 minutes ago: inside the one-hour margin of the marker window
      [
        { event_id: await event(minutes(30 * 24 * 60 - 59)), consumer: CONSUMER, reason: 'r' },
        409,
        'EVENT_REDELIVERY_EXPIRED',
      ],
      [
        { event_id: pendingEvent, consumer: CONSUMER, reason: 'again' },
        409,
        'EVENT_REDELIVERY_PENDING',
      ],
      [
        { event_id: pendingEvent, consumer: 'commerce', reason: '' },
        400,
        'EVENT_REDELIVERY_REQUEST_INVALID',
      ],
      [
        { event_id: pendingEvent, consumer: CONSUMER, reason: 'r', force: true },
        400,
        'EVENT_REDELIVERY_REQUEST_INVALID',
      ],
    ];
    for (const [body, status, code] of cases) {
      const answer = await ask(admin, body);
      expect([answer.status, answer.code], JSON.stringify(body)).toEqual([status, code]);
    }
    expect(await requests()).toBe(before);
    expect(await audits('event.redelivery.request')).toHaveLength(auditsBefore);
    // another consumer of the same event is its own request
    expect(
      (
        await ask(admin, {
          event_id: pendingEvent,
          consumer: 'operations.claim-closed',
          reason: 'r',
        })
      ).status,
    ).toBe(202);
  });

  test('a retry with the same idempotency key replays the answer and records nothing more', async () => {
    const eventId = await event(minutes(5));
    const key = `key-${randomUUID()}`;
    const body = { event_id: eventId, consumer: CONSUMER, reason: 'replay check' };
    const first = await ask(admin, body, key);
    const before = await requests();
    const again = await ask(admin, body, key);
    expect(again.status).toBe(202);
    expect(again.data).toEqual(first.data);
    expect(await requests()).toBe(before);
  });

  test('acceptance 5: no role, a homeowner and an ops_agent are refused 403; one factor kind and an hour-old sign-in are refused by the staff and power-action rules; nothing is written', async () => {
    const eventId = await event(minutes(5));
    const body = { event_id: eventId, consumer: CONSUMER, reason: 'r' };
    const before = await requests();
    const auditsBefore = (await audits('event.redelivery.request')).length;
    expect((await ask(undefined, body)).status).toBe(401);
    for (const principal of [nobody, homeowner, opsAgent]) {
      const refused = await ask(principal, body);
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      const reading = await read(principal, randomUUID());
      expect([reading.status, reading.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    expect((await ask(sessionAs(admin, 'one-factor'), body)).code).toBe(
      'AUTH_MULTI_FACTOR_REQUIRED',
    );
    const stale = await ask(sessionAs(admin, 'stale'), body);
    expect([stale.status, stale.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    expect(await requests()).toBe(before);
    expect(await audits('event.redelivery.request')).toHaveLength(auditsBefore);
  });

  test('the request and its audit row commit together: an audit failure leaves no request', async () => {
    const eventId = await event(minutes(5));
    const before = await requests();
    a().faults.onStatement((sql) => {
      if (sql.startsWith('INSERT INTO platform.audit_events'))
        throw new Error('audit write refused');
    });
    try {
      const failed = await ask(admin, { event_id: eventId, consumer: CONSUMER, reason: 'r' });
      expect(failed.status).toBe(500);
    } finally {
      a().faults.onStatement(undefined);
    }
    expect(await requests()).toBe(before);
  });

  test('the permission row: event.redeliver, no resource type, no recovery mark, held by platform_admin only', async () => {
    expect(
      await a().admin.rows(
        "SELECT key, resource_type, recovery_allowed FROM identity.permissions WHERE key = 'event.redeliver'",
      ),
    ).toEqual([{ key: 'event.redeliver', resource_type: null, recovery_allowed: false }]);
    expect(
      await a().admin.rows(
        `SELECT r.key AS role FROM identity.role_permissions l
           JOIN identity.roles r ON r.id = l.role_id JOIN identity.permissions p ON p.id = l.permission_id
          WHERE p.key = 'event.redeliver' ORDER BY r.key`,
      ),
    ).toEqual([{ role: 'platform_admin' }]);
  });
});
