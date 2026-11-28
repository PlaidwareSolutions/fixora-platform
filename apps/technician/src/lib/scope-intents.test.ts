import { describe, expect, it } from 'vitest';

import { FINDING_INTENTS_STORAGE_KEY, createFindingIntentStore } from './finding-intents';
import { JOB_INTENT_MAX_AGE_MS } from './job-intents';
import {
  SCOPE_INTENTS_STORAGE_KEY,
  type ScopeIntent,
  clearScopeIntents,
  clearScopeIntentsOnSignOut,
  createScopeIntentStore,
} from './scope-intents';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';

/** One device storage holding several keys (two stores, two tabs). */
const deviceStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, next: string) => {
      values.set(key, next);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    raw: (key: string) => values.get(key) ?? null,
  };
};
const ids = () => {
  let n = 0;
  return () => `aaaaaaaa-aaaa-4aaa-8aaa-${String((n += 1)).padStart(12, '0')}`;
};
const PRICE = {
  lines: [{ kind: 'LABOR' as const, amount: { amount_minor: 12550, currency: 'USD' } }],
  total: { amount_minor: 12550, currency: 'USD' },
};
const CONFIRM = {
  expected_version: 6,
  work_description: 'Clear the line.\nReplace the trap.',
  price: PRICE,
};

describe('FIX-TECH-021 D-8: a stored confirmation carries its price, always', () => {
  it('a stored confirmation without a valid price is never read (so never sent); a valid one is read exactly', () => {
    const storage = deviceStorage();
    const entry = (body: Record<string, unknown>) => ({
      subjectId: REQUEST,
      ownerId: A,
      workOrderId: WORK_ORDER,
      action: 'confirm',
      idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
      correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
      body,
      createdAt: Date.now(),
    });
    const words = { expected_version: 3, work_description: 'x' };
    for (const price of [
      undefined,
      null,
      { ...PRICE, total: { amount_minor: 1, currency: 'USD' } },
      { lines: [], total: PRICE.total },
    ]) {
      storage.setItem(
        SCOPE_INTENTS_STORAGE_KEY,
        JSON.stringify({ version: 1, intents: [entry({ ...words, price })] }),
      );
      expect(
        createScopeIntentStore(storage).get(REQUEST, A),
        JSON.stringify(price),
      ).toBeUndefined();
    }
    storage.setItem(
      SCOPE_INTENTS_STORAGE_KEY,
      JSON.stringify({ version: 1, intents: [entry({ ...words, price: PRICE, extra: 1 })] }),
    );
    expect(createScopeIntentStore(storage).get(REQUEST, A)?.body).toEqual({
      ...words,
      price: PRICE,
    });
  });
});

