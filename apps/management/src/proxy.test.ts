import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { config, proxy } from './proxy';

/** The matcher decides which paths carry the security headers (review M4). */
const source = config.matcher[0]?.source ?? '';
const matches = (path: string): boolean => new RegExp(`^${source}$`).test(path);

describe('proxy matcher', () => {
  it.each([
    '/',
    '/manage',
    '/manage/policies/x',
    '/nope',
    '/healthzzz',
    '/health-check',
    '/healthy/x',
    '/health/x',
    '/_next/other',
  ])('carries the headers on %s', (path) => {
    expect(matches(path)).toBe(true);
  });

  it.each(['/health', '/_next/static/a.js', '/_next/image', '/favicon.ico'])(
    'leaves %s alone',
    (path) => {
      expect(matches(path)).toBe(false);
    },
  );

  it('does not treat the dot of favicon.ico as any character', () => {
    expect(matches('/faviconXico')).toBe(true);
  });
});

describe('proxy headers with the backend-for-frontend (FIX-SEC-005 D12, review MINOR-5)', () => {
  const ENV = {
    APP_ENV: 'development',
    SERVICE_NAME: 'management-web',
    SERVICE_VERSION: 'test',
    PUBLIC_APP_ENV: 'development',
    PUBLIC_AUTH_PROVIDER: 'stytch',
    PUBLIC_API_BASE_URL: 'http://127.0.0.1:5601',
    STAFF_APP_ORIGIN: 'http://127.0.0.1:5600',
    STYTCH_PROJECT_ID: 'fixture-project-0000',
    STYTCH_SECRET: 'fixture-stytch-secret-0000',
    STYTCH_ENV: 'test',
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function run(headers: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    return proxy(
      new NextRequest('http://127.0.0.1:5600/session/sign-out', { method: 'POST', headers }),
    );
  }

  it('lets the browser connect to its own origin only: no API, provider or vendor origin', () => {
    const csp = run().headers.get('content-security-policy') ?? '';
    const connect = /connect-src ([^;]*)/.exec(csp)?.[1];
    expect(connect).toBe("'self'");
    expect(csp).not.toContain('127.0.0.1:5601');
    expect(csp).not.toMatch(/stytch/i);
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(/script-src ([^;]*)/.exec(csp)?.[1]).not.toMatch(/https?:/);
  });

  it('names no evidence origin: images and media come from the app only (FIX-MGMT-001 D11)', () => {
    const csp = run().headers.get('content-security-policy') ?? '';
    expect(csp).toContain("img-src 'self' data:;");
    expect(csp).toContain("media-src 'self';");
  });

  it('passes the request on with its Origin and Sec-Fetch-Site untouched for the session routes to check', () => {
    const response = run({ origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' });
    expect(response.headers.get('x-middleware-request-origin')).toBe('http://evil.example');
    expect(response.headers.get('x-middleware-request-sec-fetch-site')).toBe('cross-site');
    // the proxy itself never grants anything on its own: no CORS answer for another origin
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});
