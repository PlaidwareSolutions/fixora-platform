import { describe, expect, it } from 'vitest';

import {
  INTENT_MAX_AGE_MS,
  INTENTS_STORAGE_KEY,
  clearOfferIntents,
  clearOfferIntentsOnSignOut,
  createIntentStore,
} from './pending-intents';

/** Two people as the server names them (`user_id`). */
const A = 'user-a';
const B = 'user-b';

const memoryStorage = (initial?: string) => {
  let value: string | null = initial ?? null;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    },
    raw: () => value,
  };
};
const ids = () => {
  let n = 0;
  return () => `aaaaaaaa-aaaa-4aaa-8aaa-${String((n += 1)).padStart(12, '0')}`;
};

describe('the in-flight intent store (FIX-TECH-003 D6)', () => {
  it('writes the key BEFORE anything is sent and reuses it for the same action', () => {
    const storage = memoryStorage();
    const store = createIntentStore(storage, { now: () => 1000, generateId: ids() });
    const first = store.begin('o1', A, 'accept');
    expect(first?.idempotencyKey).toBeDefined();
    expect(storage.raw()).toContain(first?.idempotencyKey);
    // a double tap, a second tab and a reload all find the same key
    expect(store.begin('o1', A, 'accept')).toEqual(first);
    expect(createIntentStore(storage, { now: () => 2000 }).get('o1', A)).toEqual(first);
  });

  it('survives a reload: a fresh store over the same storage returns the stored intent', () => {
    const storage = memoryStorage();
    const before = createIntentStore(storage, { generateId: ids() }).begin('o1', A, 'decline');
    const after = createIntentStore(storage);
    expect(after.get('o1', A)).toEqual(before);
  });

  it('a different action is not started while one is unresolved', () => {
    const store = createIntentStore(memoryStorage(), { generateId: ids() });
    store.begin('o1', A, 'accept');
    expect(store.begin('o1', A, 'decline')).toBeUndefined();
    expect(store.begin('o2', A, 'decline')).toBeDefined();
  });

  it('resolve removes it, and the next tap gets a NEW key', () => {
    const storage = memoryStorage();
    const store = createIntentStore(storage, { generateId: ids() });
    const first = store.begin('o1', A, 'accept');
    store.resolve('o1', A, first?.idempotencyKey ?? '');
    expect(store.get('o1', A)).toBeUndefined();
    const second = store.begin('o1', A, 'accept');
    expect(second?.idempotencyKey).not.toBe(first?.idempotencyKey);
  });

  it('a late answer of an older send leaves the newer one: only its own key is removed', () => {
    const storage = memoryStorage();
    // two pages of the app: the one that was left holds the older send, the open one the newer
    const left = createIntentStore(storage, { generateId: ids() });
    const open = createIntentStore(storage, { generateId: () => crypto.randomUUID() });
    left.begin('o1', A, 'decline');
    const seen = open.get('o1', A);
    open.resolve('o1', A, seen?.idempotencyKey ?? '');
    const newer = open.begin('o1', A, 'accept');
    left.resolve('o1', A, seen?.idempotencyKey ?? '');
    expect(open.get('o1', A)).toEqual(newer);
    expect(storage.raw()).toContain(newer?.idempotencyKey);
    // and the page that was left holds no copy of its own answered send
    expect(left.get('o1', A)).toEqual(newer);
  });

  it('settledElsewhere: only when a readable record was written with the key and no longer has it', () => {
    const storage = memoryStorage();
    const store = createIntentStore(storage, { generateId: ids() });
    const sent = store.begin('o1', A, 'accept');
    if (sent === undefined) throw new Error('not begun');
    expect(store.settledElsewhere(sent)).toBe(false);
    createIntentStore(storage).resolve('o1', A, sent.idempotencyKey);
    expect(store.settledElsewhere(sent)).toBe(true);
    // no record (a sign-out, a cleared device) or an unreadable one proves nothing
    for (const raw of ['', 'null', '{', '{"version":1}', '7']) {
      storage.setItem('k', raw);
      expect(store.settledElsewhere(sent), raw).toBe(false);
    }
    // a device that refuses to store the key: its absence is not an answer
    const full = {
      getItem: () => '{"version":1,"intents":[]}',
      setItem: () => {
        throw new Error('full');
      },
    };
    const memoryOnly = createIntentStore(full, { generateId: ids() });
    const held = memoryOnly.begin('o1', A, 'accept');
    if (held === undefined) throw new Error('not begun');
    expect(memoryOnly.settledElsewhere(held)).toBe(false);
  });

  it('drops an entry older than the 30-day idempotency window', () => {
    const storage = memoryStorage();
    const t0 = 1_000_000;
    createIntentStore(storage, { now: () => t0, generateId: ids() }).begin('o1', A, 'accept');
    expect(
      createIntentStore(storage, { now: () => t0 + INTENT_MAX_AGE_MS }).get('o1', A),
    ).toBeDefined();
    expect(
      createIntentStore(storage, { now: () => t0 + INTENT_MAX_AGE_MS + 1 }).get('o1', A),
    ).toBeUndefined();
  });

  it('two tabs starting different offers do not drop each other (read-merge-write)', () => {
    const storage = memoryStorage();
    const tabA = createIntentStore(storage, { generateId: ids() });
    const tabB = createIntentStore(storage, { generateId: ids() });
    tabA.begin('o1', A, 'accept');
    tabB.begin('o2', A, 'decline');
    tabA.begin('o3', A, 'accept');
    const fresh = createIntentStore(storage);
    expect(['o1', 'o2', 'o3'].map((id) => fresh.get(id, A)?.offerId)).toEqual(['o1', 'o2', 'o3']);
  });

  it('the memory fallback ages like a stored entry', () => {
    let t = 1_000_000;
    const store = createIntentStore(undefined, { now: () => t, generateId: ids() });
    store.begin('o1', A, 'accept');
    t += INTENT_MAX_AGE_MS;
    expect(store.get('o1', A)).toBeDefined();
    t += 1;
    expect(store.get('o1', A)).toBeUndefined();
  });

  it('stores only the offer id, action, keys and time', () => {
    const storage = memoryStorage();
    createIntentStore(storage, { generateId: ids() }).begin('o1', A, 'accept');
    const parsed = JSON.parse(storage.raw() ?? '{}') as { version: number; intents: object[] };
    expect(parsed.version).toBe(1);
    expect(Object.keys(parsed.intents[0] ?? {}).sort()).toEqual([
      'action',
      'correlationId',
      'createdAt',
      'idempotencyKey',
      'offerId',
      'ownerId',
    ]);
  });

  it('works from memory when storage is unavailable, and reads garbage as empty', () => {
    const none = createIntentStore(undefined, { generateId: ids() });
    const made = none.begin('o1', A, 'accept');
    expect(none.get('o1', A)).toEqual(made);
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const store = createIntentStore(throwing, { generateId: ids() });
    expect(store.begin('o1', A, 'accept')).toBeDefined();
    for (const junk of [
      'not json',
      '{"version":2,"intents":[]}',
      '{"version":1,"intents":[{"offerId":1}]}',
    ]) {
      expect(createIntentStore(memoryStorage(junk)).get('o1', A), junk).toBeUndefined();
    }
    expect(INTENTS_STORAGE_KEY).toContain('offer-intents');
  });
});

