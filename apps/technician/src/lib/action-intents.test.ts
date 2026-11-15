import { describe, expect, it } from 'vitest';

import {
  ACTION_INTENT_MAX_AGE_MS,
  ACTION_INTENTS_STORAGE_KEY,
  canonical,
  createActionIntentStore,
} from './action-intents';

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
const WINDOW = { starts_at: '2030-01-05T15:00:00.000Z', ends_at: '2030-01-05T17:00:00.000Z' };

describe('the action intent store (FIX-TECH-004 D6)', () => {
  it('writes the key and the exact payload BEFORE anything is sent and reuses them', () => {
    const storage = memoryStorage();
    const store = createActionIntentStore(storage, { now: () => 1000, generateId: ids() });
    const begun = store.begin('a1', 'reschedule', WINDOW);
    expect(begun.kind).toBe('intent');
    const intent = begun.kind === 'intent' ? begun.intent : undefined;
    expect(storage.raw()).toContain(intent?.idempotencyKey);
    expect(storage.raw()).toContain('2030-01-05T17:00:00.000Z');
    // a double tap, a second tab and a reload all find the same key and body
    expect(
      store.begin('a1', 'reschedule', { ends_at: WINDOW.ends_at, starts_at: WINDOW.starts_at }),
    ).toEqual(begun);
    expect(createActionIntentStore(storage, { now: () => 2000 }).get('a1')).toEqual(intent);
  });

  it('a different action or a different body is not started while one is unresolved', () => {
    const store = createActionIntentStore(memoryStorage(), { generateId: ids() });
    store.begin('a1', 'reschedule', WINDOW);
    expect(store.begin('a1', 'cancel', { reason_code: 'OTHER' })).toEqual({ kind: 'blocked' });
    expect(
      store.begin('a1', 'reschedule', { ...WINDOW, ends_at: '2030-01-05T18:00:00.000Z' }),
    ).toEqual({
      kind: 'blocked',
    });
    expect(store.begin('a2', 'cancel', { reason_code: 'OTHER' }).kind).toBe('intent');
  });

  it('resolve removes it and the next start gets a NEW key', () => {
    const storage = memoryStorage();
    const store = createActionIntentStore(storage, { generateId: ids() });
    const first = store.begin('a1', 'cancel', { reason_code: 'OTHER' });
    store.resolve('a1');
    expect(store.get('a1')).toBeUndefined();
    expect(storage.raw()).not.toContain('a1');
    const second = store.begin('a1', 'cancel', { reason_code: 'OTHER' });
    expect(
      second.kind === 'intent' && first.kind === 'intent' && second.intent.idempotencyKey,
    ).not.toBe(first.kind === 'intent' ? first.intent.idempotencyKey : '');
  });

  it('drops an entry older than 30 days (the server forgot the key)', () => {
    let now = 0;
    const storage = memoryStorage();
    const store = createActionIntentStore(storage, { now: () => now, generateId: ids() });
    store.begin('a1', 'cancel', { reason_code: 'OTHER' });
    now = ACTION_INTENT_MAX_AGE_MS + 1;
    expect(store.get('a1')).toBeUndefined();
  });

  it('works from memory when storage refuses or is damaged', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const store = createActionIntentStore(blocked, { generateId: ids() });
    const begun = store.begin('a1', 'cancel', { reason_code: 'OTHER' });
    expect(begun.kind).toBe('intent');
    expect(store.get('a1')).toEqual(begun.kind === 'intent' ? begun.intent : undefined);
    const damaged = createActionIntentStore(memoryStorage('{not json'));
    expect(damaged.get('a1')).toBeUndefined();
    expect(createActionIntentStore(undefined).begin('a1', 'cancel', {}).kind).toBe('intent');
  });

  it('ignores hostile stored entries: bad ids, unknown actions, non-object payloads, wrong version', () => {
    const good = '11111111-1111-4111-8111-111111111111';
    const entry = (over: Record<string, unknown>) => ({
      subjectId: 'a1',
      action: 'cancel',
      idempotencyKey: good,
      correlationId: good,
      payload: { reason_code: 'OTHER' },
      createdAt: 1,
      ...over,
    });
    for (const bad of [
      entry({ idempotencyKey: 'x' }),
      entry({ action: '__proto__' }),
      entry({ action: 'accept' }),
      entry({ payload: 'x' }),
      entry({ payload: [1] }),
      entry({ createdAt: 'now' }),
    ]) {
      const storage = memoryStorage(JSON.stringify({ version: 1, intents: [bad] }));
      expect(
        createActionIntentStore(storage, { now: () => 2 }).get('a1'),
        JSON.stringify(bad),
      ).toBeUndefined();
    }
    const wrong = memoryStorage(JSON.stringify({ version: 2, intents: [entry({})] }));
    expect(createActionIntentStore(wrong, { now: () => 2 }).get('a1')).toBeUndefined();
    const fine = memoryStorage(JSON.stringify({ version: 1, intents: [entry({})] }));
    expect(createActionIntentStore(fine, { now: () => 2 }).get('a1')?.action).toBe('cancel');
    expect(ACTION_INTENTS_STORAGE_KEY).toContain('action-intents');
  });

  it('keeps another subject entry when writing (read-merge-write)', () => {
    const storage = memoryStorage();
    createActionIntentStore(storage, { generateId: ids() }).begin('a1', 'cancel', {
      reason_code: 'OTHER',
    });
    createActionIntentStore(storage, { generateId: ids() }).begin('a2', 'cancel', {
      reason_code: 'OTHER',
    });
    const fresh = createActionIntentStore(storage);
    expect(fresh.get('a1')).toBeDefined();
    expect(fresh.get('a2')).toBeDefined();
  });

  it('canonical text ignores key order', () => {
    expect(canonical({ b: 1, a: [{ d: 1, c: 2 }] })).toBe(canonical({ a: [{ c: 2, d: 1 }], b: 1 }));
    expect(canonical({ a: 1 })).not.toBe(canonical({ a: 2 }));
  });
});
