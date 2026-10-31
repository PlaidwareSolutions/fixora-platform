import { describe, expect, test } from 'vitest';

import {
  API_PREFIX,
  HTTP_METHODS,
  type RouteInput,
  UNVERSIONED_PREFIXES,
  createRouter,
  defineRoute,
} from './router.js';

const ok = (): Promise<{ status: 204 }> => Promise.resolve({ status: 204 });
const base: RouteInput = {
  method: 'GET',
  path: '/api/v1/things/:id',
  operationId: 'getThing',
  auth: 'anonymous',
  handle: ok,
};

describe('defineRoute', () => {
  test('declares a frozen route with body "none" by default', () => {
    const route = defineRoute(base);
    expect(route).toEqual({ ...base, body: 'none' });
    expect(Object.isFrozen(route)).toBe(true);
    expect(defineRoute({ ...base, body: 'json' }).body).toBe('json');
  });

  test('accepts the versioned prefix itself, nested parameters and the two unversioned namespaces', () => {
    expect(API_PREFIX).toBe('/api/v1');
    expect([...UNVERSIONED_PREFIXES]).toEqual(['/health', '/webhooks']);
    for (const path of [
      '/api/v1',
      '/api/v1/home/properties/:propertyId/rooms/:roomId',
      '/health/live',
      '/webhooks/payments/:provider',
    ]) {
      expect(() => defineRoute({ ...base, path }), path).not.toThrow();
    }
  });

  test('refuses every ill-formed declaration with a TypeError, before any server exists', () => {
    const bad: Record<string, Partial<RouteInput>> = {
      method: { method: 'HEAD' as never },
      relative: { path: 'api/v1/things' },
      trailing: { path: '/api/v1/things/' },
      version: { path: '/api/v2/things' },
      outside: { path: '/things' },
      healthRoot: { path: '/healthz' },
      upperCase: { path: '/api/v1/Things' },
      badSegment: { path: '/api/v1/a b' },
      emptySegment: { path: '/api/v1//things' },
      badParam: { path: '/api/v1/things/:Id' },
      duplicateParam: { path: '/api/v1/:id/x/:id' },
      operationIdDigit: { operationId: '1getThing' },
      operationIdSpace: { operationId: 'get thing' },
      operationIdEmpty: { operationId: '' },
      operationIdLong: { operationId: `a${'b'.repeat(128)}` },
      auth: { auth: 'optional' as never },
      body: { body: 'form' as never },
      handle: { handle: 'nope' as never },
    };
    for (const [label, override] of Object.entries(bad)) {
      expect(() => defineRoute({ ...base, ...override }), label).toThrow(TypeError);
    }
    expect(() => defineRoute(undefined as never)).toThrow(TypeError);
  });
});

describe('createRouter', () => {
  const things = defineRoute(base);
  const remove = defineRoute({ ...base, method: 'DELETE', operationId: 'deleteThing' });
  const root = defineRoute({ ...base, path: '/api/v1', operationId: 'getApiRoot' });
  const router = createRouter([things, remove, root]);

  test('refuses a duplicate operation id, a duplicate method and path shape, and anything not a route', () => {
    expect(() => createRouter([things, defineRoute({ ...base, path: '/api/v1/other' })])).toThrow(
      /operationId "getThing" is declared twice/,
    );
    expect(() =>
      createRouter([
        things,
        defineRoute({ ...base, path: '/api/v1/things/:other', operationId: 'x' }),
      ]),
    ).toThrow(/GET \/api\/v1\/things\/:other is declared twice/);
    expect(() => createRouter([{ ...base } as never])).toThrow(TypeError);
    expect(() => createRouter('routes' as never)).toThrow(TypeError);
    expect(Object.isFrozen(router.routes)).toBe(true);
  });

  test('matches literal and parameter segments, decoding parameters, with or without a trailing slash', () => {
    expect(router.match('GET', '/api/v1/things/a%20b')).toEqual({
      kind: 'matched',
      route: things,
      params: { id: 'a b' },
    });
    expect(router.match('GET', '/api/v1/things/42/')).toMatchObject({
      kind: 'matched',
      params: { id: '42' },
    });
    expect(router.match('GET', '/api/v1')).toMatchObject({
      kind: 'matched',
      route: root,
      params: {},
    });
    expect(router.match('GET', '/api/v1/')).toMatchObject({ kind: 'matched', route: root });
    expect(router.match('DELETE', '/api/v1/things/9')).toMatchObject({
      kind: 'matched',
      route: remove,
    });
  });

  test('answers not-found for an unknown, over-long, malformed or differently-cased path', () => {
    for (const path of [
      '/api/v1/things',
      '/api/v1/things/1/extra',
      '/api/v2',
      '/API/v1',
      '/api/v1//things/1',
      '/api/v1/things/%E0%A4%A',
      'api/v1',
      `/api/v1/things/${'x'.repeat(2048)}`,
    ]) {
      expect(router.match('GET', path), path).toEqual({ kind: 'not-found' });
    }
  });

  test('answers method-not-allowed with the allowed methods in canonical order for a known path', () => {
    expect(router.match('POST', '/api/v1/things/1')).toEqual({
      kind: 'method-not-allowed',
      allowed: ['GET', 'DELETE'],
    });
    expect(router.match('HEAD', '/api/v1')).toEqual({
      kind: 'method-not-allowed',
      allowed: ['GET'],
    });
    expect(router.match('OPTIONS', '/api/v1/nope')).toEqual({ kind: 'not-found' });
    expect([...HTTP_METHODS]).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  });
});
