import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterEach, describe, expect, test } from 'vitest';

import { workerHealthSection, workerHealthSettingsFrom } from './config.js';
import { type WorkerHealthServer, startWorkerHealthServer } from './health.js';

/** The worker's private health listener (FIX-OBS-001, decision D6). */
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
});
const open: WorkerHealthServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close()));
});

async function start(alive: () => boolean, redisUp: () => boolean) {
  const server = await startWorkerHealthServer({
    port: 0,
    host: '127.0.0.1',
    checkTimeoutMs: 200,
    alive,
    checks: [
      { name: 'database', run: () => Promise.resolve() },
      {
        name: 'redis',
        run: () =>
          redisUp()
            ? Promise.resolve()
            : Promise.reject(Object.assign(new Error('down'), { code: 'REDIS_UNAVAILABLE' })),
      },
    ],
    logger,
  });
  open.push(server);
  return (path: string, method = 'GET') =>
    fetch(`http://127.0.0.1:${String(server.port)}${path}`, { method });
}

describe('the worker health listener', () => {
  test('live while the loop runs, ready while database and Redis answer, nothing else served', async () => {
    let running = true;
    let redis = true;
    const get = await start(
      () => running,
      () => redis,
    );
    expect((await get('/health/live')).status).toBe(200);
    const ready = await get('/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.headers.get('cache-control')).toBe('no-store');
    expect(await ready.json()).toEqual({
      status: 'ready',
      checks: [
        { name: 'database', status: 'pass' },
        { name: 'redis', status: 'pass' },
      ],
    });
    redis = false;
    const notReady = await get('/health/ready');
    expect(notReady.status).toBe(503);
    expect(await notReady.json()).toMatchObject({
      status: 'not_ready',
      checks: [
        { name: 'database', status: 'pass' },
        { name: 'redis', status: 'fail', error_code: 'REDIS_UNAVAILABLE' },
      ],
    });
    running = false;
    expect((await get('/health/live')).status).toBe(503);
    expect((await get('/metrics')).status).toBe(404);
    expect((await get('/health/live', 'POST')).status).toBe(404);
    expect((await get('/health/ready', 'HEAD')).status).toBe(503);
  });

  test('the two settings are set together or not at all', () => {
    expect(
      workerHealthSettingsFrom({
        WORKER_HEALTH_PORT: undefined,
        WORKER_HEALTH_CHECK_TIMEOUT_MS: undefined,
      }),
    ).toBeUndefined();
    expect(
      workerHealthSettingsFrom({ WORKER_HEALTH_PORT: 9100, WORKER_HEALTH_CHECK_TIMEOUT_MS: 500 }),
    ).toEqual({
      port: 9100,
      checkTimeoutMs: 500,
    });
    expect(() =>
      workerHealthSettingsFrom({
        WORKER_HEALTH_PORT: 9100,
        WORKER_HEALTH_CHECK_TIMEOUT_MS: undefined,
      }),
    ).toThrow(/together/);
    expect(Object.keys(workerHealthSection.fields)).toEqual([
      'WORKER_HEALTH_PORT',
      'WORKER_HEALTH_CHECK_TIMEOUT_MS',
    ]);
  });
});
