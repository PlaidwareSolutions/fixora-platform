import { describe, expect, it } from 'vitest';

import {
  ACTION_INTENT_MAX_AGE_MS,
  ACTION_INTENTS_STORAGE_KEY,
  canonical,
  clearActionIntents,
  clearActionIntentsOnSignOut,
  createActionIntentStore,
} from './action-intents';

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
const WINDOW = { starts_at: '2030-01-05T15:00:00.000Z', ends_at: '2030-01-05T17:00:00.000Z' };

describe('the action intent store (FIX-TECH-004 D6)', () => {
  it('writes the key and the exact payload BEFORE anything is sent and reuses them', () => {
    const storage = memoryStorage();
    const store = createActionIntentStore(storage, { now: () => 1000, generateId: ids() });
    const begun = store.begin('a1', A, 'reschedule', WINDOW);
    expect(begun.kind).toBe('intent');
    const intent = begun.kind === 'intent' ? begun.intent : undefined;
    expect(storage.raw()).toContain(intent?.idempotencyKey);
    expect(storage.raw()).toContain('2030-01-05T17:00:00.000Z');
    // a double tap, a second tab and a reload all find the same key and body
    expect(
      store.begin('a1', A, 'reschedule', { ends_at: WINDOW.ends_at, starts_at: WINDOW.starts_at }),
    ).toEqual(begun);
    expect(createActionIntentStore(storage, { now: () => 2000 }).get('a1', A)).toEqual(intent);
  });

  it('a late answer of an older send leaves the newer one: only its own key is removed', () => {
    const storage = memoryStorage();
    // two pages of the app: the one that was left holds the older send, the open one the newer
    const left = createActionIntentStore(storage, { generateId: ids() });
    const open = createActionIntentStore(storage, { generateId: () => crypto.randomUUID() });
    left.begin('a1', A, 'en_route', {});
    const seen = open.get('a1', A);
    open.resolve('a1', A, seen?.idempotencyKey ?? '');
    const begun = open.begin('a1', A, 'arrived', {});
    const newer = begun.kind === 'intent' ? begun.intent : undefined;
    left.resolve('a1', A, seen?.idempotencyKey ?? '');
    expect(open.get('a1', A)).toEqual(newer);
    expect(storage.raw()).toContain(newer?.idempotencyKey);
    // and the page that was left holds no copy of its own answered send
    expect(left.get('a1', A)).toEqual(newer);
  });

  it('settledElsewhere: only when a readable record was written with the key and no longer has it', () => {
    const storage = memoryStorage();
    const store = createActionIntentStore(storage, { generateId: ids() });
    store.begin('a1', A, 'en_route', {});
    const sent = store.get('a1', A);
    if (sent === undefined) throw new Error('not begun');
    expect(store.settledElsewhere(sent)).toBe(false);
    createActionIntentStore(storage).resolve('a1', A, sent.idempotencyKey);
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
    const memoryOnly = createActionIntentStore(full, { generateId: ids() });
    memoryOnly.begin('a1', A, 'en_route', {});
    const held = memoryOnly.get('a1', A);
    if (held === undefined) throw new Error('not begun');
    expect(memoryOnly.settledElsewhere(held)).toBe(false);
  });

  it('a different action or a different body is not started while one is unresolved', () => {
    const store = createActionIntentStore(memoryStorage(), { generateId: ids() });
    store.begin('a1', A, 'reschedule', WINDOW);
    expect(store.begin('a1', A, 'cancel', { reason_code: 'OTHER' })).toEqual({ kind: 'blocked' });
    expect(
      store.begin('a1', A, 'reschedule', { ...WINDOW, ends_at: '2030-01-05T18:00:00.000Z' }),
    ).toEqual({
      kind: 'blocked',
    });
    expect(store.begin('a2', A, 'cancel', { reason_code: 'OTHER' }).kind).toBe('intent');
  });

  it('resolve removes it and the next start gets a NEW key', () => {
    const storage = memoryStorage();
    const store = createActionIntentStore(storage, { generateId: ids() });
    const first = store.begin('a1', A, 'cancel', { reason_code: 'OTHER' });
    store.resolve('a1', A, first.kind === 'intent' ? first.intent.idempotencyKey : '');
    expect(store.get('a1', A)).toBeUndefined();
    expect(storage.raw()).not.toContain('a1');
    const second = store.begin('a1', A, 'cancel', { reason_code: 'OTHER' });
    expect(
      second.kind === 'intent' && first.kind === 'intent' && second.intent.idempotencyKey,
    ).not.toBe(first.kind === 'intent' ? first.intent.idempotencyKey : '');
  });

  it('drops an entry older than 30 days (the server forgot the key)', () => {
    let now = 0;
    const storage = memoryStorage();
    const store = createActionIntentStore(storage, { now: () => now, generateId: ids() });
    store.begin('a1', A, 'cancel', { reason_code: 'OTHER' });
    now = ACTION_INTENT_MAX_AGE_MS + 1;
    expect(store.get('a1', A)).toBeUndefined();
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
    const begun = store.begin('a1', A, 'cancel', { reason_code: 'OTHER' });
    expect(begun.kind).toBe('intent');
    expect(store.get('a1', A)).toEqual(begun.kind === 'intent' ? begun.intent : undefined);
    const damaged = createActionIntentStore(memoryStorage('{not json'));
    expect(damaged.get('a1', A)).toBeUndefined();
    expect(createActionIntentStore(undefined).begin('a1', A, 'cancel', {}).kind).toBe('intent');
  });

  it('ignores hostile stored entries: bad ids, unknown actions, non-object payloads, wrong version', () => {
    const good = '11111111-1111-4111-8111-111111111111';
    const entry = (over: Record<string, unknown>) => ({
      subjectId: 'a1',
      ownerId: A,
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
        createActionIntentStore(storage, { now: () => 2 }).get('a1', A),
        JSON.stringify(bad),
      ).toBeUndefined();
    }
    const wrong = memoryStorage(JSON.stringify({ version: 2, intents: [entry({})] }));
    expect(createActionIntentStore(wrong, { now: () => 2 }).get('a1', A)).toBeUndefined();
    const fine = memoryStorage(JSON.stringify({ version: 1, intents: [entry({})] }));
    expect(createActionIntentStore(fine, { now: () => 2 }).get('a1', A)?.action).toBe('cancel');
    expect(ACTION_INTENTS_STORAGE_KEY).toContain('action-intents');
  });

  it('keeps another subject entry when writing (read-merge-write)', () => {
    const storage = memoryStorage();
    createActionIntentStore(storage, { generateId: ids() }).begin('a1', A, 'cancel', {
      reason_code: 'OTHER',
    });
    createActionIntentStore(storage, { generateId: ids() }).begin('a2', A, 'cancel', {
      reason_code: 'OTHER',
    });
    const fresh = createActionIntentStore(storage);
    expect(fresh.get('a1', A)).toBeDefined();
    expect(fresh.get('a2', A)).toBeDefined();
  });

  it('canonical text ignores key order', () => {
    expect(canonical({ b: 1, a: [{ d: 1, c: 2 }] })).toBe(canonical({ a: [{ c: 2, d: 1 }], b: 1 }));
    expect(canonical({ a: 1 })).not.toBe(canonical({ a: 2 }));
  });
});