const KEY = '11111111-1111-4111-8111-111111111111';
const COR = '22222222-2222-4222-8222-222222222222';
const entry = (over: Record<string, unknown> = {}) => ({
  offerId: 'o1',
  ownerId: A,
  action: 'accept',
  idempotencyKey: KEY,
  correlationId: COR,
  createdAt: 1,
  ...over,
});
const device = (...intents: unknown[]) => memoryStorage(JSON.stringify({ version: 1, intents }));
const storedOwners = (raw: string | null): unknown[] =>
  raw === null || raw === ''
    ? []
    : (JSON.parse(raw) as { intents: { ownerId?: unknown }[] }).intents.map((i) => i.ownerId);

describe('FIX-TECH-OWNER-BIND: an offer response is bound to the person who made it', () => {
  it("person A's stored response is never returned for person B, and is deleted when B reads", () => {
    const storage = device(entry());
    const store = createIntentStore(storage, { now: () => 2 });
    expect(store.get('o1', B)).toBeUndefined();
    expect(storage.raw()).not.toContain(KEY);
    expect(storedOwners(storage.raw())).toEqual([]);
    // gone for A too: the device no longer holds it
    expect(createIntentStore(storage, { now: () => 2 }).get('o1', A)).toBeUndefined();
  });

  it("B's tap on the same offer is a NEW key, never A's (nothing of A's can be sent under B)", () => {
    const storage = device(entry());
    const made = createIntentStore(storage, { now: () => 2, generateId: ids() }).begin(
      'o1',
      B,
      'accept',
    );
    expect(made?.idempotencyKey).not.toBe(KEY);
    expect(made?.ownerId).toBe(B);
    expect(storedOwners(storage.raw())).toEqual([B]);
    // and a DIFFERENT action of A's does not block B
    const declined = device(entry({ action: 'decline' }));
    expect(
      createIntentStore(declined, { now: () => 2, generateId: ids() }).begin('o1', B, 'accept'),
    ).toBeDefined();
  });

  it("A's own response is still A's: returned, reused with the same key", () => {
    const store = createIntentStore(device(entry()), { now: () => 2 });
    expect(store.get('o1', A)).toMatchObject({ idempotencyKey: KEY, ownerId: A });
    expect(store.begin('o1', A, 'accept')?.idempotencyKey).toBe(KEY);
    expect(store.begin('o1', A, 'decline')).toBeUndefined();
  });

  it("A's memory copy (storage refused) is never returned to B, and B's tap is a NEW key", () => {
    const store = createIntentStore(undefined, { now: () => 2, generateId: ids() });
    const mine = store.begin('o1', A, 'accept');
    expect(store.get('o1', B)).toBeUndefined();
    expect(store.begin('o1', B, 'accept')?.idempotencyKey).not.toBe(mine?.idempotencyKey);
  });

  it('no owner known: nothing returned, nothing begun, nothing written', () => {
    for (const none of [undefined, '']) {
      const storage = device(entry());
      const before = storage.raw();
      const store = createIntentStore(storage, { now: () => 2, generateId: ids() });
      expect(store.get('o1', none)).toBeUndefined();
      expect(store.begin('o2', none, 'accept')).toBeUndefined();
      store.resolve('o1', none, 'k');
      expect(storage.raw()).toBe(before);
    }
  });

  it('an entry stored before owners (no ownerId) is never returned and is deleted', () => {
    for (const bad of [{ ownerId: undefined }, { ownerId: '' }, { ownerId: 7 }]) {
      const storage = device(entry(bad));
      const store = createIntentStore(storage, { now: () => 2, generateId: ids() });
      expect(store.get('o1', A), JSON.stringify(bad)).toBeUndefined();
      expect(storage.raw()).not.toContain(KEY);
      expect(store.begin('o1', A, 'accept')?.idempotencyKey).not.toBe(KEY);
    }
  });

  it("another person's entry for ANOTHER offer is deleted too (nothing of A stays readable)", () => {
    const storage = device(entry({ offerId: 'o9' }), entry({ offerId: 'o2', ownerId: B }));
    createIntentStore(storage, { now: () => 2 }).get('o1', B);
    expect(storedOwners(storage.raw())).toEqual([B]);
  });

  it('a sign-out empties the store through the session cleanups, and not before', () => {
    let removed = 0;
    const storage = {
      ...device(entry()),
      removeItem: () => {
        removed += 1;
      },
    };
    const cleanups: (() => void)[] = [];
    const session = {
      onSignOut: (cleanup: () => void) => {
        cleanups.push(cleanup);
        return () => {
          cleanups.splice(cleanups.indexOf(cleanup), 1);
        };
      },
    };
    const off = clearOfferIntentsOnSignOut(session, storage);
    expect(removed).toBe(0);
    for (const cleanup of cleanups) cleanup();
    expect(removed).toBe(1);
    off();
    expect(cleanups).toEqual([]);
    // without removeItem the key is emptied, and the store then reads nothing
    const plain = device(entry());
    clearOfferIntents(plain);
    expect(plain.raw()).toBe('');
    expect(createIntentStore(plain, { now: () => 2 }).get('o1', A)).toBeUndefined();
    clearOfferIntents(undefined);
  });
});
