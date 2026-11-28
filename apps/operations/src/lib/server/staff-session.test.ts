import { describe, expect, it, vi } from 'vitest';

import { FORWARDED_OPERATION_IDS, FORWARDED_OPERATIONS } from './forwarded-operations';
import { OPERATIONS_SESSION_COOKIE, createOperationsStaffSessionLayer } from './staff-session';

const ORIGIN = 'http://127.0.0.1:5600';
const API = 'http://127.0.0.1:5601';
const PROVIDER = 'http://127.0.0.1:5602';
const SECRET = 'fixture-stytch-secret-0000';

const ENV = {
  NODE_ENV: 'test',
  APP_ENV: 'development',
  SERVICE_NAME: 'operations-web',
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

describe('the operations backend-for-frontend composition (FIX-SEC-005 D2, D7, D12)', () => {
  it('is absent without the identity provider, and with the development fixture', () => {
    expect(
      createOperationsStaffSessionLayer({ ...ENV, PUBLIC_AUTH_PROVIDER: 'none' }),
    ).toBeUndefined();
    expect(
      createOperationsStaffSessionLayer({ ...ENV, PUBLIC_AUTH_PROVIDER: 'fixture' }),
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
        createOperationsStaffSessionLayer({ ...ENV, [key]: undefined });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, key).toBeInstanceOf(Error);
      expect(String(thrown)).toContain(key);
      expect(String(thrown)).not.toContain(SECRET);
    }
  });

  it('replaces the provider host only on a development process (M10)', () => {
    expect(() =>
      createOperationsStaffSessionLayer({
        ...ENV,
        APP_ENV: 'staging',
        PUBLIC_APP_ENV: 'staging',
        PUBLIC_API_BASE_URL: 'https://api.example.test',
        STAFF_APP_ORIGIN: 'https://ops.example.test',
      }),
    ).toThrow(/STAFF_PROVIDER_API_ORIGIN is refused/);
    expect(() =>
      createOperationsStaffSessionLayer({
        ...ENV,
        STAFF_PROVIDER_API_ORIGIN: 'https://evil.example',
      }),
    ).toThrow(TypeError);
  });

  it('wires the provider, the cookie, the origin check and the API origin as configured', async () => {
    const { urls, fetch } = recordingFetch();
    const layer = createOperationsStaffSessionLayer(ENV, fetch);
    expect(layer).toBeDefined();
    const sent = await layer?.session(
      new Request(`${ORIGIN}/session/email-code`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'staff@example.test' }),
      }),
    );
    expect(sent?.headers.get('set-cookie')).toMatch(
      new RegExp(`^${OPERATIONS_SESSION_COOKIE}=[A-Za-z0-9_-]{43}; Path=/;`),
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

  it('forwards the nine operations of this app, each with its contract method and path', () => {
    expect(FORWARDED_OPERATIONS).toHaveLength(FORWARDED_OPERATION_IDS.length);
    expect(FORWARDED_OPERATIONS).toContainEqual({ method: 'GET', path: '/api/v1/me' });
    for (const operation of FORWARDED_OPERATIONS) expect(operation.path).toMatch(/^\/api\/v1\//);
  });
});
