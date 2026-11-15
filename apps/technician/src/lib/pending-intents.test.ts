import { describe, expect, it } from 'vitest';

import { INTENT_MAX_AGE_MS, INTENTS_STORAGE_KEY, createIntentStore } from './pending-intents';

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
    const first = store.begin('o1', 'accept');
    expect(first?.idempotencyKey).toBeDefined();
    expect(storage.raw()).toContain(first?.idempotencyKey);
    // a double tap, a second tab and a reload all find the same key
    expect(store.begin('o1', 'accept')).toEqual(first);
    expect(createIntentStore(storage, { now: () => 2000 }).get('o1')).toEqual(first);
  });

  it('survives a reload: a fresh store over the same storage returns the stored intent', () => {
    const storage = memoryStorage();
    const before = createIntentStore(storage, { generateId: ids() }).begin('o1', 'decline');
    const after = createIntentStore(storage);
    expect(after.get('o1')).toEqual(before);
  });

  it('a different action is not started while one is unresolved', () => {
    const store = createIntentStore(memoryStorage(), { generateId: ids() });
    store.begin('o1', 'accept');
    expect(store.begin('o1', 'decline')).toBeUndefined();
    expect(store.begin('o2', 'decline')).toBeDefined();
  });

  it('resolve removes it, and the next tap gets a NEW key', () => {
    const storage = memoryStorage();
    const store = createIntentStore(storage, { generateId: ids() });
    const first = store.begin('o1', 'accept');
    store.resolve('o1');
    expect(store.get('o1')).toBeUndefined();
    const second = store.begin('o1', 'accept');
    expect(second?.idempotencyKey).not.toBe(first?.idempotencyKey);
  });

  it('drops an entry older than the 30-day idempotency window', () => {
    const storage = memoryStorage();
    const t0 = 1_000_000;
    createIntentStore(storage, { now: () => t0, generateId: ids() }).begin('o1', 'accept');
    expect(
      createIntentStore(storage, { now: () => t0 + INTENT_MAX_AGE_MS }).get('o1'),
    ).toBeDefined();
    expect(
      createIntentStore(storage, { now: () => t0 + INTENT_MAX_AGE_MS + 1 }).get('o1'),
    ).toBeUndefined();
  });

  it('two tabs starting different offers do not drop each other (read-merge-write)', () => {
    const storage = memoryStorage();
    const tabA = createIntentStore(storage, { generateId: ids() });
    const tabB = createIntentStore(storage, { generateId: ids() });
    tabA.begin('o1', 'accept');
    tabB.begin('o2', 'decline');
    tabA.begin('o3', 'accept');
    const fresh = createIntentStore(storage);
    expect(['o1', 'o2', 'o3'].map((id) => fresh.get(id)?.offerId)).toEqual(['o1', 'o2', 'o3']);
  });

  it('the memory fallback ages like a stored entry', () => {
    let t = 1_000_000;
    const store = createIntentStore(undefined, { now: () => t, generateId: ids() });
    store.begin('o1', 'accept');
    t += INTENT_MAX_AGE_MS;
    expect(store.get('o1')).toBeDefined();
    t += 1;
    expect(store.get('o1')).toBeUndefined();
  });

  it('stores only the offer id, action, keys and time', () => {
    const storage = memoryStorage();
    createIntentStore(storage, { generateId: ids() }).begin('o1', 'accept');
    const parsed = JSON.parse(storage.raw() ?? '{}') as { version: number; intents: object[] };
    expect(parsed.version).toBe(1);
    expect(Object.keys(parsed.intents[0] ?? {}).sort()).toEqual([
      'action',
      'correlationId',
      'createdAt',
      'idempotencyKey',
      'offerId',
    ]);
  });

  it('works from memory when storage is unavailable, and reads garbage as empty', () => {
    const none = createIntentStore(undefined, { generateId: ids() });
    const made = none.begin('o1', 'accept');
    expect(none.get('o1')).toEqual(made);
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const store = createIntentStore(throwing, { generateId: ids() });
    expect(store.begin('o1', 'accept')).toBeDefined();
    for (const junk of [
      'not json',
      '{"version":2,"intents":[]}',
      '{"version":1,"intents":[{"offerId":1}]}',
    ]) {
      expect(createIntentStore(memoryStorage(junk)).get('o1'), junk).toBeUndefined();
    }
    expect(INTENTS_STORAGE_KEY).toContain('offer-intents');
  });
});
