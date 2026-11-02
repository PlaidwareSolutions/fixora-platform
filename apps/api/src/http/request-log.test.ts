import { ANONYMOUS, authenticatedPrincipal } from '@fixora/platform-auth';
import { AppError, INTERNAL_UNEXPECTED } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { RATE_LIMITED, RATE_LIMIT_UNAVAILABLE } from '@fixora/platform-security';
import { describe, expect, test } from 'vitest';

import { API_METHOD_NOT_ALLOWED, API_REQUEST_TIMEOUT, API_ROUTE_NOT_FOUND } from './errors.js';
import { type RequestLogInput, logRequest, requestLogFields } from './request-log.js';
import { TEST_ROUTE_ACCESS } from '../test-support/access.js';
import { defineRoute } from './router.js';

const route = defineRoute({
  method: 'GET',
  path: '/api/v1/things/:id',
  operationId: 'getThing',
  auth: 'authenticated',
  access: TEST_ROUTE_ACCESS,
  handle: () => Promise.resolve({ status: 204 }),
});
const identity = { provider: 'fake', subject: 'user-1' };
const ACTOR_ID = '0f3c2a6e-6d2b-4c1e-9a7f-1b2c3d4e5f60';
const input: RequestLogInput = {
  method: 'GET',
  route,
  pattern: undefined,
  pathShape: '/api/v1/things/*',
  status: 200,
  durationMs: 12,
  principal: authenticatedPrincipal(identity),
  actor: { kind: 'user', id: ACTOR_ID, status: 'ACTIVE' },
  client: { client_app: 'homeowner-web', client_version: '1.2.3' },
  error: undefined,
  clientDisconnected: false,
};

describe('requestLogFields', () => {
  test('a matched request logs the operation, the route pattern, the provider label, the internal actor and the client fields, never a path or the subject (FIX-ID-002 D4)', () => {
    expect(requestLogFields(input)).toEqual({
      method: 'GET',
      status: 200,
      duration_ms: 12,
      client_app: 'homeowner-web',
      client_version: '1.2.3',
      operation_id: 'getThing',
      route: '/api/v1/things/:id',
      auth: 'authenticated',
      auth_provider: 'fake',
      actor_id: ACTOR_ID,
    });
    expect(requestLogFields(input).path).toBeUndefined();
    expect(JSON.stringify(requestLogFields(input))).not.toContain('user-1');
  });

  test('an unregistered principal logs actor: unregistered; a request that failed before the actor step logs no actor', () => {
    const unregistered = requestLogFields({ ...input, actor: { kind: 'unregistered' } });
    expect(unregistered.actor).toBe('unregistered');
    expect(unregistered.actor_id).toBeUndefined();
    const before = requestLogFields({ ...input, actor: undefined, status: 401 });
    expect(before.actor).toBeUndefined();
    expect(before.actor_id).toBeUndefined();
    expect(before.auth_subject).toBeUndefined();
  });

  test('a wrong-method request logs the pattern of the route its path matched; an unmatched request logs only the path shape', () => {
    const wrongMethod = requestLogFields({
      ...input,
      method: 'PATCH',
      route: undefined,
      pattern: '/api/v1/things/:id',
      status: 400,
      principal: undefined,
      error: new AppError(API_METHOD_NOT_ALLOWED, { details: { allowed: ['GET'] } }),
    });
    expect(wrongMethod).toMatchObject({
      route: '/api/v1/things/:id',
      error_code: 'API_METHOD_NOT_ALLOWED',
    });
    expect(wrongMethod.operation_id).toBeUndefined();
    expect(wrongMethod.path).toBeUndefined();
    expect(wrongMethod.auth).toBeUndefined();
    const unmatched = requestLogFields({
      ...input,
      route: undefined,
      pathShape: '/api/v1/*/*',
      status: 404,
      principal: ANONYMOUS,
      client: {},
      error: new AppError(API_ROUTE_NOT_FOUND),
    });
    expect(unmatched).toMatchObject({
      path: '/api/v1/*/*',
      auth: 'anonymous',
      error_code: 'API_ROUTE_NOT_FOUND',
    });
    expect(unmatched.route).toBeUndefined();
    expect(unmatched.auth_subject).toBeUndefined();
    expect(unmatched.error).toMatchObject({
      code: 'API_ROUTE_NOT_FOUND',
      category: 'NOT_FOUND',
      status: 404,
    });
  });

  test('a failure before authentication logs no principal; a disconnected client is marked and its internals never appear', () => {
    const fields = requestLogFields({
      ...input,
      principal: undefined,
      status: 500,
      error: new AppError(INTERNAL_UNEXPECTED, { cause: new Error('secret detail') }),
      clientDisconnected: true,
    });
    expect(fields.auth).toBeUndefined();
    expect(fields.client_disconnected).toBe(true);
    expect(fields.error_code).toBe('INTERNAL_UNEXPECTED');
    expect(JSON.stringify(fields)).not.toContain('secret detail');
  });

  test('the cross-origin and rate-limit outcomes are logged by name only, never an origin, a bucket key or a count (FIX-SEC-002 D17)', () => {
    expect(requestLogFields(input).cors).toBeUndefined();
    expect(requestLogFields(input).rate_limit).toBeUndefined();
    expect(requestLogFields({ ...input, cors: 'applied' }).cors).toBe('applied');
    const refused = requestLogFields({
      ...input,
      route: undefined,
      pattern: '/api/v1/things/:id',
      principal: undefined,
      status: 403,
      cors: 'preflight-refused:origin',
    });
    expect(refused).toMatchObject({
      cors: 'preflight-refused:origin',
      route: '/api/v1/things/:id',
    });
    const limited = requestLogFields({
      ...input,
      status: 429,
      error: new AppError(RATE_LIMITED),
      cors: 'applied',
      rateLimit: 'limited',
    });
    expect(limited).toMatchObject({
      rate_limit: 'limited',
      error_code: 'RATE_LIMITED',
      cors: 'applied',
    });
    const unavailable = requestLogFields({
      ...input,
      status: 503,
      error: new AppError(RATE_LIMIT_UNAVAILABLE, { cause: new Error('redis at 10.0.0.1') }),
      rateLimit: 'unavailable',
    });
    expect(unavailable.rate_limit).toBe('unavailable');
    const text = JSON.stringify([limited, unavailable, refused]);
    for (const leaked of ['origin":', 'http', 'rate-limit:', '10.0.0.1']) {
      expect(text).not.toContain(leaked);
    }
  });
});

describe('logRequest', () => {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
  });

  test('writes one "api request" line per request at a level set by the outcome; an abandoned request (status 0) is information', () => {
    logRequest(logger, input);
    logRequest(logger, { ...input, status: 404, error: new AppError(API_ROUTE_NOT_FOUND) });
    logRequest(logger, { ...input, status: 503, error: new AppError(API_REQUEST_TIMEOUT) });
    logRequest(logger, { ...input, status: 500, error: new AppError(INTERNAL_UNEXPECTED) });
    logRequest(logger, { ...input, status: 0, clientDisconnected: true });
    expect(sink.records.map((record) => [record.message, record.level, record.status])).toEqual([
      ['api request', 'info', 200],
      ['api request', 'info', 404],
      ['api request', 'warn', 503],
      ['api request', 'error', 500],
      ['api request', 'info', 0],
    ]);
    expect(sink.records[0]).toMatchObject({ service_name: 'fixora-api', operation_id: 'getThing' });
    expect(sink.records[4]).toMatchObject({ client_disconnected: true });
  });
});
