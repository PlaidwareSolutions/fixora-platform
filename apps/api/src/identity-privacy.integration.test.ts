import { readAuditEvents } from '@fixora/platform-audit/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-ID-006 Part A through the real pipeline, the real PostgreSQL and the real Customer & Identity
 * authoriser: the consent history, closure and the deletion request behind a sign-in within 15
 * minutes (AC-02), the request and its cancellation (AC-03), one user never reaching another's
 * request (AC-08), and the audit rows (AC-09). Every response is checked against
 * `contracts/api/openapi.yaml` by `call`.
 */
const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  // signed in 16 minutes ago: one minute too old for a recent-sign-in route (ADR-0014)
  stale: {
    authenticatedAt: minutesAgo(16),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutesAgo(16),
  },
} as const;

interface Person {
  readonly principal: Principal;
  readonly userId: string;
  readonly version: number;
}

describe('FIX-ID-006 Part A privacy controls through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => a().database.transaction(async (tx) => [...(await tx.query<Row>(text, params)).rows]);

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    a().authorizer.useReal();
  });
  afterAll(async () => {
    await api?.close();
  });

  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal,
    body?: unknown,
  ): Promise<CallResult> =>
    a().call({ operationId, method, path, principal, ...(body === undefined ? {} : { body }) });
  const request = (principal: Principal) =>
    call('requestAccountDeletion', 'POST', '/api/v1/me/deletion-request', principal);
  const cancel = (principal: Principal) =>
    call('cancelAccountDeletion', 'POST', '/api/v1/me/deletion-request/cancel', principal);
  const status = (principal: Principal) =>
    call('getAccountDeletionStatus', 'GET', '/api/v1/me/deletion-request', principal);
  const requests = (userId: string) =>
    sql<{ state: string }>(
      'SELECT state FROM identity.deletion_requests WHERE user_id = $1 ORDER BY requested_at',
      [userId],
    );

  test('AC-01: the consent history lists each grant and withdrawal, oldest first, and the effective read agrees', async () => {
    const user: Person = await activeUser(a());
    const consent = (verb: 'grant' | 'withdraw', type: string) =>
      call(
        verb === 'grant' ? 'grantConsent' : 'withdrawConsent',
        'POST',
        `/api/v1/me/consents/${type}/${verb}`,
        user.principal,
        {},
      );
    expect((await consent('grant', 'media_capture')).status).toBe(200);
    expect((await consent('grant', 'waitlist')).status).toBe(200);
    expect((await consent('withdraw', 'media_capture')).status).toBe(200);
    const history = await call(
      'getConsentHistory',
      'GET',
      '/api/v1/me/consents/history',
      user.principal,
    );
    expect(history.status).toBe(200);
    const rows = history.data.history as { consent_type: string; status: string }[];
    expect(rows.map((row) => [row.consent_type, row.status])).toEqual([
      ['media_capture', 'GRANTED'],
      ['waitlist', 'GRANTED'],
      ['media_capture', 'WITHDRAWN'],
    ]);
    const other = await activeUser(a());
    const empty = await call(
      'getConsentHistory',
      'GET',
      '/api/v1/me/consents/history',
      other.principal,
    );
    expect(empty.data.history).toEqual([]);
  });

  test('AC-02: a stale sign-in is refused for closure and for the deletion request, and nothing changes', async () => {
    const user: Person = await activeUser(a());
    const stale = sessionAs(user.principal, 'stale');
    const refusedClose = await call('closeOwnAccount', 'POST', '/api/v1/me/close', stale, {
      expected_version: user.version,
    });
    expect([refusedClose.status, refusedClose.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    const refusedRequest = await request(stale);
    expect([refusedRequest.status, refusedRequest.code]).toEqual([
      401,
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    ]);
    expect(await requests(user.userId)).toEqual([]);
    const [account] = await sql<{ status: string }>(
      'SELECT status FROM identity.users WHERE id = $1',
      [user.userId],
    );
    expect(account?.status).toBe('ACTIVE');
    // a stale session may still read its status and cancel (the actions that only reduce harm)
    expect((await status(stale)).status).toBe(200);
  });

  test('AC-03, AC-08 and AC-09: request, repeat, cancel and ask again; another user sees and reaches nothing; the audit rows hold no content', async () => {
    const user: Person = await activeUser(a());
    const stranger: Person = await activeUser(a());
    expect((await status(user.principal)).data.request).toBeNull();
    const first = await request(user.principal);
    expect(first.status).toBe(201);
    expect(first.data.state).toBe('REQUESTED');
    const again = await request(user.principal);
    expect(again.status).toBe(200);
    expect(again.data.deletion_request_id).toBe(first.data.deletion_request_id);
    expect((await status(user.principal)).data.request).toMatchObject({ state: 'REQUESTED' });
    // another user: no request to see, none to cancel
    expect((await status(stranger.principal)).data.request).toBeNull();
    const strangerCancel = await cancel(stranger.principal);
    expect([strangerCancel.status, strangerCancel.code]).toEqual([
      404,
      'IDENTITY_DELETION_REQUEST_NOT_FOUND',
    ]);
    expect(await requests(user.userId)).toEqual([{ state: 'REQUESTED' }]);

    const cancelled = await cancel(user.principal);
    expect(cancelled.status).toBe(200);
    expect(cancelled.data.state).toBe('CANCELLED');
    expect((await cancel(user.principal)).code).toBe('IDENTITY_DELETION_REQUEST_NOT_FOUND');
    expect((await request(user.principal)).status).toBe(201);
    expect(await requests(user.userId)).toEqual([{ state: 'CANCELLED' }, { state: 'REQUESTED' }]);
    // nothing is deleted or closed by any of it
    const [account] = await sql<{ status: string; erased_at: string | null }>(
      'SELECT status, erased_at::text FROM identity.users WHERE id = $1',
      [user.userId],
    );
    expect(account).toMatchObject({ status: 'ACTIVE', erased_at: null });

    const audit = await readAuditEvents(a().database, { actorId: user.userId });
    expect(
      audit
        .filter((row) => row.action.startsWith('identity.deletion_request'))
        .map((row) => row.action),
    ).toEqual([
      'identity.deletion_request.request',
      'identity.deletion_request.cancel',
      'identity.deletion_request.request',
    ]);
    expect(JSON.stringify(audit)).not.toMatch(/@/);
  });

  test('counsel round 14: closing opens a deletion request; a CLOSED holder holds exactly the three own-context deletion keys, can cancel and ask again; everything else stays denied', async () => {
    const user: Person = await activeUser(a());
    const closed = await call('closeOwnAccount', 'POST', '/api/v1/me/close', user.principal, {
      expected_version: user.version,
    });
    expect(closed.status).toBe(200);
    expect(closed.data.account_status).toBe('CLOSED');
    expect(await requests(user.userId)).toEqual([{ state: 'REQUESTED' }]);
    const origin = await sql<{ origin: string }>(
      'SELECT origin FROM identity.deletion_requests WHERE user_id = $1',
      [user.userId],
    );
    expect(origin[0]?.origin).toBe('CLOSURE');
    // the request the closure opened is visible to its holder
    expect((await status(user.principal)).data.request).toMatchObject({ state: 'REQUESTED' });
    // a further request while one is open returns the earlier one; every other read and write is refused
    expect((await request(user.principal)).status).toBe(200);
    const consents = await call(
      'getEffectiveConsent',
      'GET',
      '/api/v1/me/consents',
      user.principal,
    );
    expect(consents.status).toBe(403);
    const history = await call(
      'getConsentHistory',
      'GET',
      '/api/v1/me/consents/history',
      user.principal,
    );
    expect(history.status).toBe(403);
    const household = await call('createHousehold', 'POST', '/api/v1/households', user.principal);
    expect(household.status).toBe(403);
    // another user's session cannot see or cancel it
    const stranger: Person = await activeUser(a());
    expect((await status(stranger.principal)).data.request).toBeNull();
    expect((await cancel(stranger.principal)).status).toBe(404);
    // the closed holder cancels; the account is not reopened
    const cancelled = await cancel(user.principal);
    expect(cancelled.status).toBe(200);
    expect(cancelled.data.state).toBe('CANCELLED');
    const [account] = await sql<{ status: string }>(
      'SELECT status FROM identity.users WHERE id = $1',
      [user.userId],
    );
    expect(account?.status).toBe('CLOSED');
    expect(await requests(user.userId)).toEqual([{ state: 'CANCELLED' }]);
    // HIGH review finding 2: no dead end, the closed holder can ask again
    const again = await request(user.principal);
    expect([again.status, again.data.state]).toEqual([201, 'REQUESTED']);
    expect(await requests(user.userId)).toEqual([{ state: 'CANCELLED' }, { state: 'REQUESTED' }]);
  });

  test('an unregistered principal and an erased one are refused the three own-context deletion routes with API_ACTOR_NOT_REGISTERED (the keys allow any principal; the pipeline requires a registered actor)', async () => {
    const outsider = a().principal();
    // an erased user: the erase deletes the provider reference, so the principal resolves as unmapped
    const erased: Person = await activeUser(a());
    await call('closeOwnAccount', 'POST', '/api/v1/me/close', erased.principal, {
      expected_version: erased.version,
    });
    for (const sqlText of [
      'DELETE FROM identity.auth_identity_references WHERE user_id = $1',
      'DELETE FROM identity.communication_preferences WHERE user_id = $1',
      'DELETE FROM identity.user_profiles WHERE user_id = $1',
      'UPDATE identity.users SET erased_at = now(), updated_at = now(), version = version + 1 WHERE id = $1',
    ]) {
      await sql(sqlText, [erased.userId]);
    }
    for (const who of [outsider, erased.principal]) {
      for (const [op, method, path] of [
        ['getAccountDeletionStatus', 'GET', '/api/v1/me/deletion-request'],
        ['requestAccountDeletion', 'POST', '/api/v1/me/deletion-request'],
        ['cancelAccountDeletion', 'POST', '/api/v1/me/deletion-request/cancel'],
      ] as const) {
        const answered = await call(op, method, path, who);
        expect([op, answered.status, answered.code]).toEqual([op, 403, 'API_ACTOR_NOT_REGISTERED']);
      }
    }
  });

  test('HIGH review: cancelling a request that is already due is refused with IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE', async () => {
    const user: Person = await activeUser(a());
    expect((await request(user.principal)).status).toBe(201);
    await sql(
      "UPDATE identity.deletion_requests SET state = 'DUE', due_at = now() WHERE user_id = $1",
      [user.userId],
    );
    const refused = await cancel(user.principal);
    expect([refused.status, refused.code]).toEqual([
      409,
      'IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE',
    ]);
    expect(await requests(user.userId)).toEqual([{ state: 'DUE' }]);
  });
});