describe('the scope intent store (D-6): one persisted key and exact body per job, owner-bound', () => {
  it('writes the intent before any send; a second tab and a reload see the same key and body', () => {
    const storage = deviceStorage();
    const tab1 = createScopeIntentStore(storage, { generateId: ids() });
    const begun = tab1.begin(REQUEST, A, WORK_ORDER, 'confirm', CONFIRM);
    expect(begun.kind).toBe('intent');
    const intent = (begun as { intent: ScopeIntent }).intent;
    expect(JSON.parse(storage.raw(SCOPE_INTENTS_STORAGE_KEY) ?? '')).toEqual({
      version: 1,
      intents: [intent],
    });
    const tab2 = createScopeIntentStore(storage, { generateId: ids() });
    expect(tab2.get(REQUEST, A)).toEqual(intent);
    expect(tab2.begin(REQUEST, A, WORK_ORDER, 'confirm', CONFIRM)).toEqual({
      kind: 'intent',
      intent,
    });
  });

  it('a different send of the same job is blocked while one is unresolved (other words, or a start)', () => {
    const store = createScopeIntentStore(deviceStorage(), { generateId: ids() });
    store.begin(REQUEST, A, WORK_ORDER, 'confirm', CONFIRM);
    expect(
      store.begin(REQUEST, A, WORK_ORDER, 'confirm', { ...CONFIRM, work_description: 'Other.' })
        .kind,
    ).toBe('blocked');
    expect(store.begin(REQUEST, A, WORK_ORDER, 'start', { expected_version: 6 }).kind).toBe(
      'blocked',
    );
    // another job is independent
    expect(store.begin(OTHER_REQUEST, A, WORK_ORDER, 'start', { expected_version: 2 }).kind).toBe(
      'intent',
    );
  });

  it("another person never sees or sends an earlier person's scope words; theirs are deleted", () => {
    const storage = deviceStorage();
    createScopeIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'confirm',
      CONFIRM,
    );
    const later = createScopeIntentStore(storage, { generateId: ids() });
    expect(later.get(REQUEST, B)).toBeUndefined();
    expect(storage.raw(SCOPE_INTENTS_STORAGE_KEY)).not.toContain('Clear the line');
  });

  it('resolve removes only the send whose key was answered', () => {
    const storage = deviceStorage();
    const store = createScopeIntentStore(storage, { generateId: ids() });
    const intent = (
      store.begin(REQUEST, A, WORK_ORDER, 'confirm', CONFIRM) as {
        intent: ScopeIntent;
      }
    ).intent;
    store.resolve(REQUEST, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    expect(store.get(REQUEST, A)).toEqual(intent);
    store.resolve(REQUEST, intent.idempotencyKey);
    expect(store.get(REQUEST, A)).toBeUndefined();
  });

  it('an entry older than the server key lifetime is dropped (an engineering upper bound)', () => {
    let now = 1_000_000;
    const storage = deviceStorage();
    const store = createScopeIntentStore(storage, { now: () => now, generateId: ids() });
    store.begin(REQUEST, A, WORK_ORDER, 'start', { expected_version: 3 });
    now += JOB_INTENT_MAX_AGE_MS + 1;
    expect(createScopeIntentStore(storage, { now: () => now }).get(REQUEST, A)).toBeUndefined();
  });

  it('a stored body of another kind or a malformed body is never read as a scope send', () => {
    const storage = deviceStorage();
    storage.setItem(
      SCOPE_INTENTS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        intents: [
          {
            subjectId: REQUEST,
            ownerId: A,
            workOrderId: WORK_ORDER,
            action: 'record',
            idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
            correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
            body: { expected_version: 3, description: 'x', observed_at: 'y' },
            createdAt: Date.now(),
          },
        ],
      }),
    );
    expect(createScopeIntentStore(storage).get(REQUEST, A)).toBeUndefined();
  });

  it('the scope store and the finding store are separate: one key each, neither reads the other', () => {
    const storage = deviceStorage();
    createFindingIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'accept',
      {
        expected_version: 2,
      },
    );
    const scope = createScopeIntentStore(storage, { generateId: ids() });
    expect(scope.get(REQUEST, A)).toBeUndefined();
    expect(scope.begin(REQUEST, A, WORK_ORDER, 'confirm', CONFIRM).kind).toBe('intent');
    expect(storage.raw(FINDING_INTENTS_STORAGE_KEY)).not.toContain('Clear the line');
  });

  it('OD-W5-12 option A: the sign-out clear removes every scope send, through the session cleanups', () => {
    const storage = deviceStorage();
    createScopeIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'confirm',
      CONFIRM,
    );
    let cleanup: (() => void) | undefined;
    const unregister = clearScopeIntentsOnSignOut(
      {
        onSignOut: (run: () => void) => {
          cleanup = run;
          return () => undefined;
        },
      },
      storage,
    );
    expect(typeof unregister).toBe('function');
    expect(storage.raw(SCOPE_INTENTS_STORAGE_KEY)).not.toBeNull();
    cleanup?.();
    expect(storage.raw(SCOPE_INTENTS_STORAGE_KEY)).toBeNull();
    // and the plain clear
    createScopeIntentStore(storage, { generateId: ids() }).begin(REQUEST, A, WORK_ORDER, 'start', {
      expected_version: 1,
    });
    clearScopeIntents(storage);
    expect(storage.raw(SCOPE_INTENTS_STORAGE_KEY)).toBeNull();
  });
});
