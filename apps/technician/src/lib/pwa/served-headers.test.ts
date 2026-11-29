import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GET as serviceWorker } from '../../app/sw.js/route';
import { proxy } from '../../proxy';

/**
 * FIX-TECH-015 D2 and D11 on the final tip with FIX-TECH-018 (lead ruling): the proxy does not run on
 * `/sw.js`, so the worker's own response must carry its own headers; every other response still
 * carries the app's security headers, Permissions-Policy `geolocation=()` (FIX-TECH-018) included.
 */
const ENV = {
  APP_ENV: 'development',
  SERVICE_NAME: 'technician-web',
  SERVICE_VERSION: 'abc123',
  PUBLIC_APP_ENV: 'development',
  PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
  PUBLIC_AUTH_PROVIDER: 'fixture',
};

beforeEach(() => {
  for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the headers actually served', () => {
  it('/sw.js: the worker CSP, no-store, JavaScript, nosniff, and none of the page headers (T-SH-1)', async () => {
    const response = serviceWorker();
    expect(response.headers.get('cache-control')).toBe('no-store, max-age=0');
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const csp = response.headers.get('content-security-policy') ?? '';
    expect(csp).toBe(
      "default-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    );
    // no page nonce reaches the worker, and its script names its build
    expect(csp).not.toContain('nonce-');
    expect(await response.text()).toContain('"app_name":"technician-web"');
  });

  it('every other response: the page CSP with worker-src and manifest-src, no-store, and Permissions-Policy geolocation=() (T-SH-2)', () => {
    for (const path of ['/', '/jobs', '/version', '/manifest.webmanifest']) {
      const response = proxy(new NextRequest(`http://127.0.0.1:3103${path}`));
      const csp = response.headers.get('content-security-policy') ?? '';
      expect(csp, path).toContain("worker-src 'self'");
      expect(csp, path).toContain("manifest-src 'self'");
      expect(csp, path).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
      expect(response.headers.get('cache-control'), path).toBe('no-store');
      expect(response.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(response.headers.get('permissions-policy'), path).toBe(
        'camera=(), microphone=(), geolocation=()',
      );
    }
  });
});
