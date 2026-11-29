import { describe, expect, it } from 'vitest';

import { securityHeaders } from './security-headers.js';

const NONCE = 'MDEyMzQ1Njc4OWFiY2RlZg==';
const NO_PROVIDER = { connect: [], frame: [], script: [] };

describe('securityHeaders (AC-12)', () => {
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
      'x-robots-tag': 'noindex, nofollow',
    });
  });

  it('adds no API origin when none is configured', () => {
    const csp =
      securityHeaders({ nonce: NONCE, provider: NO_PROVIDER, developmentRuntime: false })[
        'content-security-policy'
      ] ?? '';
    expect(csp).toContain("connect-src 'self';");
  });

  it("allows Next's development runtime only when asked, and refuses a malformed nonce", () => {
    const development = securityHeaders({
      nonce: NONCE,
      apiOrigin: 'http://127.0.0.1:4310',
      provider: NO_PROVIDER,
      developmentRuntime: true,
    });
    expect(development['content-security-policy']).toContain("'unsafe-eval'");
    expect(() =>
      securityHeaders({ nonce: 'bad nonce!', provider: NO_PROVIDER, developmentRuntime: false }),
    ).toThrow(/nonce/);
  });
});

describe('the evidence origin (FIX-OPSW-005 AC-04; B19)', () => {
  const csp = (evidenceOrigin?: string): string =>
    securityHeaders({
      nonce: NONCE,
      provider: NO_PROVIDER,
      evidenceOrigin,
      developmentRuntime: false,
    })['content-security-policy'] ?? '';

  it('without it, media and images come from the app only', () => {
    expect(csp()).toContain("img-src 'self' data:;");
    expect(csp()).toContain("media-src 'self';");
  });

  it('with it, only img-src and media-src name it, and nothing else widens', () => {
    const policy = csp('https://bucket.example.test');
    expect(policy).toContain("img-src 'self' data: https://bucket.example.test;");
    expect(policy).toContain("media-src 'self' https://bucket.example.test;");
    expect(policy).toContain("connect-src 'self';");
    expect(policy).toContain("default-src 'self'");
    expect(policy.match(/bucket\.example\.test/g)).toHaveLength(2);
  });
});
