import { describe, expect, test } from 'vitest';

import { assertLocalLoadRun, loadVolume } from './local-only.js';
import { createLoadRecorder, percentile, runIterations } from './measure.js';

/** The load runner's own rules (FIX-PROD-003 Part 1): where it may run, how much, and its arithmetic. */
const LOCAL = {
  databaseUrl: 'postgres://fixture@127.0.0.1:5432/fixture_test',
  redisUrl: 'redis://localhost:6379',
  apiBase: 'http://127.0.0.1:4310',
};
const REMOTE = 'service.example.test';

describe('a load run stays on this machine', () => {
  test('local addresses are accepted', () => {
    expect(() => {
      assertLocalLoadRun(LOCAL, {});
    }).not.toThrow();
    expect(() => {
      assertLocalLoadRun(LOCAL, { APP_ENV: 'development', NODE_ENV: 'test' });
    }).not.toThrow();
  });

  test.each([
    ['the database', { ...LOCAL, databaseUrl: `postgres://fixture@${REMOTE}/fixture_test` }],
    [
      'a database host in the query',
      { ...LOCAL, databaseUrl: `postgres://fixture@127.0.0.1/fixture_test?host=${REMOTE}` },
    ],
    [
      'a database hostaddr in the query',
      { ...LOCAL, databaseUrl: 'postgres://fixture@127.0.0.1/fixture_test?hostaddr=192.0.2.1' },
    ],
    [
      'a database without a host (PGHOST would decide)',
      { ...LOCAL, databaseUrl: 'postgres:///fixture_test' },
    ],
    ['a Redis host in the query', { ...LOCAL, redisUrl: `redis://localhost?host=${REMOTE}` }],
    ['Redis', { ...LOCAL, redisUrl: `redis://${REMOTE}:6379` }],
    ['the API', { ...LOCAL, apiBase: `https://${REMOTE}` }],
    [
      'an API whose name only starts like a local one',
      { ...LOCAL, apiBase: `http://localhost.${REMOTE}` },
    ],
    ['an address it cannot read', { ...LOCAL, redisUrl: 'not an address' }],
  ])('%s elsewhere is refused, and the message does not repeat the address', (_name, addresses) => {
    let message = '';
    try {
      assertLocalLoadRun(addresses, {});
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain(REMOTE);
  });

  test.each([{ APP_ENV: 'staging' }, { APP_ENV: 'production' }, { NODE_ENV: 'production' }])(
    'the environment %o is refused even with local addresses',
    (environment) => {
      expect(() => {
        assertLocalLoadRun(LOCAL, environment);
      }).toThrow();
    },
  );
});

describe('the volume', () => {
  test('is tiny by default and bounded', () => {
    expect(loadVolume({})).toEqual({ iterations: 2, concurrency: 2 });
    expect(loadVolume({ LOAD_ITERATIONS: '20', LOAD_CONCURRENCY: '5' })).toEqual({
      iterations: 20,
      concurrency: 5,
    });
    for (const bad of ['0', '21', '1.5', 'many'])
      expect(() => loadVolume({ LOAD_ITERATIONS: bad })).toThrow('LOAD_ITERATIONS');
  });
});

describe('the measurement', () => {
  test('percentiles are nearest-rank, whatever the order', () => {
    const values = [50, 10, 40, 20, 30];
    expect([0.5, 0.95, 1].map((share) => percentile(values, share))).toEqual([30, 50, 50]);
    expect(percentile([7], 0.5)).toBe(7);
    expect(() => percentile([], 0.5)).toThrow(TypeError);
  });

  test('a failed step is timed, counted and rethrown', async () => {
    const times = [0, 10, 100, 130];
    const recorder = createLoadRecorder(() => times.shift() ?? 0);
    await recorder.time('j', 'op', () => Promise.resolve());
    await expect(
      recorder.time('j', 'op', () => Promise.reject(new Error('refused'))),
    ).rejects.toThrow('refused');
    expect(recorder.summary()).toEqual({
      j: { op: { count: 2, errors: 1, p50_ms: 10, p95_ms: 30, max_ms: 30 } },
    });
  });

  test('runs every iteration once, never more at once than asked, and keeps going after a failure', async () => {
    const seen: number[] = [];
    let [now, most] = [0, 0];
    const outcome = await runIterations({ iterations: 7, concurrency: 3 }, async (n) => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((resolve) => setTimeout(resolve, 1));
      now -= 1;
      seen.push(n);
      if (n === 2) throw new Error('step refused\nwith detail');
    });
    expect(seen.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(most).toBe(3);
    expect(outcome).toEqual({ completed: 6, failures: ['step refused'] });
  });
});
