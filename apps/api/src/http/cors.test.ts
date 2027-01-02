import { ConfigError } from '@fixora/platform-config';
import { IDEMPOTENCY_KEY_HEADER } from '@fixora/platform-idempotency';
import { CORRELATION_HEADERS } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { CLIENT_HEADERS } from './client-headers.js';
import {
  CORS_ALLOWED_REQUEST_HEADERS,
  CORS_EXPOSED_HEADERS,
  NO_CORS_ORIGINS,
  PREFLIGHT_VARY,
  actualCorsHeaders,
  corsApplies,
  evaluatePreflight,
  isPreflight,
  parseCorsOrigins,
} from './cors.js';
import type { HeaderGetter } from './headers.js';

/** The cross-origin policy's parsing and evaluation (FIX-SEC-002, decisions D8 and D9). */
const APP = 'https://app.fixora.invalid';
const policy = parseCorsOrigins(`${APP}, http://localhost:3000`, 'development');
const headers =
  (values: Record<string, string | undefined>): HeaderGetter =>
  (name) =>
    values[name];
const preflight = (extra: Record<string, string> = {}): HeaderGetter =>
  headers({ origin: APP, 'access-control-request-method': 'POST', ...extra });

describe('parseCorsOrigins', () => {
  test('none is no origin; a list keeps each exact origin once, in order, frozen', () => {
    expect(parseCorsOrigins('none', 'production')).toBe(NO_CORS_ORIGINS);
    expect(parseCorsOrigins(' none ', 'development').origins.size).toBe(0);
    expect([...policy.origins]).toEqual([APP, 'http://localhost:3000']);
    expect(Object.isFrozen(policy)).toBe(true);
    expect([
      ...parseCorsOrigins('http://[::1]:3000,http://127.0.0.1:8080', 'development').origins,
    ]).toEqual(['http://[::1]:3000', 'http://127.0.0.1:8080']);
  });

  test('http is refused outside development and for any non-loopback host', () => {
    for (const environment of ['staging', 'production'] as const) {
      expect(() => parseCorsOrigins('http://localhost:3000', environment)).toThrow(ConfigError);
    }
    expect(() => parseCorsOrigins('http://app.fixora.invalid', 'development')).toThrow(/https/);
    expect(() => parseCorsOrigins('http://localhost.fixora.invalid', 'development')).toThrow(
      /https/,
    );
  });

  test('every refusal names the key and the position, never the value', () => {
    for (const raw of [
      '',
      '*',
      'null',
      'https://*.example.test',
      'https://*',
      `${APP}/`,
      `${APP}/x`,
      `${APP}#f`,
      `${APP},${APP}`,
    ]) {
      let thrown: unknown;
      try {
        parseCorsOrigins(raw, 'development');
      } catch (error) {
        thrown = error;
      }
      expect(thrown, raw).toBeInstanceOf(ConfigError);
      expect((thrown as Error).message, raw).toContain('[api.API_CORS_ALLOWED_ORIGINS]: ');
      expect((thrown as Error).message, raw).not.toContain('fixora.invalid');
    }
    expect(() => parseCorsOrigins(`${APP},${APP}`, 'development')).toThrow(/item 2 is a duplicate/);
  });
});

describe('the header lists', () => {
  test('a preflight may ask for exactly the request headers the API reads, from their constants (drift guard)', () => {
    expect([...CORS_ALLOWED_REQUEST_HEADERS].sort()).toEqual(
      [
        'authorization',
        'content-type',
        IDEMPOTENCY_KEY_HEADER,
        ...Object.values(CORRELATION_HEADERS),
        ...Object.values(CLIENT_HEADERS),
        'last-event-id', // a fetch-based status-stream client resends it on reconnect
      ].sort(),
    );
    // the values as the API & Contract Specification section 4 names them today
    expect([...CORS_ALLOWED_REQUEST_HEADERS].sort()).toEqual([
      'authorization',
      'content-type',
      'idempotency-key',
      'last-event-id',
      'x-correlation-id',
      'x-fixora-build-id',
      'x-fixora-client',
      'x-fixora-client-version',
      'x-request-id',
    ]);
    for (const name of CORS_ALLOWED_REQUEST_HEADERS) expect(name).toBe(name.toLowerCase());
  });

  test('a browser script may read the identifiers, the replay marker and Retry-After', () => {
    expect(CORS_EXPOSED_HEADERS).toEqual([
      'x-request-id',
      'x-correlation-id',
      'idempotency-replayed',
      'retry-after',
    ]);
  });
});

