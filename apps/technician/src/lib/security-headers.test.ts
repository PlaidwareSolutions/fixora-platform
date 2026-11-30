import { describe, expect, it } from 'vitest';

import { securityHeaders } from './security-headers';

const NONCE = 'MDEyMzQ1Njc4OWFiY2RlZg==';

describe('securityHeaders', () => {
  it('sends a nonce CSP with the API and provider origins, no camera and no storage origin', () => {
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
    // FIX-TECH-015 D11: only this origin's worker and manifest
    expect(csp).toContain("worker-src 'self';");
    expect(csp).toContain("manifest-src 'self';");
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).not.toContain('unsafe-eval');
    expect(headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'permissions-policy': 'camera=(), microphone=(), geolocation=()',
      'cache-control': 'no-store',
    });
  });

  it('FIX-TECH-010 D-6: adds exactly the one storage origin to connect-src, and still no camera', () => {
    const headers = securityHeaders({
      nonce: NONCE,
      apiOrigin: 'https://api.example.test',
      provider: { connect: ['https://idp.example.test'], frame: [], script: [] },
      storageOrigin: 'https://store.example.test',
      developmentRuntime: false,
    });
    const csp = headers['content-security-policy'] ?? '';
    expect(csp).toContain(
      "connect-src 'self' https://api.example.test https://idp.example.test https://store.example.test;",
    );
    // the photo is taken by the device's own camera through a file input: no camera interface here
    expect(headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
    expect(csp).toContain("img-src 'self' data:;");
  });

  it('allows the development runtime only when asked and refuses a malformed nonce', () => {
    const development = securityHeaders({
      nonce: NONCE,
      apiOrigin: 'http://127.0.0.1:4310',
      provider: { connect: [], frame: [], script: [] },
      developmentRuntime: true,
    });
    expect(development['content-security-policy']).toContain("'unsafe-eval'");
    expect(() =>
      securityHeaders({
        nonce: 'bad nonce',
        apiOrigin: 'https://a.test',
        provider: { connect: [], frame: [], script: [] },
        developmentRuntime: false,
      }),
    ).toThrow(/nonce/);
  });
});