const KEY_A = '11111111-1111-4111-8111-111111111111';
const COR_A = '22222222-2222-4222-8222-222222222222';
const KEY_B = '33333333-3333-4333-8333-333333333333';
const COR_B = '44444444-4444-4444-8444-444444444444';
/** A device as the Wave 4 build left it: an en-route tap queued offline, and an unrelated cancel. */
const wave4 = (queued: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 1,
    intents: [
      {
        subjectId: 'a1',
        action: 'en_route',
        idempotencyKey: KEY_A,
        correlationId: COR_A,
        payload: {},
        createdAt: 1,
        offline: true,
        sent: false,
        ...queued,
      },
      {
        subjectId: 'a2',
        ownerId: A,
        action: 'cancel',
        idempotencyKey: KEY_B,
        correlationId: COR_B,
        payload: { reason_code: 'X' },
        createdAt: 1,
      },
    ],
  });
const storedSubjects = (raw: string | null): string[] =>
  raw === null
    ? []
    : (JSON.parse(raw) as { intents: { subjectId: string }[] }).intents.map((i) => i.subjectId);

describe('no tap is queued offline any more (FIX-TECH-016 Part 2, G-TECH-016-3 option A)', () => {
  it('a new intent carries no offline or sent flag, and the store has no markSent', () => {
    const storage = memoryStorage();
    const store = createActionIntentStore(storage, { now: () => 5000, generateId: ids() });
    const begun = store.begin('a1', A, 'en_route', {});
    expect(begun.kind === 'intent' && Object.keys(begun.intent).sort()).toEqual(
      [
        'action',
        'correlationId',
        'createdAt',
        'idempotencyKey',
        'ownerId',
        'payload',
        'subjectId',
      ].sort(),
    );
    expect(storage.raw()).not.toMatch(/"offline"|"sent"/);
    expect('markSent' in store).toBe(false);
  });
  it('a tap the Wave 4 build queued offline is never returned, so it can never be sent', () => {
    const store = createActionIntentStore(memoryStorage(wave4()), { now: () => 2 });
    expect(store.get('a1', A)).toBeUndefined();
    expect(store.get('a2', A)).toMatchObject({ action: 'cancel', idempotencyKey: KEY_B });
    // a new tap on that appointment is a NEW key, never the queued one
    const fresh = createActionIntentStore(memoryStorage(wave4()), {
      now: () => 2,
      generateId: ids(),
    }).begin('a1', A, 'en_route', {});
    expect(fresh.kind === 'intent' && fresh.intent.idempotencyKey).not.toBe(KEY_A);
  });
  it('dropQueuedTap deletes it unsent and names its action; the other entry is kept', () => {
    const storage = memoryStorage(wave4());
    const store = createActionIntentStore(storage, { now: () => 2 });
    expect(store.dropQueuedTap('a2')).toBeUndefined();
    expect(storedSubjects(storage.raw())).toEqual(['a1', 'a2']);
    expect(store.dropQueuedTap('a1')).toEqual({ action: 'en_route', removed: true });
    expect(storedSubjects(storage.raw())).toEqual(['a2']);
    expect(storage.raw()).not.toContain(KEY_A);
    expect(store.dropQueuedTap('a1')).toBeUndefined();
    const arrived = memoryStorage(wave4({ action: 'arrived' }));
    expect(createActionIntentStore(arrived, { now: () => 2 }).dropQueuedTap('a1')).toEqual({
      action: 'arrived',
      removed: true,
    });
  });
  it('no other visit and no other screen erases a queued tap: it waits, unsent, for its own visit', () => {
    const storage = memoryStorage(wave4());
    const store = createActionIntentStore(storage, { now: () => 2, generateId: ids() });
    store.get('a2', A);
    store.get('a2', B);
    const other = store.begin('t1', A, 'availability', { windows: [] });
    store.resolve('t1', A, other.kind === 'intent' ? other.intent.idempotencyKey : '');
    expect(store.dropQueuedTap('t1')).toBeUndefined();
    expect(storedSubjects(storage.raw())).toEqual(['a1']);
    expect(store.get('a1', A)).toBeUndefined();
    expect(store.list(A)).toEqual([]);
    expect(store.hasAny()).toBe(false);
    expect(store.dropQueuedTap('a1')).toEqual({ action: 'en_route', removed: true });
    expect(storedSubjects(storage.raw())).toEqual([]);
  });
  it('two queued taps: opening the one visit leaves the other one for its own', () => {
    const taps = ['a1', 'a3'].map((subjectId) => ({
      subjectId,
      action: 'arrived',
      idempotencyKey: KEY_A,
      correlationId: COR_A,
      payload: {},
      createdAt: 1,
      sent: false,
    }));
    const storage = memoryStorage(JSON.stringify({ version: 1, intents: taps }));
    const store = createActionIntentStore(storage, { now: () => 2 });
    expect(store.dropQueuedTap('a1')).toEqual({ action: 'arrived', removed: true });
    expect(JSON.parse(storage.raw() ?? '')).toEqual({ version: 1, intents: [taps[1]] });
    expect(store.dropQueuedTap('a3')).toEqual({ action: 'arrived', removed: true });
  });
  it('a Wave 4 tap made offline that WAS sent is an ordinary unresolved send of its owner (same key, same body)', () => {
    const store = createActionIntentStore(memoryStorage(wave4({ sent: true, ownerId: A })), {
      now: () => 2,
    });
    expect(store.dropQueuedTap('a1')).toBeUndefined();
    expect(store.get('a1', A)).toEqual({
      subjectId: 'a1',
      ownerId: A,
      action: 'en_route',
      idempotencyKey: KEY_A,
      correlationId: COR_A,
      payload: {},
      createdAt: 1,
    });
  });
  it('FIX-TECH-OWNER-BIND: such a sent tap stored WITHOUT an owner is never returned and is deleted', () => {
    const storage = memoryStorage(wave4({ sent: true }));
    const store = createActionIntentStore(storage, { now: () => 2 });
    expect(store.dropQueuedTap('a1')).toBeUndefined();
    expect(store.get('a1', A)).toBeUndefined();
    expect(storage.raw()).not.toContain(KEY_A);
  });
});

