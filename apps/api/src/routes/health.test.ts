import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { type MemorySink, createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterEach, describe, expect, test } from 'vitest';

import { UNSELECTED_PROVIDER } from '../http/authentication.js';
import { createRouter } from '../http/router.js';
import { type ApiServer, createApiServer } from '../http/server.js';
import { healthRoutes } from './health.js';

/** The health endpoints over `node:http` (FIX-OBS-001, decisions D2 to D5; AC-01). */
const identity = {
  service_name: 'fixora-api',
  service_version: 'build-1234',
  environment: 'staging',
} as const;
const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

async function start(
  checks: { name: string; run: (signal: AbortSignal) => Promise<void> }[],
  options: { draining?: () => boolean; checkTimeoutMs?: number } = {},
) {
  const sink: MemorySink = createMemorySink();
  const server = createApiServer({
    router: createRouter(
      healthRoutes({
        checks,
        checkTimeoutMs: options.checkTimeoutMs ?? 200,
        draining: options.draining ?? (() => false),
      }),
    ),
    logger: createLogger({ identity, sink, level: 'debug' }),
    provider: UNSELECTED_PROVIDER,
    authorizer: DENY_ALL_AUTHORIZER,
    settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000 },
  });
  const address = await server.listen(0, '127.0.0.1');
  open.push(server);
  const get = (path: string) => fetch(`http://127.0.0.1:${String(address.port)}${path}`);
  const lines = () => sink.records.filter((record) => record.message === 'api request');
  return { get, lines, sink };
}

describe('liveness and readiness (AC-01)', () => {
  test('alive touches no dependency; ready runs the checks; both are no-store and disclose nothing else', async () => {
    let ran = 0;
    const h = await start([
      {
        name: 'database',
        run: () => {
          ran += 1;
          return Promise.resolve();
        },
      },
    ]);
    const live = await h.get('/health/live');
    expect(live.status).toBe(200);
    expect(live.headers.get('cache-control')).toBe('no-store');
    expect(await live.json()).toMatchObject({ data: { status: 'alive' } });
    expect(ran).toBe(0);
    const ready = await h.get('/health/ready');
    expect(ready.status).toBe(200);
    const body = (await ready.json()) as { data: unknown };
    expect(body.data).toEqual({
      status: 'ready',
      checks: [
        { name: 'database', status: 'pass' },
        { name: 'shutdown', status: 'pass' },
      ],
    });
    expect(ran).toBe(1);
    const text = JSON.stringify(body);
    expect(text).not.toContain('build-1234');
    expect(text).not.toContain('staging');
  });

  test('a failing dependency is 503 API_NOT_READY naming the check and its code, never the driver message, while alive stays 200', async () => {
    const h = await start([
      {
        name: 'database',
        run: () =>
          Promise.reject(
            Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2'), {
              code: 'DATABASE_UNAVAILABLE',
            }),
          ),
      },
    ]);
    const ready = await h.get('/health/ready');
    expect(ready.status).toBe(503);
    const text = await ready.text();
    expect(JSON.parse(text)).toMatchObject({
      error: {
        code: 'API_NOT_READY',
        retryable: true,
        details: {
          checks: [
            { name: 'database', status: 'fail', error_code: 'DATABASE_UNAVAILABLE' },
            { name: 'shutdown', status: 'pass' },
          ],
        },
      },
    });
    expect(text).not.toContain('10.0.0.5');
    expect(text).not.toContain('hunter2');
    expect((await h.get('/health/live')).status).toBe(200);
  });

  test('a stalled dependency answers not ready at the check bound, well before the request deadline', async () => {
    const h = await start([{ name: 'database', run: () => new Promise<void>(() => undefined) }], {
      checkTimeoutMs: 100,
    });
    const at = performance.now();
    const ready = await h.get('/health/ready');
    expect(performance.now() - at).toBeLessThan(1000);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({
      error: {
        code: 'API_NOT_READY',
        details: {
          checks: [
            { name: 'database', status: 'timeout' },
            { name: 'shutdown', status: 'pass' },
          ],
        },
      },
    });
  });

  test('once shutdown begins, readiness fails so traffic drains; liveness stays alive (D3)', async () => {
    let draining = false;
    const h = await start([{ name: 'database', run: () => Promise.resolve() }], {
      draining: () => draining,
    });
    expect((await h.get('/health/ready')).status).toBe(200);
    draining = true;
    const ready = await h.get('/health/ready');
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({
      error: {
        details: {
          checks: [
            { name: 'database', status: 'pass' },
            { name: 'shutdown', status: 'fail' },
          ],
        },
      },
    });
    expect((await h.get('/health/live')).status).toBe(200);
  });

  test('a successful probe is logged at debug; a failing one keeps its level (D5)', async () => {
    let healthy = true;
    const h = await start([
      {
        name: 'database',
        run: () => (healthy ? Promise.resolve() : Promise.reject(new Error('down'))),
      },
    ]);
    await h.get('/health/live');
    await h.get('/health/ready');
    healthy = false;
    await h.get('/health/ready');
    expect(h.lines().map((line) => [line.level, line.status])).toEqual([
      ['debug', 200],
      ['debug', 200],
      ['warn', 503],
    ]);
  });
});
