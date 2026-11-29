import { describe, expect, it } from 'vitest';

import { applicationOrigin, sameOriginRequest } from './origin.js';

const ORIGIN = 'https://ops.example.test';

const request = (method: string, headers: Record<string, string> = {}): Request =>
  new Request(`${ORIGIN}/session/sign-out`, { method, headers });

describe('the origin check (FIX-SEC-005 D6)', () => {
  it('lets a safe method through without an Origin', () => {
    expect(sameOriginRequest(request('GET'), ORIGIN)).toBe(true);
    expect(sameOriginRequest(request('HEAD'), ORIGIN)).toBe(true);
  });

  it('needs the exact configured origin on every other method', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(sameOriginRequest(request(method, { origin: ORIGIN }), ORIGIN), method).toBe(true);
      expect(sameOriginRequest(request(method), ORIGIN), method).toBe(false);
      expect(sameOriginRequest(request(method, { origin: 'https://evil.example' }), ORIGIN)).toBe(
        false,
      );
      expect(sameOriginRequest(request(method, { origin: `${ORIGIN}:443x` }), ORIGIN)).toBe(false);
      expect(sameOriginRequest(request(method, { origin: 'null' }), ORIGIN)).toBe(false);
      expect(
        sameOriginRequest(request(method, { origin: 'http://ops.example.test' }), ORIGIN),
      ).toBe(false);
    }
  });

  it('refuses a cross-site or same-site fetch even with the right Origin', () => {
    expect(
      sameOriginRequest(
        request('POST', { origin: ORIGIN, 'sec-fetch-site': 'same-origin' }),
        ORIGIN,
      ),
    ).toBe(true);
    for (const site of ['same-site', 'cross-site', 'none']) {
      expect(
        sameOriginRequest(request('POST', { origin: ORIGIN, 'sec-fetch-site': site }), ORIGIN),
        site,
      ).toBe(false);
    }
  });

  it('accepts only a plain https origin, or http on loopback', () => {
    expect(applicationOrigin(ORIGIN)).toBe(ORIGIN);
    expect(applicationOrigin('http://127.0.0.1:5600')).toBe('http://127.0.0.1:5600');
    for (const bad of [
      'http://ops.example.test',
      `${ORIGIN}/`,
      `${ORIGIN}/ops`,
      `${ORIGIN}?a=1`,
      'https://user:pw@ops.example.test',
      'ops.example.test',
    ]) {
      expect(() => applicationOrigin(bad), bad).toThrow(TypeError);
    }
  });
});
