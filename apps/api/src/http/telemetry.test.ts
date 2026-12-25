import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { createLogger, createMemorySink, createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { afterEach, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from './authentication.js';
import { createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';
import { requestLabels } from './telemetry.js';

/** The API's request telemetry over `node:http` (FIX-OBS-002, decision D7; AC-01). */
const identity = {
  service_name: 'fixora-api',
  service_version: 'build-7',
  environment: 'staging',
} as const;
const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

async function start() {
  const exporter = createMemoryExporter();
  const server = createApiServer({
    router: createRouter([
      defineRoute({
        method: 'GET',
        path: '/api/v1/things/:id',
        operationId: 'getThing',
        auth: 'anonymous',
        handle: (request) =>
          request.params.id === 'boom'
            ? Promise.reject(new Error('database password=hunter2 refused'))
            : Promise.resolve({ data: { id: request.params.id ?? '' } }),
      }),
    ]),
    logger: createLogger({ identity, sink: createMemorySink() }),
    provider: UNSELECTED_PROVIDER,
    authorizer: DENY_ALL_AUTHORIZER,
    settings: { bodyLimitBytes: 1024, requestTimeoutMs: 1000 },
    telemetry: createTelemetry({ identity, exporter }),
  });
  const address = await server.listen(0, '127.0.0.1');
  open.push(server);
  const get = (path: string) => fetch(`http://127.0.0.1:${String(address.port)}${path}`);
  return { get, exporter };
}

describe('request telemetry', () => {
  test('every request records its count, duration and span with the identity and the request correlation, never its path', async () => {
    const h = await start();
    const response = await h.get('/api/v1/things/user-123');
    const requestId = response.headers.get('x-request-id');
    const records = h.exporter.records;
    const metrics = records.filter((r) => r.kind === 'metric');
    expect(metrics.map((m) => [m.name, m.labels])).toEqual([
      ['http.server.requests', { operation: 'getThing', method: 'GET', status_class: '2xx' }],
      ['http.server.duration', { operation: 'getThing', status_class: '2xx' }],
    ]);
    for (const record of records) {
      expect(record.resource).toEqual(identity);
      expect(record.request_id).toBe(requestId);
    }
    expect(records.filter((r) => r.kind === 'span').map((s) => s.name)).toEqual(['http.request']);
    expect(JSON.stringify(records)).not.toContain('user-123');
  });

  test('an unexpected failure is reported by its code only; an unknown route is labelled unmatched', async () => {
    const h = await start();
    expect((await h.get('/api/v1/things/boom')).status).toBe(500);
    await h.get('/api/v1/nowhere');
    const errors = h.exporter.records.filter((r) => r.kind === 'error');
    expect(errors).toMatchObject([
      { operation: 'api.request', error_code: 'INTERNAL_UNEXPECTED', status: 500 },
    ]);
    expect(JSON.stringify(h.exporter.records)).not.toContain('hunter2');
    const spans = h.exporter.records.filter(
      (r): r is Extract<typeof r, { kind: 'span' }> => r.kind === 'span',
    );
    expect(spans.map((s) => [s.status, s.error_code])).toEqual([
      ['error', 'INTERNAL_UNEXPECTED'], // a request answered 5xx is an error span
      ['ok', undefined], // a 4xx is the client's, not the server's
    ]);
    const counts = h.exporter.records.filter(
      (r) => r.kind === 'metric' && r.name === 'http.server.requests',
    );
    expect(counts.map((c) => (c.kind === 'metric' ? c.labels : {}))).toEqual([
      { operation: 'getThing', method: 'GET', status_class: '5xx' },
      { operation: 'unmatched', method: 'GET', status_class: '4xx' },
    ]);
  });

  test('labels fold anything outside their bounded sets', () => {
    expect(requestLabels(undefined, 'BREW', 0)).toEqual({
      operation: 'unmatched',
      method: 'other',
      status_class: 'none',
    });
    expect(requestLabels('x'.repeat(100), 'PATCH', 409)).toEqual({
      operation: 'unmatched',
      method: 'PATCH',
      status_class: '4xx',
    });
  });
});
