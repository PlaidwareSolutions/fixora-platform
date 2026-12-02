import { describe, expect, it } from 'vitest';

import { config } from './proxy';

/** The matcher decides which paths get the security headers; only the exact exclusions are skipped. */
describe('the proxy matcher', () => {
  const source = config.matcher[0]?.source ?? '';
  const matches = (path: string): boolean => new RegExp(`^${source}$`).test(path);

  it('skips only /health, the service worker (FIX-HO-018), static assets and the favicon', () => {
    for (const path of [
      '/health',
      '/sw.js',
      '/_next/static/a.js',
      '/_next/image',
      '/favicon.ico',
    ]) {
      expect(matches(path), path).toBe(false);
    }
  });

  it('applies to every other path, including ones that merely start with "health"', () => {
    for (const path of [
      '/',
      '/home',
      '/health/x',
      '/healthzzz',
      '/health-check',
      '/healthy/x',
      '/faviconXico',
      '/diagnose/capture',
      // FIX-HO-018: only the exact worker path is skipped; the manifest and /version keep the headers
      '/sw.jsx',
      '/sw.js/x',
      '/swXjs',
      '/manifest.webmanifest',
      '/version',
    ]) {
      expect(matches(path), path).toBe(true);
    }
  });
});

/** FIX-HO-021: the reset page carries a token in its address, so only it sends no referrer at all. */
describe('the referrer policy of the token page', () => {
  const env = {
    APP_ENV: 'development',
    SERVICE_NAME: 'homeowner-web',
    SERVICE_VERSION: 't',
    PUBLIC_APP_ENV: 'development',
    PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
    PUBLIC_AUTH_PROVIDER: 'none',
  };
  const run = async (path: string) => {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    try {
      const { NextRequest } = await import('next/server');
      const { proxy } = await import('./proxy');
      return proxy(new NextRequest(`http://localhost:3000${path}`));
    } finally {
      process.env = saved;
    }
  };

  it('sends no referrer from /reset-password, and never caches it', async () => {
    const response = await run('/reset-password');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it("FIX-HO-013 MAJOR-2: sends no referrer from the payment page (the card provider's return carries words in the query)", async () => {
    for (const path of [
      '/service/33333333-3333-4333-8333-333333333333/payment',
      '/service/33333333-3333-4333-8333-333333333333/payment?redirect_status=succeeded',
    ]) {
      const response = await run(path);
      expect(response.headers.get('referrer-policy'), path).toBe('no-referrer');
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }
  });

  it("FIX-HO-013 Part 2, P2-7: the card provider's origins are in the policy of the payment page only, and never in production", async () => {
    const payment = '/service/33333333-3333-4333-8333-333333333333/payment';
    const policy = async (path: string, extra: Record<string, string> = {}) => {
      Object.assign(env, extra);
      try {
        return (await run(path)).headers.get('content-security-policy') ?? '';
      } finally {
        Object.assign(env, {
          APP_ENV: 'development',
          PUBLIC_APP_ENV: 'development',
          PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
        });
      }
    };
    const directive = (csp: string, name: string) =>
      csp.split('; ').find((part) => part.startsWith(`${name} `)) ?? '';
    for (const path of [payment, `${payment}/`, `${payment}?redirect_status=succeeded`]) {
      const csp = await policy(path);
      expect(directive(csp, 'script-src'), path).toContain('https://js.stripe.com');
      expect(directive(csp, 'frame-src'), path).toBe(
        'frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com',
      );
      expect(directive(csp, 'connect-src'), path).toContain('https://api.stripe.com');
      // nothing else is widened
      expect(directive(csp, 'default-src'), path).toBe("default-src 'self'");
      expect(directive(csp, 'form-action'), path).toBe("form-action 'self'");
      expect(directive(csp, 'frame-ancestors'), path).toBe("frame-ancestors 'none'");
    }
    for (const path of [
      '/',
      '/sign-in',
      '/service/33333333-3333-4333-8333-333333333333',
      '/service/33333333-3333-4333-8333-333333333333/scope',
      '/service/33333333-3333-4333-8333-333333333333/payment/more',
      '/payment',
    ]) {
      const csp = await policy(path);
      expect(csp, path).not.toMatch(/stripe/);
      expect(directive(csp, 'frame-src'), path).toBe("frame-src 'none'");
    }
    const production = await policy(payment, {
      APP_ENV: 'production',
      PUBLIC_APP_ENV: 'production',
      PUBLIC_API_BASE_URL: 'https://api.example.test',
    });
    expect(production).not.toMatch(/stripe/);
    expect(directive(production, 'frame-src')).toBe("frame-src 'none'");
    const staging = await policy(payment, {
      APP_ENV: 'staging',
      PUBLIC_APP_ENV: 'staging',
      PUBLIC_API_BASE_URL: 'https://api.example.test',
    });
    expect(directive(staging, 'frame-src')).toContain('https://js.stripe.com');
  });

  it('keeps the usual policy elsewhere', async () => {
    for (const path of [
      '/sign-in',
      '/forgot-password',
      '/account/pending',
      '/service/33333333-3333-4333-8333-333333333333/scope',
    ]) {
      const response = await run(path);
      expect(response.headers.get('referrer-policy'), path).toBe('strict-origin-when-cross-origin');
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }
  });
});
