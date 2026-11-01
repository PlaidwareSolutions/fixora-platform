import { describe, expect, test } from 'vitest';

import {
  COMPARE_AND_DELETE_SCRIPT,
  INCREMENT_WITH_TTL_SCRIPT,
  type RedisCommandClient,
  createRedisStoreOverClient,
} from './ioredis-store.js';

/** A scripted stand-in for the client: records calls, answers or fails as told. */
function fakeClient(
  answers: Partial<Record<keyof RedisCommandClient, unknown>> = {},
  failure?: Error,
) {
  const calls: unknown[][] = [];
  const respond =
    <T>(name: keyof RedisCommandClient, fallback: T) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      if (failure !== undefined) return Promise.reject(failure);
      return Promise.resolve((name in answers ? answers[name] : fallback) as T);
    };
  const client: RedisCommandClient = {
    status: 'ready',
    get: respond('get', null),
    set: respond('set', 'OK'),
    del: respond('del', 1),
    eval: respond('eval', 1),
    ping: respond('ping', 'PONG'),
    quit: respond('quit', 'OK'),
    disconnect: () => {
      calls.push(['disconnect']);
    },
  };
  return { client, calls };
}

const KEY = 'fixora:development:lock:job:7';

describe('the ioredis adapter over a scripted client', () => {
  test('sends PX and NX as asked and interprets the replies', async () => {
    const { client, calls } = fakeClient({ get: 'v', set: null, del: 0, eval: 0 });
    const store = createRedisStoreOverClient(client);
    expect(await store.get(KEY)).toBe('v');
    expect(await store.setWithTtl(KEY, 'v', 1_500, { onlyIfAbsent: true })).toBe(false);
    expect(await store.delete(KEY)).toBe(false);
    expect(await store.deleteIfValue(KEY, 'v')).toBe(false);
    await store.ping();
    expect(calls).toEqual([
      ['get', KEY],
      ['set', KEY, 'v', 'PX', 1_500, 'NX'],
      ['del', KEY],
      ['eval', COMPARE_AND_DELETE_SCRIPT, 1, KEY, 'v'],
      ['ping'],
    ]);
    const ok = fakeClient();
    const okStore = createRedisStoreOverClient(ok.client);
    expect(await okStore.setWithTtl(KEY, 'v', 1_500)).toBe(true);
    expect(ok.calls[0]).toEqual(['set', KEY, 'v', 'PX', 1_500]);
    expect(await okStore.deleteIfValue(KEY, 'v')).toBe(true);
  });

  test('refuses a key outside the namespace, a missing TTL and a non-string value before any command', async () => {
    const { client, calls } = fakeClient();
    const store = createRedisStoreOverClient(client);
    await expect(store.get('session:1')).rejects.toThrow(TypeError);
    await expect(store.setWithTtl(KEY, 'v', 0)).rejects.toThrow(TypeError);
    await expect(store.setWithTtl(KEY, 1 as never, 10)).rejects.toThrow(TypeError);
    await expect(store.deleteIfValue(KEY, 1 as never)).rejects.toThrow(TypeError);
    expect(calls).toEqual([]);
  });

  test('normalises client failures to the two owned codes and closes idempotently', async () => {
    const connection = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), {
      code: 'ECONNREFUSED',
    });
    const down = createRedisStoreOverClient(fakeClient({}, connection).client);
    await expect(down.get(KEY)).rejects.toMatchObject({
      code: 'REDIS_UNAVAILABLE',
      retryable: true,
    });
    await expect(down.ping()).rejects.toMatchObject({ code: 'REDIS_UNAVAILABLE' });
    const reply = Object.assign(new Error('WRONGTYPE'), { name: 'ReplyError' });
    const wrong = createRedisStoreOverClient(fakeClient({}, reply).client);
    await expect(wrong.setWithTtl(KEY, 'v', 10)).rejects.toMatchObject({
      code: 'REDIS_COMMAND_FAILED',
      retryable: false,
    });
    const failingQuit = fakeClient({}, connection);
    const store = createRedisStoreOverClient(failingQuit.client);
    await expect(store.close()).resolves.toBeUndefined();
    await expect(store.close()).resolves.toBeUndefined();
    expect(failingQuit.calls.filter((c) => c[0] === 'quit')).toHaveLength(1);
    expect(failingQuit.calls.filter((c) => c[0] === 'disconnect')).toHaveLength(1); // the hard close always follows
    const connecting = fakeClient();
    const notReady = createRedisStoreOverClient({ ...connecting.client, status: 'connecting' });
    await notReady.close();
    expect(connecting.calls.map((c) => c[0])).toEqual(['disconnect']); // no QUIT queued behind a connection that is not ready
    const before = failingQuit.calls.length;
    await expect(store.get(KEY)).rejects.toThrow(TypeError); // a closed store serves nothing, it never hangs
    await expect(store.ping()).rejects.toThrow(TypeError);
    expect(failingQuit.calls).toHaveLength(before);
  });

  test('incrementWithTtl runs the one counter script and reads its reply (FIX-SEC-002, decision D10)', async () => {
    const { client, calls } = fakeClient({ eval: [3, 1_200] });
    const store = createRedisStoreOverClient(client);
    expect(await store.incrementWithTtl(KEY, 1_500)).toEqual({ count: 3, ttlMs: 1_200 });
    expect(calls).toEqual([['eval', INCREMENT_WITH_TTL_SCRIPT, 1, KEY, '1500']]);
    // INCR, then PEXPIRE only while the key has no expiry: a new counter, or one to repair.
    expect(INCREMENT_WITH_TTL_SCRIPT).toMatch(/incr.*pttl.*if ttl < 0 then.*pexpire/s);
  });

  test('incrementWithTtl refuses bad arguments before any command and an unexpected reply as a failed command', async () => {
    const { client, calls } = fakeClient({ eval: [1, 10] });
    const store = createRedisStoreOverClient(client);
    await expect(store.incrementWithTtl('counter', 10)).rejects.toThrow(TypeError);
    await expect(store.incrementWithTtl(KEY, 0)).rejects.toThrow(TypeError);
    await expect(store.incrementWithTtl(KEY, '10' as never)).rejects.toThrow(TypeError);
    expect(calls).toEqual([]);
    for (const reply of [1, null, [], [0, 10], [1, -1], [1], ['1', 10], [1, 10, 3], [1.5, 10]]) {
      const odd = createRedisStoreOverClient(fakeClient({ eval: reply }).client);
      await expect(odd.incrementWithTtl(KEY, 10), JSON.stringify(reply)).rejects.toMatchObject({
        code: 'REDIS_COMMAND_FAILED',
      });
    }
    const reply = Object.assign(new Error('ERR value is not an integer'), { name: 'ReplyError' });
    const wrong = createRedisStoreOverClient(fakeClient({}, reply).client);
    await expect(wrong.incrementWithTtl(KEY, 10)).rejects.toMatchObject({
      code: 'REDIS_COMMAND_FAILED',
    });
    const connection = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const down = createRedisStoreOverClient(fakeClient({}, connection).client);
    await expect(down.incrementWithTtl(KEY, 10)).rejects.toMatchObject({
      code: 'REDIS_UNAVAILABLE',
    });
  });
});
