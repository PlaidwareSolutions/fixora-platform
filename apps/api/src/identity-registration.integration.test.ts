import { readAuditEvents } from '@fixora/platform-audit/testing';
import { assertSingleDomainWrites } from '@fixora/platform-database/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  SELF_SERVICE_KEYS,
  grant,
  register,
  requestLines,
  rowCounts,
  selfGrants,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-ID-002 through the real pipeline (`createApiServer`, the fake provider, the fake authoriser)
 * and the real PostgreSQL: registration (AC-02, AC-10, AC-14), the internal actor on the request
 * context, the log line and the audit row (AC-03), the edge refusals with nothing written (AC-04,
 * AC-15) and `GET /me` (D16). Each principal is fresh; every response is checked against its schema
 * and its error code against the operation's published catalog (D13).
 */
describe('FIX-ID-002 registration and the actor step through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  beforeAll(async () => {
    api = await startIdentityApi();
  });

  afterAll(async () => {
    await api?.close();
  });

  beforeEach(() => {
    a().authorizer.allow([]);
    a().recording.clearWrites();
    a().sink.clear();
  });

  const mappedReferences = async (subject: string): Promise<number> =>
    Number(
      (
        await a().admin.rows<{ n: string }>(
          'SELECT count(*)::text AS n FROM identity.auth_identity_references WHERE provider = $1 AND subject = $2',
          ['fake', subject],
        )
      )[0]?.n ?? '0',
    );

  test('FIX-ENG-008 D-6: a referral reference on the sign-up is carried by the registration event only; a malformed one, a well-formed unknown one and none at all give the same answer', async () => {
    const reference = 'Qw8_-'.repeat(5) + 'Zz';
    const signUp = async (query: string) => {
      const principal = a().principal();
      a().authorizer.allow([grant(principal, 'account.register')]);
      const got = await a().call({
        operationId: 'registerUser',
        method: 'POST',
        path: `/api/v1/registrations${query}`,
        principal,
        key: `referral-sign-up-${String(Math.random()).slice(2)}`,
      });
      const userId = String(got.data.user_id);
      const [event] = await a().faults.transaction(
        async (tx) =>
          (
            await tx.query<{ event_version: number; payload_json: Record<string, unknown> }>(
              `SELECT event_version, payload_json FROM platform.outbox_events
              WHERE aggregate_id = $1 AND event_type = 'fixora.customer_identity.user_registered'`,
              [userId],
            )
          ).rows,
      );
      return { got, userId, event };
    };
    const none = await signUp('');
    const valid = await signUp(`?referral_reference=${reference}`);
    const malformed = await signUp('?referral_reference=not%20a%20reference');
    const repeated = await signUp(`?referral_reference=x&referral_reference=${reference}`);
    const shape = (r: Awaited<ReturnType<typeof signUp>>) =>
      JSON.stringify([
        r.got.status,
        Object.keys(r.got.data).sort(),
        r.got.data.account_status,
        r.got.data.version,
        r.got.headers.get('content-type'),
        r.got.headers.get('cache-control'),
      ]);
    expect(none.got.status).toBe(201);
    const headerNames = (r: Awaited<ReturnType<typeof signUp>>) => [...r.got.headers.keys()].sort();
    for (const other of [valid, malformed, repeated]) {
      expect(shape(other)).toBe(shape(none));
      expect(headerNames(other)).toEqual(headerNames(none));
    }
    // the answer never echoes the reference
    expect(JSON.stringify(valid.got.body)).not.toContain(reference);
    expect(valid.event).toEqual({
      event_version: 2,
      payload_json: {
        user_id: valid.userId,
        account_status: 'PENDING_VERIFICATION',
        user_version: 1,
        referral_reference: reference,
      },
    });
    for (const other of [none, malformed, repeated]) {
      expect(other.event?.event_version).toBe(2);
      expect(Object.keys(other.event?.payload_json ?? {}).sort()).toEqual([
        'account_status',
        'user_id',
        'user_version',
      ]);
    }

    // a replay with the same key and reference is the stored answer; a repeat registration with a
    // new key and a reference is the existing user and writes no second event (review m6)
    const principal = a().principal();
    a().authorizer.allow([grant(principal, 'account.register')]);
    const post = (key: string, query: string) =>
      a().call({
        operationId: 'registerUser',
        method: 'POST',
        path: `/api/v1/registrations${query}`,
        principal,
        key,
      });
    const first = await post('referral-replay-key-0001', `?referral_reference=${reference}`);
    // registered now: the self resource is the user
    a().authorizer.allow([
      grant(principal, 'account.register'),
      grant(principal, 'account.register', { type: 'user', id: String(first.data.user_id) }),
    ]);
    const replay = await post('referral-replay-key-0001', `?referral_reference=${reference}`);
    expect([first.status, replay.status]).toEqual([201, 201]);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.data).toEqual(first.data);
    const again = await post('referral-replay-key-0002', `?referral_reference=${reference}`);
    expect(again.status).toBe(200);
    expect(again.data.user_id).toBe(first.data.user_id);
    const events = await a().faults.transaction(
      async (tx) =>
        (
          await tx.query<{ n: string }>(
            `SELECT count(*) AS n FROM platform.outbox_events
              WHERE aggregate_id = $1 AND event_type = 'fixora.customer_identity.user_registered'`,
            [String(first.data.user_id)],
          )
        ).rows[0]?.n,
    );
    expect(Number(events)).toBe(1);
  });

  test('AC-02, AC-10; FIX-ID-005 D8: one transaction writes user, reference, profile, the automatic homeowner assignment, one audit row per change and the idempotency record', async () => {
    const principal = a().principal();
    a().authorizer.allow([grant(principal, 'account.register')]);
    const first = await a().call({
      operationId: 'registerUser',
      method: 'POST',
      path: '/api/v1/registrations',
      principal,
      key: 'registration-key-0001',
    });
    expect(first.status).toBe(201);
    expect(first.data).toMatchObject({ account_status: 'PENDING_VERIFICATION', version: 1 });
    const writes = a().recording.writes.at(-1);
    expect(writes?.tables).toEqual([
      'identity.auth_identity_references',
      'identity.role_assignments',
      'identity.user_profiles',
      'identity.users',
      'platform.audit_events',
      'platform.idempotency_records',
      'platform.outbox_events',
    ]);
    if (writes !== undefined) assertSingleDomainWrites(writes, { domain: 'identity' });
    const userId = first.data.user_id as string;
    // OD-ID-002-03: one active platform-scope assignment, recorded by the registration actor
    const roles = await a().admin.rows<{ id: string; scope_type: string }>(
      'SELECT id, scope_type FROM identity.role_assignments WHERE user_id = $1 AND revoked_at IS NULL',
      [userId],
    );
    expect(roles.map((row) => row.scope_type)).toEqual(['platform']);
    const audit = await readAuditEvents(a().database, { actorId: userId });
    expect(audit.map((row) => [row.actor_type, row.action, row.resource_id])).toEqual([
      ['user', 'identity.user.register', userId],
    ]);
    const system = await a().admin.rows<{ actor_type: string; action: string }>(
      'SELECT actor_type, action FROM platform.audit_events WHERE resource_id = $1',
      [roles[0]?.id ?? ''],
    );
    expect(system).toEqual([{ actor_type: 'system', action: 'identity.role_assignment.assign' }]);
  });

  test('AC-02: a replay returns the same user; a new key returns the existing user with 200 and writes no identity or audit row', async () => {
    const principal = a().principal();
    a().authorizer.allow([grant(principal, 'account.register')]);
    const post = (key: string) =>
      a().call({
        operationId: 'registerUser',
        method: 'POST',
        path: '/api/v1/registrations',
        principal,
        key,
      });
    const first = await post('registration-key-0002');
    expect(first.status).toBe(201);
    const userId = first.data.user_id as string;
    // registered now: the self resource is the user
    a().authorizer.allow([
      grant(principal, 'account.register'),
      grant(principal, 'account.register', { type: 'user', id: userId }),
    ]);
    const before = await rowCounts(a().admin);
    const replay = await post('registration-key-0002');
    expect(replay.status).toBe(201);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.data).toEqual(first.data);
    expect(await rowCounts(a().admin)).toEqual(before);
    const again = await post('registration-key-0003');
    expect(again.status).toBe(200);
    expect(again.data).toEqual(first.data);
    const after = await rowCounts(a().admin);
    expect(after.identity).toBe(before.identity);
    expect(after.audit).toBe(before.audit);
    expect(after.idempotency).toBe(before.idempotency + 1); // the new key's own record only
    expect(await mappedReferences(principal.subject)).toBe(1);
  });

  test('AC-02 race: concurrent registrations of one principal with different keys create one user', async () => {
    const principal = a().principal();
    a().authorizer.allow([grant(principal, 'account.register')]);
    const answers = await Promise.all(
      ['race-key-00000001', 'race-key-00000002', 'race-key-00000003'].map((key) =>
        a().call({
          operationId: 'registerUser',
          method: 'POST',
          path: '/api/v1/registrations',
          principal,
          key,
        }),
      ),
    );
    // the late arrivals resolve as the registered user and need the self resource; they either
    // registered before it existed (200 through the lock) or were refused before any work
    const ids = new Set(answers.filter((r) => r.status < 300).map((r) => r.data.user_id));
    expect(ids.size).toBe(1);
    expect(answers.filter((r) => r.status === 201)).toHaveLength(1);
    for (const answer of answers) {
      expect([200, 201, 403]).toContain(answer.status);
      if (answer.status === 403) expect(answer.code).toBe('AUTH_FORBIDDEN');
    }
    expect(await mappedReferences(principal.subject)).toBe(1);
  });

  test('AC-03: the request context and log line carry actor_id and never the subject; the audit actor is the internal user', async () => {
    const { principal, userId } = await register(a());
    a().sink.clear();
    a().authorizer.allow(selfGrants(principal, userId, SELF_SERVICE_KEYS));
    const accepted = await a().call({
      operationId: 'acceptTerms',
      method: 'POST',
      path: '/api/v1/me/terms-acceptances',
      principal,
      body: { document_type: 'terms_of_service', version: '2026-11-01' },
    });
    expect(accepted.status).toBe(201);
    const [line] = requestLines(a().sink);
    expect(line).toMatchObject({ actor_id: userId, auth_provider: 'fake', status: 201 });
    expect(line).not.toHaveProperty('auth_subject');
    // every record after the actor step (the domain line, the request transaction, the request
    // line) carries the actor; the first is the resolver's own read, before the actor is known
    const [resolution, ...rest] = a().sink.records;
    expect(resolution?.message).toBe('database transaction committed');
    expect(rest.map((record) => record.message)).toEqual([
      'identity command',
      'database transaction committed',
      'api request',
    ]);
    for (const record of rest) expect(record.actor_id).toBe(userId);
    expect(JSON.stringify(a().sink.records)).not.toContain(principal.subject);
    const audit = await readAuditEvents(a().database, { actorId: userId });
    expect(audit.map((row) => [row.actor_type, row.action])).toEqual([
      ['user', 'identity.user.register'],
      ['user', 'identity.terms.accept'],
    ]);
    expect(JSON.stringify(audit)).not.toContain(principal.subject);
    const bySubject = await a().admin.rows<{ n: string }>(
      "SELECT count(*)::text AS n FROM platform.audit_events WHERE concat_ws(' ', actor_id, resource_id, before_summary::text, after_summary::text, reason) LIKE '%' || $1 || '%'",
      [principal.subject],
    );
    expect(bySubject[0]?.n).toBe('0');
  });

  test('AC-04, AC-15: anonymous 401, an expired credential 401, unpermitted 403 and an unmapped principal 403, each with nothing written and no handler run', async () => {
    const { principal, userId } = await register(a());
    const stranger = a().principal();
    a().authorizer.allow([]);
    const before = await rowCounts(a().admin);
    const decisions = a().authorizer.decisions;
    const create = (input: { principal?: typeof principal; token?: string }) =>
      a().call({
        operationId: 'createHousehold',
        method: 'POST',
        path: '/api/v1/households',
        ...(input.principal === undefined ? {} : { principal: input.principal }),
      });
    const anonymous = await create({});
    expect([anonymous.status, anonymous.code]).toEqual([401, 'AUTH_REQUIRED']);
    const expired = await fetch(`${a().base}/api/v1/households`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${a().expiredToken}`,
        'idempotency-key': 'expired-key-0001',
      },
    });
    expect(expired.status).toBe(401);
    expect(((await expired.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_CREDENTIAL_EXPIRED',
    );
    const unmapped = await create({ principal: stranger });
    expect([unmapped.status, unmapped.code]).toEqual([403, 'API_ACTOR_NOT_REGISTERED']);
    // neither refusal reached the authoriser
    expect(a().authorizer.decisions).toBe(decisions);
    const denied = await create({ principal });
    expect([denied.status, denied.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(a().authorizer.decisions).toBe(decisions + 1);
    expect(await rowCounts(a().admin)).toEqual(before);
    const households = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM identity.household_members WHERE user_id = $1',
      [userId],
    );
    expect(households[0]?.n).toBe('0');
    const lines = requestLines(a().sink).slice(-3);
    expect(lines.map((line) => line.actor)).toEqual([undefined, 'unregistered', undefined]);
    expect(lines.at(-1)?.actor_id).toBe(userId);
  });

  test('AC-04: an unmapped principal is refused on every non-registration route, reads included', async () => {
    const stranger = a().principal();
    const before = await rowCounts(a().admin);
    for (const [operationId, method, path] of [
      ['getPermissions', 'GET', '/api/v1/me/permissions'],
      ['getEffectiveConsent', 'GET', '/api/v1/me/consents'],
      ['grantConsent', 'POST', '/api/v1/me/consents/marketing/grant'],
    ] as const) {
      const refused = await a().call({
        operationId,
        method,
        path,
        principal: stranger,
        ...(method === 'POST' ? { body: {} } : {}),
      });
      expect([refused.status, refused.code], operationId).toEqual([
        403,
        'API_ACTOR_NOT_REGISTERED',
      ]);
    }
    expect(await rowCounts(a().admin)).toEqual(before);
  });

  test('D16: GET /me answers registered false for an unmapped principal and the context once registered', async () => {
    const principal = a().principal();
    a().authorizer.allow([grant(principal, 'account.read')]);
    const unregistered = await a().call({
      operationId: 'getCurrentUserContext',
      method: 'GET',
      path: '/api/v1/me',
      principal,
    });
    expect([unregistered.status, unregistered.data]).toEqual([200, { registered: false }]);
    const { userId } = await register(a(), principal);
    a().authorizer.allow([grant(principal, 'account.read', { type: 'user', id: userId })]);
    const context = await a().call({
      operationId: 'getCurrentUserContext',
      method: 'GET',
      path: '/api/v1/me',
      principal,
    });
    expect(context.data).toEqual({
      registered: true,
      user_id: userId,
      account_status: 'PENDING_VERIFICATION',
      version: 1,
      households: [],
      // FIX-ID-005 D8: the automatic homeowner assignment's keys, in bytewise order
      permissions: (await a().application.queries.getPermissions(userId)).permissions,
    });
    expect(context.data.permissions).toEqual(expect.arrayContaining(['consent.read']));
  });

  test('a closed request body refuses unknown fields as "body", never echoing the key or its value to the client or the request log (review finding)', async () => {
    const { principal, userId } = await register(a());
    a().authorizer.allow(selfGrants(principal, userId, SELF_SERVICE_KEYS));
    const before = await rowCounts(a().admin);
    const refused = await a().call({
      operationId: 'acceptTerms',
      method: 'POST',
      path: '/api/v1/me/terms-acceptances',
      principal,
      body: {
        document_type: 'terms_of_service',
        version: '1',
        'jane.doe@example.org': 'value-not-echoed',
      },
    });
    expect([refused.status, refused.code]).toEqual([400, 'IDENTITY_REQUEST_INVALID']);
    expect((refused.body.error as { details: unknown }).details).toEqual({ fields: ['body'] });
    expect(JSON.stringify(refused.body)).not.toContain('value-not-echoed');
    expect(JSON.stringify(refused.body)).not.toContain('jane.doe');
    const line = requestLines(a().sink).at(-1);
    expect(line).toMatchObject({ error_code: 'IDENTITY_REQUEST_INVALID' });
    expect(JSON.stringify(line)).not.toContain('jane.doe');
    expect(await rowCounts(a().admin)).toEqual(before);
  });
});
