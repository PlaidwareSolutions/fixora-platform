import { describe, expect, it } from 'vitest';

import {
  FINDING_INTENT_MAX_AGE_MS,
  FINDING_INTENTS_STORAGE_KEY,
  type FindingBody,
  clearFindingIntents,
  clearFindingIntentsOnSignOut,
  createFindingIntentStore,
} from './finding-intents';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';

/** One storage shared by "two tabs" (two stores over the same storage). */
const memoryStorage = (initial?: string) => {
  let value: string | null = initial ?? null;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    },
    removeItem: () => {
      value = null;
    },
    raw: () => value,
  };
};
const ids = () => {
  let n = 0;
  return () => `aaaaaaaa-aaaa-4aaa-8aaa-${String((n += 1)).padStart(12, '0')}`;
};
const BODY: FindingBody = {
  expected_version: 4,
  description: 'Corroded shut-off valve under the sink.\nSlow drip.',
  observed_at: '2030-01-05T15:00:00.000Z',
  supersedes_finding_id: null,
};

describe('the finding intent store (FIX-TECH-007 D-6)', () => {
  it('writes the key, the owner and the EXACT body before anything is sent, and reuses them', () => {
    const storage = memoryStorage();
    const store = createFindingIntentStore(storage, { now: () => 1000, generateId: ids() });
    const begun = store.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    if (begun.kind !== 'intent') throw new Error('expected an intent');
    expect(JSON.parse(storage.raw() ?? '{}')).toEqual({ version: 1, intents: [begun.intent] });
    expect(begun.intent).toMatchObject({ ownerId: A, body: BODY, action: 'record' });
    expect(store.begin(REQUEST, A, WORK_ORDER, 'record', { ...BODY })).toEqual({
      kind: 'intent',
      intent: begun.intent,
    });
  });

  it('a reload and a second tab of the same person find the same key', () => {
    const storage = memoryStorage();
    const first = createFindingIntentStore(storage, { now: () => 1000, generateId: ids() });
    const begun = first.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    if (begun.kind !== 'intent') throw new Error('expected an intent');
    const second = createFindingIntentStore(storage, { now: () => 2000, generateId: ids() });
    expect(second.get(REQUEST, A)?.idempotencyKey).toBe(begun.intent.idempotencyKey);
  });

  it('review M1: another person is never shown, nor can send, the first person’s entry, and it is deleted', () => {
    const storage = memoryStorage();
    createFindingIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    const asB = createFindingIntentStore(storage, { generateId: ids() });
    expect(asB.get(REQUEST, B)).toBeUndefined();
    // gone from the device, not only hidden
    expect(storage.raw()).not.toContain('Corroded');
    // B starts a send of their own: a new key, never A's
    const mine = asB.begin(REQUEST, B, WORK_ORDER, 'record', BODY);
    expect(mine.kind === 'intent' && mine.intent.ownerId).toBe(B);
    expect(createFindingIntentStore(storage).get(REQUEST, A)).toBeUndefined();
  });

  it('review M1: an entry with no owner (an earlier store shape) is never returned and is deleted', () => {
    const legacy = {
      subjectId: REQUEST,
      workOrderId: WORK_ORDER,
      action: 'record',
      idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
      correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
      body: BODY,
      createdAt: 1,
    };
    const storage = memoryStorage(JSON.stringify({ version: 1, intents: [legacy] }));
    expect(createFindingIntentStore(storage, { now: () => 2 }).get(REQUEST, A)).toBeUndefined();
    expect(storage.raw()).not.toContain('Corroded');
  });

  it('the in-memory fallback is the owner’s only', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const store = createFindingIntentStore(throwing, { generateId: ids() });
    expect(store.begin(REQUEST, A, WORK_ORDER, 'record', BODY).kind).toBe('intent');
    expect(store.get(REQUEST, A)).toBeDefined();
    expect(store.get(REQUEST, B)).toBeUndefined();
    // once another person has asked, the first person's copy is gone from memory too
    expect(store.get(REQUEST, A)).toBeUndefined();
  });

  it('lead ruling G-TECH-007-1: an accept is stored the same way; a finding while it is unresolved is blocked', () => {
    const storage = memoryStorage();
    const store = createFindingIntentStore(storage, { generateId: ids() });
    const begun = store.begin(REQUEST, A, WORK_ORDER, 'accept', { expected_version: 1 });
    if (begun.kind !== 'intent') throw new Error('expected an intent');
    expect(begun.intent).toMatchObject({ action: 'accept', body: { expected_version: 1 } });
    expect(createFindingIntentStore(storage).get(REQUEST, A)?.idempotencyKey).toBe(
      begun.intent.idempotencyKey,
    );
    expect(store.begin(REQUEST, A, WORK_ORDER, 'record', BODY)).toEqual({ kind: 'blocked' });
    for (const bad of [
      { ...begun.intent, action: 'delete' },
      { ...begun.intent, body: { expected_version: '1' } },
    ]) {
      const odd = memoryStorage(JSON.stringify({ version: 1, intents: [bad] }));
      expect(createFindingIntentStore(odd).get(REQUEST, A)).toBeUndefined();
    }
  });

  it('a different finding (or another work order) while one is unresolved is blocked', () => {
    const store = createFindingIntentStore(memoryStorage(), { generateId: ids() });
    store.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    expect(
      store.begin(REQUEST, A, WORK_ORDER, 'record', { ...BODY, description: 'Other text' }),
    ).toEqual({ kind: 'blocked' });
    expect(store.begin(REQUEST, A, OTHER_REQUEST, 'record', BODY)).toEqual({ kind: 'blocked' });
  });

  it('another job of another tab survives a write (read-merge-write)', () => {
    const storage = memoryStorage();
    const a = createFindingIntentStore(storage, { generateId: ids() });
    const b = createFindingIntentStore(storage, { generateId: ids() });
    const first = a.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    b.begin(OTHER_REQUEST, A, WORK_ORDER, 'record', BODY);
    expect(a.get(OTHER_REQUEST, A)).toBeDefined();
    if (first.kind !== 'intent') throw new Error('expected an intent');
    a.resolve(REQUEST, first.intent.idempotencyKey);
    expect(b.get(REQUEST, A)).toBeUndefined();
    expect(b.get(OTHER_REQUEST, A)).toBeDefined();
  });

  it('review m1: resolve removes only the send whose key was answered; a newer send of another tab survives', () => {
    const storage = memoryStorage();
    const tab1 = createFindingIntentStore(storage, { generateId: ids() });
    const old = tab1.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    if (old.kind !== 'intent') throw new Error('expected an intent');
    // tab 2 forgets the old one and starts a new send
    const tab2 = createFindingIntentStore(storage, {
      generateId: () => 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001',
    });
    tab2.resolve(REQUEST, old.intent.idempotencyKey);
    const fresh = tab2.begin(REQUEST, A, WORK_ORDER, 'record', { ...BODY, description: 'New' });
    if (fresh.kind !== 'intent') throw new Error('expected an intent');
    // tab 1 now resolves its OLD key (its answer came late): the new send stays
    tab1.resolve(REQUEST, old.intent.idempotencyKey);
    expect(tab1.get(REQUEST, A)?.idempotencyKey).toBe(fresh.intent.idempotencyKey);
  });

  it('review m1: the memory fallback never brings a resolved send back', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const store = createFindingIntentStore(throwing, { generateId: ids() });
    const begun = store.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    if (begun.kind !== 'intent') throw new Error('expected an intent');
    store.resolve(REQUEST, 'cccccccc-cccc-4ccc-8ccc-000000000001');
    expect(store.get(REQUEST, A)).toBeDefined();
    store.resolve(REQUEST, begun.intent.idempotencyKey);
    expect(store.get(REQUEST, A)).toBeUndefined();
  });

  it('drops an entry the server has forgotten (the 30-day key lifetime, an engineering bound)', () => {
    const storage = memoryStorage();
    let now = 0;
    const store = createFindingIntentStore(storage, { now: () => now, generateId: ids() });
    store.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    now = FINDING_INTENT_MAX_AGE_MS + 1;
    expect(createFindingIntentStore(storage, { now: () => now }).get(REQUEST, A)).toBeUndefined();
  });

  it('reads stored entries as untrusted: a malformed entry is ignored, never sent', () => {
    for (const intents of [
      [{ subjectId: REQUEST, ownerId: A }],
      [
        {
          subjectId: REQUEST,
          ownerId: A,
          workOrderId: WORK_ORDER,
          action: 'record',
          idempotencyKey: 'not-a-uuid',
          correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
          body: BODY,
          createdAt: 1,
        },
      ],
    ]) {
      const storage = memoryStorage(JSON.stringify({ version: 1, intents }));
      expect(createFindingIntentStore(storage, { now: () => 2 }).get(REQUEST, A)).toBeUndefined();
    }
    expect(createFindingIntentStore(memoryStorage('{oops')).get(REQUEST, A)).toBeUndefined();
  });

  it('OD-W5-12 option A: the clear empties the device, its text included', () => {
    const storage = memoryStorage();
    createFindingIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    expect(storage.raw()).toContain('Corroded');
    clearFindingIntents(storage);
    expect(storage.raw()).toBeNull();
    expect(FINDING_INTENTS_STORAGE_KEY).toBe('fixora.technician.finding-intents.v1');
  });

  it('review M1: the clear is registered as a session sign-out cleanup, so every sign-out runs it', () => {
    const storage = memoryStorage();
    createFindingIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    const cleanups: (() => void)[] = [];
    clearFindingIntentsOnSignOut(
      {
        onSignOut: (cleanup) => {
          cleanups.push(cleanup);
          return () => undefined;
        },
      },
      storage,
    );
    expect(cleanups).toHaveLength(1);
    for (const cleanup of cleanups) cleanup();
    expect(storage.raw()).toBeNull();
  });
});

describe('FIX-TECH-017 S-4: list and hasAny read as get does', () => {
  it('list returns the owner’s sends oldest first, never another person’s, and writes nothing; hasAny sees anyone’s', () => {
    const storage = memoryStorage();
    let t = 1000;
    const store = createFindingIntentStore(storage, { now: () => (t += 1), generateId: ids() });
    expect(store.hasAny()).toBe(false);
    store.begin(OTHER_REQUEST, A, WORK_ORDER, 'record', BODY);
    store.begin(REQUEST, A, WORK_ORDER, 'accept', { expected_version: 4 });
    expect(store.list(A).map((i) => [i.subjectId, i.action])).toEqual([
      [OTHER_REQUEST, 'record'],
      [REQUEST, 'accept'],
    ]);
    expect(store.hasAny()).toBe(true);
    const before = storage.raw();
    expect(store.list(B)).toEqual([]);
    // second review MINOR-1: listing is read only; A's entries stay stored (get still deletes them)
    expect(storage.raw()).toBe(before);
    expect(store.hasAny()).toBe(true);
    expect(store.list(A)).toHaveLength(2);
  });
});
