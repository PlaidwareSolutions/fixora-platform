import { ANONYMOUS, authenticatedPrincipal } from '@fixora/platform-auth';
import { AppError, INTERNAL_UNEXPECTED } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { API_REQUEST_TIMEOUT, API_ROUTE_NOT_FOUND } from './errors.js';
import { type RequestLogInput, logRequest, requestLogFields } from './request-log.js';
import { defineRoute } from './router.js';

const route = defineRoute({
  method: 'GET',
  path: '/api/v1/things/:id',
  operationId: 'getThing',
  auth: 'authenticated',
  handle: () => Promise.resolve({ status: 204 }),
});
const identity = { provider: 'fake', subject: 'user-1' };
const input: RequestLogInput = {
  method: 'GET',
  route,
  path: '/api/v1/things/4b7c9f2e-1111-4111-8111-111111111111',
  status: 200,
  durationMs: 12,
  principal: authenticatedPrincipal(identity),
  client: { client_app: 'homeowner-web', client_version: '1.2.3' },
  error: undefined,
  clientDisconnected: false,
};

describe('requestLogFields', () => {
  test('a matched request logs the operation, the route pattern, the verified identity and the client fields, never the raw path', () => {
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
      auth_subject: 'user-1',
    });
    expect(JSON.stringify(requestLogFields(input))).not.toContain('4b7c9f2e');
  });

  test('an unmatched request logs its path, bounded, and no operation; an anonymous one logs no identity', () => {
    const fields = requestLogFields({
      ...input,
      route: undefined,
      path: `/api/v1/${'z'.repeat(300)}`,
      status: 404,
      principal: ANONYMOUS,
      client: {},
      error: new AppError(API_ROUTE_NOT_FOUND),
    });
    expect(fields.operation_id).toBeUndefined();
    expect(fields.route).toBeUndefined();
    expect((fields.path as string).length).toBe(128);
    expect(fields.auth).toBe('anonymous');
    expect(fields.auth_subject).toBeUndefined();
    expect(fields.error_code).toBe('API_ROUTE_NOT_FOUND');
    expect(fields.error).toMatchObject({
      code: 'API_ROUTE_NOT_FOUND',
      category: 'NOT_FOUND',
      status: 404,
    });
  });

  test('a failure before authentication logs no principal; a disconnected client is marked', () => {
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
});

describe('logRequest', () => {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
  });

  test('writes one "api request" line per request at a level set by the outcome', () => {
    logRequest(logger, input);
    logRequest(logger, { ...input, status: 404, error: new AppError(API_ROUTE_NOT_FOUND) });
    logRequest(logger, { ...input, status: 503, error: new AppError(API_REQUEST_TIMEOUT) });
    logRequest(logger, { ...input, status: 500, error: new AppError(INTERNAL_UNEXPECTED) });
    expect(sink.records.map((record) => [record.message, record.level, record.status])).toEqual([
      ['api request', 'info', 200],
      ['api request', 'info', 404],
      ['api request', 'warn', 503],
      ['api request', 'error', 500],
    ]);
    expect(sink.records[0]).toMatchObject({ service_name: 'fixora-api', operation_id: 'getThing' });
  });
});