const KEY = '55555555-5555-4555-8555-555555555555';
const COR = '66666666-6666-4666-8666-666666666666';
const entryOf = (over: Record<string, unknown> = {}) => ({
  subjectId: 'a1',
  ownerId: A,
  action: 'cancel',
  idempotencyKey: KEY,
  correlationId: COR,
  payload: { reason_code: 'OTHER' },
  createdAt: 1,
  ...over,
});
const device = (...intents: unknown[]) => memoryStorage(JSON.stringify({ version: 1, intents }));
const storedOwners = (raw: string | null): unknown[] =>
  raw === null || raw === ''
    ? []
    : (JSON.parse(raw) as { intents: { ownerId?: unknown }[] }).intents.map((i) => i.ownerId);

describe('FIX-TECH-OWNER-BIND: an unresolved send is bound to the person who made it', () => {
  it("person A's stored send is never returned for person B, and is deleted when B reads", () => {
    const storage = device(entryOf());
    const store = createActionIntentStore(storage, { now: () => 2 });
    expect(store.get('a1', B)).toBeUndefined();
    expect(storage.raw()).not.toContain(KEY);
    expect(storage.raw()).not.toContain('OTHER');
    expect(createActionIntentStore(storage, { now: () => 2 }).get('a1', A)).toBeUndefined();
  });

  it("B's tap is a NEW key with B's body; A's different send never blocks B", () => {
    const storage = device(entryOf());
    const store = createActionIntentStore(storage, { now: () => 2, generateId: ids() });
    // the same action and body: still never A's key
    const same = store.begin('a1', B, 'cancel', { reason_code: 'OTHER' });
    expect(same.kind === 'intent' && same.intent.idempotencyKey).not.toBe(KEY);
    expect(same.kind === 'intent' && same.intent.ownerId).toBe(B);
    const other = createActionIntentStore(device(entryOf()), { now: () => 2, generateId: ids() });
    expect(other.begin('a1', B, 'reschedule', WINDOW).kind).toBe('intent');
    expect(storedOwners(storage.raw())).toEqual([B]);
  });

  it("A's own send is still A's: returned and reused with the same key and body", () => {
    const store = createActionIntentStore(device(entryOf()), { now: () => 2 });
    expect(store.get('a1', A)).toMatchObject({ idempotencyKey: KEY, ownerId: A });
    const again = store.begin('a1', A, 'cancel', { reason_code: 'OTHER' });
    expect(again.kind === 'intent' && again.intent.idempotencyKey).toBe(KEY);
    expect(store.begin('a1', A, 'cancel', { reason_code: 'X' })).toEqual({ kind: 'blocked' });
  });

  it("A's memory copy (storage refused) is never returned to B", () => {
    const store = createActionIntentStore(undefined, { now: () => 2, generateId: ids() });
    const mine = store.begin('a1', A, 'en_route', {});
    expect(store.get('a1', B)).toBeUndefined();
    const theirs = store.begin('a1', B, 'en_route', {});
    expect(theirs.kind === 'intent' && theirs.intent.idempotencyKey).not.toBe(
      mine.kind === 'intent' ? mine.intent.idempotencyKey : '',
    );
  });

  it('no owner known: nothing returned, nothing begun, nothing written', () => {
    for (const none of [undefined, '']) {
      const storage = device(entryOf());
      const before = storage.raw();
      const store = createActionIntentStore(storage, { now: () => 2, generateId: ids() });
      expect(store.get('a1', none)).toBeUndefined();
      expect(store.begin('a2', none, 'en_route', {})).toEqual({ kind: 'blocked' });
      store.resolve('a1', none, 'k');
      expect(storage.raw()).toBe(before);
    }
  });

  it('an entry stored before owners (no ownerId) is never returned and is deleted', () => {
    for (const bad of [{ ownerId: undefined }, { ownerId: '' }, { ownerId: 7 }]) {
      const storage = device(entryOf(bad));
      const store = createActionIntentStore(storage, { now: () => 2, generateId: ids() });
      expect(store.get('a1', A), JSON.stringify(bad)).toBeUndefined();
      expect(storage.raw()).not.toContain(KEY);
      const fresh = store.begin('a1', A, 'cancel', { reason_code: 'OTHER' });
      expect(fresh.kind === 'intent' && fresh.intent.idempotencyKey).not.toBe(KEY);
    }
  });

  it("B's resolve removes only B's entry", () => {
    const storage = device(
      entryOf({ ownerId: B, subjectId: 'b1' }),
      entryOf({ subjectId: 'b2', ownerId: B }),
    );
    createActionIntentStore(storage, { now: () => 2 }).resolve('b1', B, KEY);
    expect(storedOwners(storage.raw())).toEqual([B]);
    expect(storage.raw()).toContain('b2');
  });

  it('a sign-out empties the store through the session cleanups, and not before', () => {
    let removed = 0;
    const storage = {
      ...device(entryOf()),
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
    const off = clearActionIntentsOnSignOut(session, storage);
    expect(removed).toBe(0);
    for (const cleanup of cleanups) cleanup();
    expect(removed).toBe(1);
    off();
    expect(cleanups).toEqual([]);
    const plain = device(entryOf());
    clearActionIntents(plain);
    expect(plain.raw()).toBe('');
    expect(createActionIntentStore(plain, { now: () => 2 }).get('a1', A)).toBeUndefined();
    clearActionIntents(undefined);
  });
});
