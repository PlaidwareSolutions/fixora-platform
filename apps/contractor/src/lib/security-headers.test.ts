import { describe, expect, it } from 'vitest';

import { securityHeaders } from './security-headers';

const NONCE = 'MDEyMzQ1Njc4OWFiY2RlZg==';

describe('securityHeaders (AC-14)', () => {
  it('sends a nonce CSP with strict-dynamic, the API and provider origins, and the other headers', () => {
    const headers = securityHeaders({
      nonce: NONCE,
      apiOrigin: 'https://api.example.test',
      provider: { connect: ['https://idp.example.test'], frame: [], script: [] },
      developmentRuntime: false,
    });
    const csp = headers['content-security-policy'] ?? '';
    expect(csp).toContain(`script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'`);
    expect(csp).toContain("connect-src 'self' https://api.example.test https://idp.example.test");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).not.toContain('unsafe-eval');
    expect(headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'camera=(), microphone=(), geolocation=()',
      'cache-control': 'no-store',
    });
  });

  it("allows Next's development runtime only when asked, and refuses a malformed nonce", () => {
    const development = securityHeaders({
      nonce: NONCE,
      apiOrigin: 'http://127.0.0.1:4310',
      provider: { connect: [], frame: [], script: [] },
      developmentRuntime: true,
    });
    expect(development['content-security-policy']).toContain("'unsafe-eval'");
    expect(() =>
      securityHeaders({
        nonce: "x' 'unsafe-inline",
        apiOrigin: 'a',
        provider: { connect: [], frame: [], script: [] },
        developmentRuntime: false,
      }),
    ).toThrow();
  });

  it('names no wildcard, no scheme-wide source and no origin beyond the API and the provider', () => {
    const csp =
      securityHeaders({
        nonce: NONCE,
        apiOrigin: 'https://api.example.test',
        provider: { connect: ['https://idp.example.test'], frame: [], script: [] },
        developmentRuntime: false,
      })['content-security-policy'] ?? '';
    expect(csp).not.toMatch(/\*|\bhttps:(?=[ ;]|$)/);
    expect(csp).toContain("connect-src 'self' https://api.example.test https://idp.example.test");
    expect(csp).toContain("img-src 'self' data:");
  });

  it('never allows the camera or the microphone', () => {
    const headers = securityHeaders({
      nonce: NONCE,
      apiOrigin: 'https://api.example.test',
      provider: { connect: [], frame: [], script: [] },
      developmentRuntime: false,
    });
    expect(headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
  });

  it('adds the storage origin to connect-src and nothing else when one is configured (FIX-CON-005)', () => {
    const csp = (storageOrigin?: string): string =>
      securityHeaders({
        nonce: NONCE,
        apiOrigin: 'https://api.example.test',
        ...(storageOrigin === undefined ? {} : { storageOrigin }),
        provider: { connect: [], frame: [], script: [] },
        developmentRuntime: false,
      })['content-security-policy'] ?? '';
    expect(csp()).toContain("connect-src 'self' https://api.example.test;");
    expect(csp('https://s.example.test')).toContain(
      "connect-src 'self' https://api.example.test https://s.example.test;",
    );
    expect(csp('https://s.example.test')).not.toMatch(/\*/);
  });
});
