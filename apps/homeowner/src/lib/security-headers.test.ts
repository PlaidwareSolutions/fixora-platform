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
    // FIX-HO-018: the service worker is same-origin only; no other worker or manifest source
    expect(csp).toContain("worker-src 'self';");
    expect(csp).toContain("manifest-src 'self';");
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

  it('adds the storage origin to connect-src and to nothing else (FIX-HO-005 AC-07)', () => {
    const storage = 'https://storage.example.test';
    const csp =
      securityHeaders({
        nonce: NONCE,
        apiOrigin: 'https://api.example.test',
        storageOrigin: storage,
        provider: { connect: [], frame: [], script: [] },
        developmentRuntime: false,
      })['content-security-policy'] ?? '';
    const directives = csp.split('; ');
    const naming = directives.filter((directive) => directive.includes(storage));
    expect(naming).toEqual([`connect-src 'self' https://api.example.test ${storage}`]);
    expect(csp).not.toMatch(/\*|\bhttps:(?=[ ;]|$)/);
    const without =
      securityHeaders({
        nonce: NONCE,
        apiOrigin: 'https://api.example.test',
        provider: { connect: [], frame: [], script: [] },
        developmentRuntime: false,
      })['content-security-policy'] ?? '';
    expect(without).not.toContain(storage);
  });

  it('allows the camera and microphone to self on the capture page only (FIX-HO-005 m-2)', () => {
    const base = {
      nonce: NONCE,
      apiOrigin: 'https://api.example.test',
      provider: { connect: [], frame: [], script: [] },
      developmentRuntime: false,
    };
    expect(securityHeaders({ ...base, allowCapture: true })['permissions-policy']).toBe(
      'camera=(self), microphone=(self), geolocation=()',
    );
    expect(securityHeaders(base)['permissions-policy']).toBe(
      'camera=(), microphone=(), geolocation=()',
    );
    // the preview of a clip plays from the page's own memory: that page only, and media only
    const capture = securityHeaders({ ...base, allowCapture: true })['content-security-policy'];
    expect(capture?.split('; ').filter((directive) => directive.includes('blob:'))).toEqual([
      "media-src 'self' blob:",
    ]);
    expect(securityHeaders(base)['content-security-policy']).not.toContain('blob:');
  });
});
