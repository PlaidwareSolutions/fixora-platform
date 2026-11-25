import { describe, expect, it } from 'vitest';

import {
  FINDING_INTENT_MAX_AGE_MS,
  FINDING_INTENTS_STORAGE_KEY,
  type FindingBody,
  clearFindingIntents,
  createFindingIntentStore,
} from './finding-intents';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';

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
  it('writes the key and the EXACT body before anything is sent, and reuses them on a retry', () => {
    const storage = memoryStorage();
    const store = createFindingIntentStore(storage, { now: () => 1000, generateId: ids() });
    const begun = store.begin(REQUEST, WORK_ORDER, 'record', BODY);
    if (begun.kind !== 'intent') throw new Error('expected an intent');
    expect(JSON.parse(storage.raw() ?? '{}')).toEqual({ version: 1, intents: [begun.intent] });
    expect(begun.intent.body).toEqual(BODY);
    const again = store.begin(REQUEST, WORK_ORDER, 'record', { ...BODY });
    expect(again).toEqual({ kind: 'intent', intent: begun.intent });
  });

  it('a reload and a second tab find the same key (one storage, two stores)', () => {
    const storage = memoryStorage();
    const first = createFindingIntentStore(storage, { now: () => 1000, generateId: ids() });
    const begun = first.begin(REQUEST, WORK_ORDER, 'record', BODY);
    if (begun.kind !== 'intent') throw new Error('expected an intent');
    const second = createFindingIntentStore(storage, { now: () => 2000, generateId: ids() });
    expect(second.get(REQUEST)?.idempotencyKey).toBe(begun.intent.idempotencyKey);
    expect(second.begin(REQUEST, WORK_ORDER, 'record', BODY)).toEqual({
      kind: 'intent',
      intent: begun.intent,
    });
  });

  it('lead ruling G-TECH-007-1: an accept is stored the same way; a finding while it is unresolved is blocked', () => {
    const storage = memoryStorage();
    const store = createFindingIntentStore(storage, { generateId: ids() });
    const begun = store.begin(REQUEST, WORK_ORDER, 'accept', { expected_version: 1 });
    if (begun.kind !== 'intent') throw new Error('expected an intent');
    expect(begun.intent).toMatchObject({ action: 'accept', body: { expected_version: 1 } });
    const reloaded = createFindingIntentStore(storage);
    expect(reloaded.get(REQUEST)?.idempotencyKey).toBe(begun.intent.idempotencyKey);
    expect(reloaded.begin(REQUEST, WORK_ORDER, 'accept', { expected_version: 1 })).toEqual({
      kind: 'intent',
      intent: begun.intent,
    });
    expect(store.begin(REQUEST, WORK_ORDER, 'record', BODY)).toEqual({ kind: 'blocked' });
    // a stored entry whose action is unknown, or whose accept body is malformed, is never sent
    for (const bad of [
      { ...begun.intent, action: 'delete' },
      { ...begun.intent, body: { expected_version: '1' } },
    ]) {
      const odd = memoryStorage(JSON.stringify({ version: 1, intents: [bad] }));
      expect(createFindingIntentStore(odd).get(REQUEST)).toBeUndefined();
    }
  });

  it('a different finding (or another work order) while one is unresolved is blocked', () => {
    const store = createFindingIntentStore(memoryStorage(), { generateId: ids() });
    store.begin(REQUEST, WORK_ORDER, 'record', BODY);
    expect(
      store.begin(REQUEST, WORK_ORDER, 'record', { ...BODY, description: 'Other text' }),
    ).toEqual({
      kind: 'blocked',
    });
    expect(store.begin(REQUEST, OTHER_REQUEST, 'record', BODY)).toEqual({ kind: 'blocked' });
  });

  it('another job of another tab survives a write (read-merge-write); resolve removes only its own', () => {
    const storage = memoryStorage();
    const a = createFindingIntentStore(storage, { generateId: ids() });
    const b = createFindingIntentStore(storage, { generateId: ids() });
    a.begin(REQUEST, WORK_ORDER, 'record', BODY);
    b.begin(OTHER_REQUEST, WORK_ORDER, 'record', BODY);
    expect(a.get(OTHER_REQUEST)).toBeDefined();
    a.resolve(REQUEST);
    expect(b.get(REQUEST)).toBeUndefined();
    expect(b.get(OTHER_REQUEST)).toBeDefined();
  });

  it('drops an entry the server has forgotten (30 days, FD-14 statement 8)', () => {
    const storage = memoryStorage();
    let now = 0;
    const store = createFindingIntentStore(storage, { now: () => now, generateId: ids() });
    store.begin(REQUEST, WORK_ORDER, 'record', BODY);
    now = FINDING_INTENT_MAX_AGE_MS + 1;
    expect(createFindingIntentStore(storage, { now: () => now }).get(REQUEST)).toBeUndefined();
  });

  it('reads stored entries as untrusted: a malformed entry is ignored, never sent', () => {
    for (const intents of [
      [{ subjectId: REQUEST }],
      [
        {
          subjectId: REQUEST,
          workOrderId: WORK_ORDER,
          idempotencyKey: 'not-a-uuid',
          correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
          body: BODY,
          createdAt: 1,
        },
      ],
      [
        {
          subjectId: REQUEST,
          workOrderId: WORK_ORDER,
          idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
          correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
          body: { ...BODY, expected_version: '4' },
          createdAt: 1,
        },
      ],
    ]) {
      const storage = memoryStorage(JSON.stringify({ version: 1, intents }));
      expect(createFindingIntentStore(storage, { now: () => 2 }).get(REQUEST)).toBeUndefined();
    }
    expect(createFindingIntentStore(memoryStorage('{oops')).get(REQUEST)).toBeUndefined();
  });

  it('works from memory when storage refuses access', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const store = createFindingIntentStore(throwing, { generateId: ids() });
    const begun = store.begin(REQUEST, WORK_ORDER, 'record', BODY);
    expect(begun.kind).toBe('intent');
    expect(store.get(REQUEST)).toBeDefined();
  });

  it('OD-W5-12 option A: sign-out clears every finding of this device, its text included', () => {
    const storage = memoryStorage();
    createFindingIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      WORK_ORDER,
      'record',
      BODY,
    );
    expect(storage.raw()).toContain('Corroded');
    clearFindingIntents(storage);
    expect(storage.raw()).toBeNull();
    expect(createFindingIntentStore(storage).get(REQUEST)).toBeUndefined();
    expect(FINDING_INTENTS_STORAGE_KEY).toBe('fixora.technician.finding-intents.v1');
  });
});
