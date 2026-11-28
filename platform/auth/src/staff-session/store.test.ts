import { describe, expect, it } from 'vitest';

import { BearerCredential } from '../credential.js';
import { createSessionStore } from './store.js';

const pending = (endsAt: number) => ({ kind: 'pending' as const, endsAt });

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

  it('refuses an entry already ended, and one past the bound', () => {
    const store = createSessionStore({ now: () => 10, maxEntries: 2 });
    expect(store.create(pending(10))).toBeUndefined();
    expect(store.create(pending(20))).toBeDefined();
    expect(store.create(pending(20))).toBeDefined();
    expect(store.create(pending(20))).toBeUndefined();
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
