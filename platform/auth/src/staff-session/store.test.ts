import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { BearerCredential } from '../credential.js';
import { createSessionStore, storeDigest } from './store.js';

const pending = (endsAt: number) => ({ kind: 'pending' as const, endsAt });
/** A pending sign-in the provider sent a code for (it has an attempt), unlike an unknown address. */
const real = (endsAt: number) => ({
  kind: 'pending' as const,
  attempt: new BearerCredential('method-1'),
  endsAt,
});
const session = (endsAt: number) => ({
  kind: 'session' as const,
  session: {
    subject: 'user-1',
    sessionToken: new BearerCredential('t'),
    bearer: new BearerCredential('b'),
    startedAt: 0,
  },
  bearerAt: 0,
  endsAt,
});

describe('the server-side session store (FIX-SEC-005 D4)', () => {
  it('issues a fresh 43-character key per entry and reads it back', () => {
    const store = createSessionStore({ now: () => 0 });
    const a = store.create(pending(10));
    const b = store.create(pending(10));
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(b).not.toBe(a);
    expect(store.get(a ?? '')?.kind).toBe('pending');
    expect(store.get('x'.repeat(43))).toBeUndefined();
  });

  it('removes an entry at its end, on read and by the sweep of the next write', () => {
    let at = 0;
    const store = createSessionStore({ now: () => at });
    const key = store.create(pending(100)) ?? '';
    at = 99;
    expect(store.get(key)).toBeDefined();
    at = 100;
    expect(store.get(key)).toBeUndefined();
    expect(store.size).toBe(0);
    at = 0;
    store.create(pending(50));
    at = 60;
    store.create(pending(200));
    expect(store.size).toBe(1);
  });

  it('refuses an entry already ended, and a session past the session bound', () => {
    const store = createSessionStore({ now: () => 10, maxSessions: 2 });
    expect(store.create(pending(10))).toBeUndefined();
    expect(store.create(session(20))).toBeDefined();
    expect(store.create(session(20))).toBeDefined();
    expect(store.create(session(20))).toBeUndefined();
  });

  it('pending sign-ins have their own bound: they never use session capacity, and the oldest makes room (MINOR-3)', () => {
    const store = createSessionStore({ now: () => 10, maxSessions: 2, maxPending: 3 });
    const sessionKeys = [store.create(session(100)), store.create(session(100))];
    const pendingKeys = [1, 2, 3].map(() => store.create(pending(100)) ?? '');
    // with the pending bound full, every held entry is still there
    for (const key of [...sessionKeys, ...pendingKeys]) expect(store.get(key ?? '')).toBeDefined();
    // a further send evicts the oldest pending sign-in only
    const fourth = store.create(pending(100)) ?? '';
    expect(store.get(fourth)?.kind).toBe('pending');
    expect(store.get(pendingKeys[0] ?? '')).toBeUndefined();
    expect(store.get(pendingKeys[1] ?? '')?.kind).toBe('pending');
    for (const key of sessionKeys) expect(store.get(key ?? '')?.kind).toBe('session');
    // a flood of sends never refuses a session that has room, nor removes one
    for (let i = 0; i < 50; i += 1) store.create(pending(100));
    expect(store.size).toBe(5);
    for (const key of sessionKeys) expect(store.get(key ?? '')?.kind).toBe('session');
  });

  it('a full pending bound evicts unknown-address entries first, real sign-ins only when none is left (re-review F1)', () => {
    const store = createSessionStore({ now: () => 10, maxPending: 3 });
    const r1 = store.create(real(100)) ?? '';
    const d1 = store.create(pending(100)) ?? '';
    const r2 = store.create(real(100)) ?? '';
    // a flood of unknown-address sends pushes out only each other
    const decoys = Array.from({ length: 20 }, () => store.create(pending(100)) ?? '');
    expect(store.get(d1)).toBeUndefined();
    expect(store.get(r1)?.kind).toBe('pending');
    expect(store.get(r2)?.kind).toBe('pending');
    expect(store.get(decoys.at(-1) ?? '')?.kind).toBe('pending');
    expect(decoys.slice(0, -1).every((key) => store.get(key) === undefined)).toBe(true);
    // with no decoy left, the oldest real sign-in makes room
    const r3 = store.create(real(100)) ?? '';
    const r4 = store.create(real(100)) ?? '';
    expect(store.get(r1)).toBeUndefined();
    for (const key of [r2, r3, r4]) expect(store.get(key)?.kind).toBe('pending');
  });

  it('indexes both maps by the SHA-256 of the cookie value, never the value (MINOR-2)', () => {
    const maps = { pending: new Map(), sessions: new Map() };
    const key = 'k'.repeat(43);
    const store = createSessionStore({ now: () => 0, randomKey: () => key, maps });
    store.create(pending(10));
    const digest = createHash('sha256').update(key).digest('base64url');
    expect([...maps.pending.keys()]).toEqual([digest]);
    expect(storeDigest(key)).toBe(digest);
    store.update(key, session(10));
    expect([...maps.sessions.keys()]).toEqual([digest]);
    expect(maps.pending.size).toBe(0);
  });

  it('reads an entry back by the key the cookie carries', () => {
    const store = createSessionStore({ now: () => 0, randomKey: () => 'k'.repeat(43) });
    const key = store.create(pending(10));
    expect(key).toBe('k'.repeat(43));
    expect(store.get('k'.repeat(43))).toBeDefined();
  });

  it('updates only a held entry and deletes on request', () => {
    const store = createSessionStore({ now: () => 0 });
    const key = store.create(pending(10)) ?? '';
    const session = {
      kind: 'session' as const,
      session: {
        subject: 'user-1',
        sessionToken: new BearerCredential('t'),
        bearer: new BearerCredential('b'),
        startedAt: 0,
      },
      bearerAt: 0,
      endsAt: 10,
    };
    expect(store.update(key, session)).toBe(true);
    expect(store.get(key)?.kind).toBe('session');
    expect(store.update('z'.repeat(43), session)).toBe(false);
    store.delete(key);
    expect(store.get(key)).toBeUndefined();
  });
});
