import { AUTH_AUTHORIZER_UNAVAILABLE } from '@fixora/platform-auth';
import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type IdentityApi,
  SELF_SERVICE_KEYS,
  activeUser,
  grant,
  register,
  rowCounts,
  selfGrants,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * The FIX-ID-002 failure tests (requirement, Failure Tests; plan section 1.5) through the real
 * pipeline and the real PostgreSQL: the authoriser unavailable (503, nothing written), the identity
 * provider or the actor lookup unavailable (503, never anonymous or unregistered), the database
 * unavailable, a failure after the audit write (neither the change, nor the audit row, nor the
 * idempotency record commits), and a replay while the first request still runs
 * (`IDEMPOTENCY_REQUEST_IN_PROGRESS`, 409).
 */
describe('FIX-ID-002 failure paths through the API', () => {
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
  });

  afterEach(() => {
    a().faults.unavailable(undefined);
    a().faults.onStatement(undefined);
    a().faults.beforeCommit(undefined);
    a().resolver.fail(undefined);
    a().provider.setAvailable();
  });

  test('the authoriser unavailable: 503 AUTH_AUTHORIZER_UNAVAILABLE, retryable, nothing written', async () => {
    const account = await activeUser(a());
    a().authorizer.fail(new Error('authoriser down'));
    const before = await rowCounts(a().admin);
    const refused = await a().call({
      operationId: 'createHousehold',
      method: 'POST',
      path: '/api/v1/households',
      principal: account.principal,
    });
    expect([refused.status, refused.code]).toEqual([503, AUTH_AUTHORIZER_UNAVAILABLE.code]);
    expect((refused.body.error as { retryable: boolean }).retryable).toBe(true);
    expect(await rowCounts(a().admin)).toEqual(before);
  });

  test('the identity provider unavailable: 503 AUTH_PROVIDER_UNAVAILABLE, never anonymous', async () => {
    const account = await activeUser(a());
    a().provider.setUnavailable(new Error('provider down'));
    const refused = await a().call({
      operationId: 'getCurrentUserContext',
      method: 'GET',
      path: '/api/v1/me',
      principal: account.principal,
    });
    expect([refused.status, refused.code]).toEqual([503, 'AUTH_PROVIDER_UNAVAILABLE']);
  });

  test('the actor lookup unavailable: 503 DATABASE_UNAVAILABLE, never read as unregistered, and nothing written', async () => {
    const principal = a().principal();
    a().authorizer.allow([grant(principal, 'account.read'), grant(principal, 'account.register')]);
    a().faults.unavailable(new AppError(DATABASE_UNAVAILABLE));
    const me = await a().call({
      operationId: 'getCurrentUserContext',
      method: 'GET',
      path: '/api/v1/me',
      principal,
    });
    expect([me.status, me.code]).toEqual([503, 'DATABASE_UNAVAILABLE']);
    expect(me.body.data).toBeUndefined(); // never { registered: false }
    const registration = await a().call({
      operationId: 'registerUser',
      method: 'POST',
      path: '/api/v1/registrations',
      principal,
    });
    expect([registration.status, registration.code]).toEqual([503, 'DATABASE_UNAVAILABLE']);
    a().faults.unavailable(undefined);
    expect(
      await a().admin.rows(
        'SELECT user_id FROM identity.auth_identity_references WHERE provider = $1 AND subject = $2',
        ['fake', principal.subject],
      ),
    ).toEqual([]);
  });

  test('the request transaction unavailable after the actor step: 503, nothing written', async () => {
    const account = await activeUser(a());
    a().authorizer.allow(selfGrants(account.principal, account.userId, SELF_SERVICE_KEYS));
    // the actor lookup succeeds; the first statement of the request transaction fails
    a().faults.onStatement((sql) => {
      if (sql.includes('platform.idempotency_records')) throw new AppError(DATABASE_UNAVAILABLE);
    });
    const before = await rowCounts(a().admin);
    const refused = await a().call({
      operationId: 'grantConsent',
      method: 'POST',
      path: '/api/v1/me/consents/waitlist/grant',
      principal: account.principal,
      body: {},
    });
    expect([refused.status, refused.code]).toEqual([503, 'DATABASE_UNAVAILABLE']);
    a().faults.onStatement(undefined);
    expect(await rowCounts(a().admin)).toEqual(before);
  });

  test('a failure after the audit write rolls back the change, the audit row and the idempotency record; the same key then applies once', async () => {
    const principal = a().principal();
    a().authorizer.allow([grant(principal, 'account.register')]);
    let auditWritten = false;
    a().faults.onStatement((sql) => {
      if (sql.includes('INSERT INTO platform.audit_events')) auditWritten = true;
    });
    a().faults.beforeCommit(() => {
      if (auditWritten) throw new Error('injected failure after the audit write');
    });
    const before = await rowCounts(a().admin);
    const failed = await a().call({
      operationId: 'registerUser',
      method: 'POST',
      path: '/api/v1/registrations',
      principal,
      key: 'after-audit-key-0001',
    });
    expect([failed.status, failed.code]).toEqual([500, 'INTERNAL_UNEXPECTED']);
    expect(auditWritten).toBe(true);
    expect(await rowCounts(a().admin)).toEqual(before);
    a().faults.onStatement(undefined);
    a().faults.beforeCommit(undefined);
    const retried = await a().call({
      operationId: 'registerUser',
      method: 'POST',
      path: '/api/v1/registrations',
      principal,
      key: 'after-audit-key-0001',
    });
    expect(retried.status).toBe(201);
    expect(retried.headers.get('idempotency-replayed')).toBeNull();
    const after = await rowCounts(a().admin);
    // one audit row per change: the registration and its automatic assignment (FIX-ID-005 D8)
    expect(after.audit).toBe(before.audit + 2);
    expect(after.idempotency).toBe(before.idempotency + 1);
  });

  test('a replay while the first request still runs answers IDEMPOTENCY_REQUEST_IN_PROGRESS (409); the first then commits once and replays', async () => {
    const { principal, userId } = await register(a());
    a().authorizer.allow(selfGrants(principal, userId, SELF_SERVICE_KEYS));
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let armed = true;
    a().faults.onStatement(async (sql) => {
      if (armed && sql.includes('INSERT INTO platform.audit_events')) {
        armed = false;
        reached();
        await held;
      }
    });
    const body = { document_type: 'terms_of_service', version: '2026-11-01' };
    const send = () =>
      a().call({
        operationId: 'acceptTerms',
        method: 'POST',
        path: '/api/v1/me/terms-acceptances',
        principal,
        key: 'in-progress-key-0001',
        body,
      });
    const first = send();
    await holding;
    const second = await send();
    expect([second.status, second.code]).toEqual([409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS']);
    expect((second.body.error as { retryable: boolean }).retryable).toBe(true);
    release();
    const committed = await first;
    expect(committed.status).toBe(201);
    a().faults.onStatement(undefined);
    const replay = await send();
    expect(replay.status).toBe(201);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect(replay.data).toEqual(committed.data);
    const terms = await a().admin.rows<{ n: string }>(
      'SELECT count(*)::text AS n FROM identity.terms_acceptances WHERE user_id = $1',
      [userId],
    );
    expect(terms[0]?.n).toBe('1');
  });
});
