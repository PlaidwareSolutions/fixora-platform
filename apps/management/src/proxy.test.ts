import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { dropHeldStaffEdgeAccessGuard } from '@fixora/platform-auth-stytch/staff-app';

import { config, proxy } from './proxy';

const SERVICE = 'management-web';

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

  // Part 3: the static assets pass the hook too, for the edge check; only the probe does not
  it.each(['/_next/static/a.js', '/_next/image', '/favicon.ico'])('runs on %s', (path) => {
    expect(matches(path)).toBe(true);
  });

  it('leaves /health alone', () => {
    expect(matches('/health')).toBe(false);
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
    dropHeldStaffEdgeAccessGuard(SERVICE);
  });

  function run(headers: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    return proxy(
      new NextRequest('http://127.0.0.1:5600/session/sign-out', { method: 'POST', headers }),
    );
  }

  it('lets the browser connect to its own origin only: no API, provider or vendor origin', async () => {
    const csp = (await run()).headers.get('content-security-policy') ?? '';
    const connect = /connect-src ([^;]*)/.exec(csp)?.[1];
    expect(connect).toBe("'self'");
    expect(csp).not.toContain('127.0.0.1:5601');
    expect(csp).not.toMatch(/stytch/i);
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(/script-src ([^;]*)/.exec(csp)?.[1]).not.toMatch(/https?:/);
  });

  it('names no evidence origin: images and media come from the app only (FIX-MGMT-001 D11)', async () => {
    const csp = (await run()).headers.get('content-security-policy') ?? '';
    expect(csp).toContain("img-src 'self' data:;");
    expect(csp).toContain("media-src 'self';");
  });

  it('passes the request on with its Origin and Sec-Fetch-Site untouched for the session routes to check', async () => {
    const response = await run({ origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' });
    expect(response.headers.get('x-middleware-request-origin')).toBe('http://evil.example');
    expect(response.headers.get('x-middleware-request-sec-fetch-site')).toBe('cross-site');
    // the proxy itself never grants anything on its own: no CORS answer for another origin
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('the edge check runs first (FIX-SEC-005 Part 3; ADR-0015 decision 2)', () => {
  const BASE = {
    SERVICE_NAME: SERVICE,
    SERVICE_VERSION: 'test',
    PUBLIC_AUTH_PROVIDER: 'none',
  };

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    dropHeldStaffEdgeAccessGuard(SERVICE);
  });

  function run(env: Record<string, string>, path = '/', headers: Record<string, string> = {}) {
    for (const [key, value] of Object.entries({ ...BASE, ...env })) vi.stubEnv(key, value);
    return proxy(new NextRequest(`http://127.0.0.1:5600${path}`, { headers }));
  }

  it('a deployed service without its edge keys answers nobody: 403 on a page, a session route and a static asset, with no page header', async () => {
    const warned = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const env = {
      APP_ENV: 'development',
      PUBLIC_APP_ENV: 'development',
      RAILWAY_ENVIRONMENT_NAME: 'development',
    };
    for (const path of ['/', '/session', '/api/v1/me', '/_next/static/chunk.js', '/favicon.ico']) {
      const response = await run(env, path);
      expect(response.status, path).toBe(403);
      expect(await response.text()).toBe('Forbidden');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('content-security-policy')).toBeNull();
    }
    // one line for the flood, holding the service and a closed reason only
    expect(warned.mock.calls).toEqual([
      [
        `${JSON.stringify({
          level: 'warn',
          event: 'staff_edge_access_refused',
          service: SERVICE,
          reason: 'not_configured',
          requests: 1,
        })}\n`,
      ],
    ]);
  });

  it('Staging is closed without the keys wherever it runs', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const response = await run({ APP_ENV: 'staging', PUBLIC_APP_ENV: 'staging' });
    expect(response.status).toBe(403);
  });

  it('with the keys set, a request without an assertion, or with one that is not an assertion, is refused before anything else', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const fetched = vi.spyOn(globalThis, 'fetch');
    const env = {
      APP_ENV: 'development',
      PUBLIC_APP_ENV: 'development',
      STAFF_EDGE_ACCESS_TEAM_DOMAIN: 'fixture-team.cloudflareaccess.com',
      STAFF_EDGE_ACCESS_AUDIENCE: 'a'.repeat(64),
    };
    expect((await run(env)).status).toBe(403);
    expect((await run(env, '/', { 'cf-access-jwt-assertion': 'not.an.assertion' })).status).toBe(
      403,
    );
    // neither needed a signing key
    expect(fetched).not.toHaveBeenCalled();
  });

  it('a misconfiguration (one key without the other) answers closed, with no detail, and says so once in the log, naming keys and no value', async () => {
    const logged = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const env = {
      APP_ENV: 'development',
      PUBLIC_APP_ENV: 'development',
      // a fixture name: nothing in this suite calls it
      STAFF_EDGE_ACCESS_TEAM_DOMAIN: 'fixture-team.cloudflareaccess.com',
    };
    for (const path of ['/', '/manage']) {
      const response = await run(env, path);
      expect(response.status).toBe(403);
      expect(await response.text()).toBe('Forbidden');
    }
    expect(logged.mock.calls).toHaveLength(1);
    const line = String(logged.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      level: 'error',
      event: 'staff_edge_access_misconfigured',
      service: SERVICE,
    });
    expect(line).toContain('STAFF_EDGE_ACCESS_AUDIENCE');
    expect(line).not.toContain('fixture-team');
  });

  it('`/` is redirected to the first page by the hook itself, after the check: never by a configured redirect, which would answer before it (P3-D5)', async () => {
    const local = await run({ APP_ENV: 'development', PUBLIC_APP_ENV: 'development' }, '/');
    expect(local.status).toBe(307);
    expect(new URL(local.headers.get('location') ?? '').pathname).toBe('/manage');
    const config = (await import('../next.config')).default;
    expect(config.redirects).toBeUndefined();
  });

  it('on a local machine in Development with no key the check is off: the page is served with its headers, and a static asset passes with none', async () => {
    const env = { APP_ENV: 'development', PUBLIC_APP_ENV: 'development' };
    const page = await run(env, '/manage');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    dropHeldStaffEdgeAccessGuard(SERVICE);
    const asset = await run(env, '/_next/static/chunk.js');
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-security-policy')).toBeNull();
  });
});