describe('where the policy applies', () => {
  test('/api/v1 and below only', () => {
    for (const path of ['/api/v1', '/api/v1/', '/api/v1/things/1'])
      expect(corsApplies(path)).toBe(true);
    for (const path of ['/health/live', '/webhooks/payments/acme', '/api/v10', '/', '/api']) {
      expect(corsApplies(path), path).toBe(false);
    }
  });

  test('a preflight is OPTIONS with an Origin and an Access-Control-Request-Method', () => {
    expect(isPreflight('OPTIONS', preflight())).toBe(true);
    expect(isPreflight('OPTIONS', headers({ origin: APP }))).toBe(false);
    expect(isPreflight('OPTIONS', headers({ 'access-control-request-method': 'GET' }))).toBe(false);
    expect(isPreflight('POST', preflight())).toBe(false);
  });
});

describe('actualCorsHeaders', () => {
  test('an allowed origin is echoed with the exposed headers; any other origin, or none, gets Vary only', () => {
    expect(actualCorsHeaders(policy, APP)).toEqual({
      'access-control-allow-origin': APP,
      'access-control-expose-headers':
        'x-request-id, x-correlation-id, idempotency-replayed, retry-after',
      vary: 'Origin',
    });
    for (const origin of ['https://evil.fixora.invalid', 'null', `${APP}/`, undefined]) {
      expect(actualCorsHeaders(policy, origin), String(origin)).toEqual({ vary: 'Origin' });
    }
    expect(actualCorsHeaders(NO_CORS_ORIGINS, APP)).toEqual({ vary: 'Origin' });
    expect(JSON.stringify(actualCorsHeaders(policy, APP))).not.toContain('credentials');
  });
});

describe('evaluatePreflight', () => {
  const methods = ['GET', 'HEAD', 'POST'];

  test('an allowed origin, method and headers: the origin echoed, the path methods and the requested headers listed, no credentials, no max-age', () => {
    const decision = evaluatePreflight(
      policy,
      preflight({
        'access-control-request-headers': 'Authorization, content-type,idempotency-key',
      }),
      methods,
    );
    expect(decision).toEqual({
      kind: 'allowed',
      headers: {
        'access-control-allow-origin': APP,
        'access-control-allow-methods': 'GET, HEAD, POST',
        'access-control-allow-headers': 'authorization, content-type, idempotency-key',
        vary: PREFLIGHT_VARY,
      },
    });
    const bare = evaluatePreflight(policy, preflight(), methods);
    expect(bare.kind === 'allowed' && 'access-control-allow-headers' in bare.headers).toBe(false);
  });

  test('refusals in order: the origin, the path, the method, the headers', () => {
    const refused = (getter: HeaderGetter, list: readonly string[] | null = methods) =>
      evaluatePreflight(policy, getter, list);
    expect(refused(preflight({ origin: 'https://evil.fixora.invalid' }), null)).toEqual({
      kind: 'refused',
      reason: 'origin',
    });
    expect(refused(preflight(), null)).toEqual({ kind: 'refused', reason: 'not-found' });
    for (const method of ['DELETE', 'post', 'OPTIONS']) {
      expect(refused(preflight({ 'access-control-request-method': method })), method).toEqual({
        kind: 'refused',
        reason: 'method',
      });
    }
    for (const requested of ['x-custom', 'authorization, cookie', 'bad header']) {
      expect(
        refused(preflight({ 'access-control-request-headers': requested })),
        requested,
      ).toEqual({ kind: 'refused', reason: 'headers' });
    }
    expect(evaluatePreflight(NO_CORS_ORIGINS, preflight(), methods)).toEqual({
      kind: 'refused',
      reason: 'origin',
    });
  });
});
