import { describe, expect, test } from 'vitest';

import { BearerCredential } from '../credential.js';
import { createRedisSessionStore, type SessionKv } from './redis-store.js';
import type { SessionEntry } from './store.js';

function fakeKv(clock: { at: number }) {
  const data = new Map<string, { value: string; endsAt: number; ttl: number }>();
  const kv: SessionKv = {
    get: (key) => {
      const held = data.get(key);
      return Promise.resolve(held === undefined || held.endsAt <= clock.at ? null : held.value);
    },
    setWithTtl: (key, value, ttlMs, options) => {
      if (options?.onlyIfAbsent === true && data.has(key)) return Promise.resolve(false);
      data.set(key, { value, endsAt: clock.at + ttlMs, ttl: ttlMs });
      return Promise.resolve(true);
    },
    delete: (key) => Promise.resolve(data.delete(key)),
  };
  return { kv, data };
}

const session = (endsAt: number): SessionEntry => ({
  kind: 'session',
  session: {
    id: 'session-1',
    subject: 'person-1',
    sessionToken: new BearerCredential('session-token-secret'),
    bearer: new BearerCredential('bearer-secret'),
    startedAt: 1000,
  },
  bearerAt: 1000,
  endsAt,
});

const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('expected a value');
  return value;
};

describe('the Redis staff session store (FIX-SEC-005 Part 3c)', () => {
  const setup = () => {
    const clock = { at: 1000 };
    const { kv, data } = fakeKv(clock);
    const store = createRedisSessionStore({
      kv,
      now: () => clock.at,
      keyFor: (id) => `fixora:development:session:staff-operations:${id}`,
    });
    return { clock, data, store };
  };

  test('a session round-trips, with the same revision until it is written again', async () => {
    const { store } = setup();
    const key = await store.create(session(100_000));
    expect(key).toBeDefined();
    const first = await store.get(must(key));
    expect(first).toMatchObject({ kind: 'session', bearerAt: 1000, endsAt: 100_000 });
    if (first?.kind !== 'session') throw new Error('expected a session');
    expect(first.session.id).toBe('session-1');
    expect(first.session.bearer.reveal()).toBe('bearer-secret');
    expect(first.session.sessionToken.reveal()).toBe('session-token-secret');
    expect((await store.get(must(key)))?.revision).toBe(first.revision);
    expect(await store.update(must(key), session(100_000))).toBe(true);
    expect((await store.get(must(key)))?.revision).toBe((first.revision ?? 0) + 1);
  });

  test('a pending sign-in keeps its attempt; an unknown address has none', async () => {
    const { store } = setup();
    const known = await store.create({
      kind: 'pending',
      attempt: new BearerCredential('attempt-secret'),
      endsAt: 5000,
    });
    const unknown = await store.create({ kind: 'pending', endsAt: 5000 });
    const a = await store.get(must(known));
    expect(a?.kind === 'pending' && a.attempt?.reveal()).toBe('attempt-secret');
    const b = await store.get(must(unknown));
    expect(b?.kind === 'pending' && b.attempt).toBeUndefined();
  });

  test('Redis holds no token, no cookie value and no plain digest of the person', async () => {
    const { store, data } = setup();
    const key = await store.create(session(100_000));
    const [redisKey, held] = must([...data.entries()][0]);
    expect(redisKey.startsWith('fixora:development:session:staff-operations:')).toBe(true);
    for (const secret of [must(key), 'bearer-secret', 'session-token-secret', 'person-1']) {
      expect(redisKey).not.toContain(secret);
      expect(must(held).value).not.toContain(secret);
      expect(Buffer.from(must(held).value, 'base64url').toString('utf8')).not.toContain(secret);
    }
  });

  test('the TTL is the remaining life, and an ended entry is gone', async () => {
    const { store, data, clock } = setup();
    const key = await store.create(session(11_000));
    expect(must([...data.values()][0]).ttl).toBe(10_000);
    clock.at = 11_000;
    expect(await store.get(must(key))).toBeUndefined();
    expect(await store.create(session(11_000))).toBeUndefined();
  });

  test('a stolen Redis value cannot be opened under another key', async () => {
    const { store, data } = setup();
    const key = await store.create(session(100_000));
    const other = await store.create(session(100_000));
    const keys = [...data.keys()];
    const [mine, theirs] = keys;
    // swap the sealed values: each is opened with the wrong cookie key and refused
    const a = must(data.get(must(mine)));
    const b = must(data.get(must(theirs)));
    data.set(must(mine), b);
    data.set(must(theirs), a);
    expect(await store.get(must(key))).toBeUndefined();
    expect(await store.get(must(other))).toBeUndefined();
  });

  test('update refuses a key that is not held, and delete removes it', async () => {
    const { store } = setup();
    expect(await store.update('nothing-here', session(100_000))).toBe(false);
    const key = await store.create(session(100_000));
    await store.delete(must(key));
    expect(await store.get(must(key))).toBeUndefined();
    expect(await store.update(must(key), session(100_000))).toBe(false);
  });

  test('a store that cannot answer rejects', async () => {
    const down: SessionKv = {
      get: () => Promise.reject(new Error('down')),
      setWithTtl: () => Promise.reject(new Error('down')),
      delete: () => Promise.reject(new Error('down')),
    };
    const store = createRedisSessionStore({ kv: down, keyFor: (id) => `x:${id}` });
    await expect(store.get('k')).rejects.toThrow();
  });
});
