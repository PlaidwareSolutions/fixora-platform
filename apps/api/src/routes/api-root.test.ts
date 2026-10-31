import { ANONYMOUS, DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { describe, expect, test } from 'vitest';

import { createRouter, defineRoute } from '../http/router.js';
import { API_VERSION, apiRootRoute } from './api-root.js';

const identity = {
  service_name: 'fixora-api',
  service_version: 'build-7',
  environment: 'staging',
} as const;

describe('apiRootRoute', () => {
  test('is the anonymous GET /api/v1 with the stable operation id', () => {
    const route = apiRootRoute(identity);
    expect(route).toMatchObject({
      method: 'GET',
      path: '/api/v1',
      operationId: 'getApiRoot',
      auth: 'anonymous',
      body: 'none',
    });
    expect(API_VERSION).toBe('v1');
  });

  test('answers the service name and API version only: the build identifier and environment stay out of an anonymous response', async () => {
    const route = apiRootRoute(identity);
    const response = await route.handle({
      method: 'GET',
      path: '/api/v1',
      params: {},
      query: new URLSearchParams(),
      header: () => undefined,
      context: { request_id: 'r', correlation_id: 'c' },
      principal: ANONYMOUS,
      authorizer: DENY_ALL_AUTHORIZER,
      body: undefined,
      signal: new AbortController().signal,
    });
    expect(response).toEqual({ data: { service_name: 'fixora-api', api_version: 'v1' } });
    expect(JSON.stringify(response)).not.toContain('build-7');
    expect(JSON.stringify(response)).not.toContain('staging');
  });

  test('composes with other routes and matches the prefix with or without a trailing slash', () => {
    const other = defineRoute({
      method: 'GET',
      path: '/api/v1/things/:id',
      operationId: 'getThing',
      auth: 'anonymous',
      handle: () => Promise.resolve({ status: 204 }),
    });
    const router = createRouter([other, apiRootRoute(identity)]);
    expect(router.match('GET', '/api/v1')).toMatchObject({
      kind: 'matched',
      route: { operationId: 'getApiRoot' },
    });
    expect(router.match('GET', '/api/v1/')).toMatchObject({
      kind: 'matched',
      route: { operationId: 'getApiRoot' },
    });
    expect(router.match('POST', '/api/v1')).toMatchObject({
      kind: 'method-not-allowed',
      allowed: ['GET'],
      pattern: '/api/v1',
    });
  });
});
