import { describe, expect, it, vi } from 'vitest';

import { FORWARDED_OPERATION_IDS, FORWARDED_OPERATIONS } from './forwarded-operations';
import { MANAGEMENT_SESSION_COOKIE, createManagementStaffSessionLayer } from './staff-session';

const ORIGIN = 'http://127.0.0.1:5600';
const API = 'http://127.0.0.1:5601';
const PROVIDER = 'http://127.0.0.1:5602';
const SECRET = 'fixture-stytch-secret-0000';

const ENV = {
  NODE_ENV: 'test',
  APP_ENV: 'development',
  SERVICE_NAME: 'management-web',
  SERVICE_VERSION: 'test',
  PUBLIC_APP_ENV: 'development',
  PUBLIC_AUTH_PROVIDER: 'stytch',
  PUBLIC_API_BASE_URL: API,
  STAFF_APP_ORIGIN: ORIGIN,
  STYTCH_PROJECT_ID: 'fixture-project-0000',
  STYTCH_SECRET: SECRET,
  STYTCH_ENV: 'test',
  STAFF_PROVIDER_API_ORIGIN: PROVIDER,
} as const;

function recordingFetch() {
  const urls: string[] = [];
  const fetch = vi.fn((url: string) => {
    urls.push(url);
    const body = url.endsWith('/v1/otps/email/send')
      ? { email_id: 'email-test-1' }
      : { data: { registered: false }, meta: {} };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
  return { urls, fetch: fetch as unknown as typeof globalThis.fetch };
}

describe('the management backend-for-frontend composition (FIX-SEC-005 D2, D7, D12)', () => {
  it('is absent without the identity provider, and with the development fixture', () => {
    expect(
      createManagementStaffSessionLayer({ ...ENV, PUBLIC_AUTH_PROVIDER: 'none' }),
    ).toBeUndefined();
    expect(
      createManagementStaffSessionLayer({ ...ENV, PUBLIC_AUTH_PROVIDER: 'fixture' }),
    ).toBeUndefined();
  });

  it('refuses to start without a server key, naming the key and never a value', () => {
    for (const key of [
      'STYTCH_PROJECT_ID',
      'STYTCH_SECRET',
      'STYTCH_ENV',
      'STAFF_APP_ORIGIN',
    ] as const) {
      let thrown: unknown;
      try {
        createManagementStaffSessionLayer({ ...ENV, [key]: undefined });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, key).toBeInstanceOf(Error);
      expect(String(thrown)).toContain(key);
      expect(String(thrown)).not.toContain(SECRET);
    }
  });

  it('replaces the provider host only on a local development process, never a deployed one (M10, MINOR-1)', () => {
    const staging = {
      ...ENV,
      APP_ENV: 'staging',
      PUBLIC_APP_ENV: 'staging',
      PUBLIC_API_BASE_URL: 'https://api.example.test',
      STAFF_APP_ORIGIN: 'https://manage.example.test',
    } as const;
    const cases = [
      { name: 'development, local', env: ENV, refused: false },
      {
        name: 'development, deployed',
        env: { ...ENV, RAILWAY_ENVIRONMENT_ID: 'env-1' },
        refused: true,
      },
      {
        name: 'development, deployed (commit marker)',
        env: { ...ENV, RAILWAY_GIT_COMMIT_SHA: 'abc' },
        refused: true,
      },
      { name: 'staging, local', env: staging, refused: true },
      { name: 'staging, deployed', env: { ...staging, RAILWAY_PROJECT_ID: 'p-1' }, refused: true },
    ];
    for (const { name, env, refused } of cases) {
      const run = () => createManagementStaffSessionLayer(env);
      if (refused) expect(run, name).toThrow(/STAFF_PROVIDER_API_ORIGIN is refused/);
      else expect(run, name).not.toThrow();
    }
    // an empty marker is not a marker; without the key a deployed Development service starts
    expect(() =>
      createManagementStaffSessionLayer({ ...ENV, RAILWAY_SERVICE_ID: '' }),
    ).not.toThrow();
    expect(() =>
      createManagementStaffSessionLayer({
        ...ENV,
        RAILWAY_ENVIRONMENT_ID: 'env-1',
        STAFF_PROVIDER_API_ORIGIN: undefined,
      }),
    ).not.toThrow();
    // the loopback-only restriction of the adapter still holds locally
    expect(() =>
      createManagementStaffSessionLayer({
        ...ENV,
        STAFF_PROVIDER_API_ORIGIN: 'https://evil.example',
      }),
    ).toThrow(TypeError);
  });

  it('wires the provider, the cookie, the origin check and the API origin as configured', async () => {
    const { urls, fetch } = recordingFetch();
    const layer = createManagementStaffSessionLayer(ENV, fetch);
    expect(layer).toBeDefined();
    const sent = await layer?.session(
      new Request(`${ORIGIN}/session/email-code`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'staff@example.test' }),
      }),
    );
    expect(sent?.headers.get('set-cookie')).toMatch(
      new RegExp(`^${MANAGEMENT_SESSION_COOKIE}=[A-Za-z0-9_-]{43}; Path=/;`),
    );
    expect(urls).toEqual([`${PROVIDER}/v1/otps/email/send`]);
    const foreign = await layer?.session(
      new Request(`${ORIGIN}/session/sign-out`, {
        method: 'POST',
        headers: { origin: 'http://127.0.0.1:5609', 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    expect(foreign?.status).toBe(403);
    await layer?.forward(new Request(`${ORIGIN}/api/v1/me`));
    expect(urls.at(-1)).toBe(`${API}/api/v1/me`);
  });

  it('forwards the three operations of this app, each with its contract method and path', () => {
    expect(FORWARDED_OPERATIONS).toHaveLength(FORWARDED_OPERATION_IDS.length);
    expect(FORWARDED_OPERATIONS).toContainEqual({ method: 'GET', path: '/api/v1/me' });
    for (const operation of FORWARDED_OPERATIONS) expect(operation.path).toMatch(/^\/api\/v1\//);
  });
});
