import { createApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { CREDENTIAL_REVIEW_PERMISSION, DIAGNOSIS_REVIEW_PERMISSION } from './access';
import { loadAccess } from './load-access';
import { scriptedProvider, testServices } from './test-services';

/**
 * The shell's one server read through the real `@fixora/api-client` and the real session
 * controller, over a recording `fetch` that answers with the API's envelopes (AC-01, AC-04, AC-05,
 * AC-11).
 */
const KEY = '11111111-1111-4111-8111-111111111111';
const META = { request_id: KEY, correlation_id: KEY };
const CREDENTIAL = 'credential.for.test';

interface Seen {
  readonly url: string;
  readonly headers: Record<string, string>;
}

function api(
  responses: (Response | Error)[],
  credential: () => string | undefined = () => CREDENTIAL,
) {
  const seen: Seen[] = [];
  const fetchFn = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    seen.push({
      url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    const next = responses.shift();
    if (next === undefined) throw new Error('no scripted response');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  const client = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'operations-web', version: 't', buildId: 't' },
    credential,
    fetch: fetchFn,
  });
  return { client, seen };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const ok = (data: unknown): Response => json(200, { data, meta: META });
const problem = (status: number, code: string): Response =>
  json(status, { error: { code, message: 'text', retryable: false, details: {} } });

const QUEUE = { reviews: [] };
const STAFF = {
  registered: true,
  account_status: 'ACTIVE',
  households: [],
  permissions: [DIAGNOSIS_REVIEW_PERMISSION],
};

async function signedIn(restore: 'signed_in' | 'signed_out' = 'signed_in') {
  const parts = testServices(scriptedProvider({ restore: () => Promise.resolve(restore) }));
  await parts.session.restore();
  return parts;
}

describe('loadAccess', () => {
  it('asks the context then the first staff-only read, with the bearer credential and the app identity, and grants staff', async () => {
    const { session } = await signedIn();
    const { client, seen } = api([ok(STAFF), ok(QUEUE)]);
    const access = await loadAccess(client, session);
    expect(access).toMatchObject({ phase: 'granted' });
    expect(seen).toHaveLength(2);
    expect(seen[0]?.url).toBe('https://api.example.test/api/v1/me');
    // FIX-SEC-004 D7 (H-10): the queue declares the staff rules, /me cannot
    expect(seen[1]?.url).toBe('https://api.example.test/api/v1/manage/diagnostic-reviews');
    expect(seen[1]?.headers.authorization).toBe(`Bearer ${CREDENTIAL}`);
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${CREDENTIAL}`);
    expect(seen[0]?.headers['x-fixora-client']).toBe('operations-web');
    expect(seen[0]?.url).not.toContain(CREDENTIAL);
  });

  it('denies a homeowner session from the server list', async () => {
    const { session } = await signedIn();
    const { client } = api([
      ok({ ...STAFF, permissions: ['account.read', 'diagnostic.create'], households: [] }),
    ]);
    expect(await loadAccess(client, session)).toEqual({ phase: 'denied', state: 'forbidden' });
  });

  it('renews a refused credential once and then grants', async () => {
    const { session } = await signedIn();
    const { client, seen } = api([problem(401, 'AUTH_CREDENTIAL_EXPIRED'), ok(STAFF), ok(QUEUE)]);
    expect(await loadAccess(client, session)).toMatchObject({ phase: 'granted' });
    expect(seen).toHaveLength(3);
    expect(session.getState().status).toBe('signed_in');
  });

  it('marks the session expired when the credential stays refused, and stops after one resend', async () => {
    const { session } = await signedIn();
    const { client, seen } = api([
      problem(401, 'AUTH_CREDENTIAL_EXPIRED'),
      problem(401, 'AUTH_CREDENTIAL_EXPIRED'),
    ]);
    const access = await loadAccess(client, session);
    expect(access).toMatchObject({ phase: 'denied', state: 'session_expired' });
    expect(seen).toHaveLength(2);
    expect(session.getState().status).toBe('session_expired');
  });

  it('shows the missing second factor as its own state and leaves the session signed in', async () => {
    const { session } = await signedIn();
    const { client, seen } = api([problem(401, 'AUTH_MULTI_FACTOR_REQUIRED')]);
    // the shared status mapping reads a 401 as an expired credential; the app's own rule wins
    const access = await loadAccess(client, session);
    expect(access).toMatchObject({ phase: 'denied', state: 'second_factor_required' });
    expect(seen).toHaveLength(1); // no renewal, no resend
    expect(session.getState().status).toBe('signed_in');
  });

  it('learns a missing second factor from the staff-only read, never shows the shell (AC-05)', async () => {
    const { session } = await signedIn();
    const { client, seen } = api([ok(STAFF), problem(401, 'AUTH_MULTI_FACTOR_REQUIRED')]);
    const access = await loadAccess(client, session);
    expect(access).toMatchObject({ phase: 'denied', state: 'second_factor_required' });
    expect(seen).toHaveLength(2); // no renewal of the staff read
    expect(session.getState().status).toBe('signed_in');
  });

  it('a session past the staff limit is not renewed and ends the access (FIX-SEC-004)', async () => {
    const { session } = await signedIn();
    const { client, seen } = api([ok(STAFF), problem(401, 'AUTH_SESSION_TOO_OLD')]);
    const access = await loadAccess(client, session);
    expect(access).toMatchObject({ phase: 'denied', state: 'session_expired' });
    expect(seen).toHaveLength(2); // renewing the same session cannot cure its age
  });

  it.each([
    ['the server being down', () => problem(503, 'DATABASE_UNAVAILABLE'), 'unavailable'],
    ['a refusal by the server', () => problem(403, 'AUTH_FORBIDDEN'), 'forbidden'],
  ] as const)(
    'a staff read failing on %s denies, even after the context granted',
    async (_label, make, state) => {
      const { session } = await signedIn();
      const { client } = api([ok(STAFF), make()]);
      expect(await loadAccess(client, session)).toMatchObject({ phase: 'denied', state });
    },
  );

  it.each([
    ['the server being down', () => problem(503, 'AUTH_AUTHORIZER_UNAVAILABLE'), 'unavailable'],
    ['the network failing', () => new Error('offline'), 'offline'],
    ['a malformed answer', () => new Response('<html>', { status: 200 }), 'unexpected'],
    ['an unknown server error', () => problem(500, 'INTERNAL_UNEXPECTED'), 'unexpected'],
    ['a rate limit', () => problem(429, 'RATE_LIMITED'), 'rate_limited'],
    ['the API deadline', () => problem(504, 'API_REQUEST_TIMEOUT'), 'timeout'],
    ['a refusal by the server', () => problem(403, 'AUTH_FORBIDDEN'), 'forbidden'],
  ] as const)('denies on %s', async (_label, make, state) => {
    const { session } = await signedIn();
    const { client } = api([make()]);
    expect(await loadAccess(client, session)).toMatchObject({ phase: 'denied', state });
  });

  it('a credential-only reviewer is checked with the credential queue, never the diagnosis queue (founder round 32)', async () => {
    const { session } = await signedIn();
    const { client, seen } = api([
      ok({ ...STAFF, permissions: [CREDENTIAL_REVIEW_PERMISSION] }),
      ok({ items: [], next_after: null }),
    ]);
    expect(await loadAccess(client, session)).toMatchObject({
      phase: 'granted',
      permissions: [CREDENTIAL_REVIEW_PERMISSION],
    });
    expect(seen).toHaveLength(2);
    expect(seen[1]?.url).toBe(
      'https://api.example.test/api/v1/manage/technician-activation-reviews?limit=1',
    );
    expect(seen.some((s) => s.url.includes('diagnostic'))).toBe(false);
  });

  it('a holder of both keys is checked with the diagnosis queue, as before', async () => {
    const { session } = await signedIn();
    const { client, seen } = api([
      ok({ ...STAFF, permissions: [CREDENTIAL_REVIEW_PERMISSION, DIAGNOSIS_REVIEW_PERMISSION] }),
      ok(QUEUE),
    ]);
    expect(await loadAccess(client, session)).toMatchObject({ phase: 'granted' });
    expect(seen[1]?.url).toBe('https://api.example.test/api/v1/manage/diagnostic-reviews');
  });

  it.each([
    ['a missing second factor', 'AUTH_MULTI_FACTOR_REQUIRED', 401, 'second_factor_required'],
    ['a session past the staff limit', 'AUTH_SESSION_TOO_OLD', 401, 'session_expired'],
    ['a refusal by the server', 'AUTH_FORBIDDEN', 403, 'forbidden'],
  ] as const)(
    'the credential admission read failing on %s denies a credential-only reviewer',
    async (_label, code, status, state) => {
      const { session } = await signedIn();
      const { client, seen } = api([
        ok({ ...STAFF, permissions: [CREDENTIAL_REVIEW_PERMISSION] }),
        problem(status, code),
      ]);
      expect(await loadAccess(client, session)).toMatchObject({ phase: 'denied', state });
      expect(seen).toHaveLength(2);
    },
  );

  it('a staff account with neither key is refused after the context alone', async () => {
    const { session } = await signedIn();
    const { client, seen } = api([ok({ ...STAFF, permissions: ['credential.verify'] })]);
    expect(await loadAccess(client, session)).toEqual({ phase: 'denied', state: 'forbidden' });
    expect(seen).toHaveLength(1);
  });

  it('a client-side timeout is the timeout state', async () => {
    const { session } = await signedIn();
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const client = createApiClient({
      baseUrl: 'https://api.example.test',
      client: { app: 'operations-web', version: 't', buildId: 't' },
      credential: () => CREDENTIAL,
      timeoutMs: 1,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(abort);
          });
        }),
    });
    expect(await loadAccess(client, session)).toMatchObject({ phase: 'denied', state: 'timeout' });
  });

  it('signed out, the session yields no credential, so the client sends none', async () => {
    const { session } = await signedIn('signed_out');
    expect(session.getState().status).toBe('signed_out');
    const { client, seen } = api([ok(STAFF)], () => undefined);
    await client.call('getCurrentUserContext', {});
    expect(seen[0]?.headers.authorization).toBeUndefined();
    expect(await session.credential()).toBeUndefined();
  });
});
