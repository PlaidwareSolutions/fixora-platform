import { describe, expect, it } from 'vitest';

import { JOB_INTENT_MAX_AGE_MS } from './job-intents';
import {
  SCOPE_CHANGE_INTENTS_STORAGE_KEY,
  type ScopeChangeIntent,
  clearScopeChangeIntents,
  clearScopeChangeIntentsOnSignOut,
  createScopeChangeIntentStore,
} from './scope-change-intents';
import { SCOPE_INTENTS_STORAGE_KEY, createScopeIntentStore } from './scope-intents';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';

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
const REQUEST_BODY = {
  expected_version: 6,
  work_description: 'Clear the line.\nReplace the trap.',
  price: PRICE,
};

describe('the scope-change intent store (D-8): one persisted key and exact body per job, owner-bound', () => {
  it('writes the intent before any send; a second tab and a reload see the same key and body', () => {
    const storage = deviceStorage();
    const tab1 = createScopeChangeIntentStore(storage, { generateId: ids() });
    const begun = tab1.begin(REQUEST, A, WORK_ORDER, 'request', REQUEST_BODY);
    expect(begun.kind).toBe('intent');
    const intent = (begun as { intent: ScopeChangeIntent }).intent;
    expect(JSON.parse(storage.raw(SCOPE_CHANGE_INTENTS_STORAGE_KEY) ?? '')).toEqual({
      version: 1,
      intents: [intent],
    });
    const tab2 = createScopeChangeIntentStore(storage, { generateId: ids() });
    expect(tab2.get(REQUEST, A)).toEqual(intent);
    expect(tab2.begin(REQUEST, A, WORK_ORDER, 'request', REQUEST_BODY)).toEqual({
      kind: 'intent',
      intent,
    });
  });

  it('a different send of the same job is blocked while one is unresolved (other words, or a path)', () => {
    const store = createScopeChangeIntentStore(deviceStorage(), { generateId: ids() });
    store.begin(REQUEST, A, WORK_ORDER, 'request', REQUEST_BODY);
    expect(
      store.begin(REQUEST, A, WORK_ORDER, 'request', { ...REQUEST_BODY, work_description: 'x' })
        .kind,
    ).toBe('blocked');
    expect(
      store.begin(REQUEST, A, WORK_ORDER, 'path', { expected_version: 6, choice: 'RESUME' }).kind,
    ).toBe('blocked');
    expect(
      store.begin(OTHER_REQUEST, A, WORK_ORDER, 'path', { expected_version: 2, choice: 'CANCEL' })
        .kind,
    ).toBe('intent');
  });

  it("another person never sees or sends an earlier person's words; theirs are deleted", () => {
    const storage = deviceStorage();
    createScopeChangeIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'request',
      REQUEST_BODY,
    );
    const later = createScopeChangeIntentStore(storage, { generateId: ids() });
    expect(later.get(REQUEST, B)).toBeUndefined();
    expect(storage.raw(SCOPE_CHANGE_INTENTS_STORAGE_KEY)).not.toContain('Clear the line');
  });

  it('resolve removes only the send whose key was answered; the 30-day bound drops an old one', () => {
    let now = 1_000_000;
    const storage = deviceStorage();
    const store = createScopeChangeIntentStore(storage, { now: () => now, generateId: ids() });
    const intent = (
      store.begin(REQUEST, A, WORK_ORDER, 'path', { expected_version: 3, choice: 'RESUME' }) as {
        intent: ScopeChangeIntent;
      }
    ).intent;
    store.resolve(REQUEST, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    expect(store.get(REQUEST, A)).toEqual(intent);
    now += JOB_INTENT_MAX_AGE_MS + 1;
    expect(
      createScopeChangeIntentStore(storage, { now: () => now }).get(REQUEST, A),
    ).toBeUndefined();
  });

  it('a stored body of another kind, a path word the server does not take, or a request without a valid price is never read', () => {
    const storage = deviceStorage();
    const entry = (action: string, body: Record<string, unknown>) => ({
      subjectId: REQUEST,
      ownerId: A,
      workOrderId: WORK_ORDER,
      action,
      idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
      correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
      body,
      createdAt: Date.now(),
    });
    for (const bad of [
      entry('confirm', { expected_version: 3, work_description: 'x' }),
      entry('path', { expected_version: 3, choice: 'resume' }),
      entry('path', { expected_version: 3 }),
      entry('request', { expected_version: 'x', work_description: 'x' }),
    ]) {
      storage.setItem(
        SCOPE_CHANGE_INTENTS_STORAGE_KEY,
        JSON.stringify({ version: 1, intents: [bad] }),
      );
      expect(createScopeChangeIntentStore(storage).get(REQUEST, A), bad.action).toBeUndefined();
    }
    // FIX-TECH-021 D-8: a request without a valid price is never read; a valid one exactly, nothing else
    for (const price of [undefined, 1, null]) {
      storage.setItem(
        SCOPE_CHANGE_INTENTS_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          intents: [entry('request', { expected_version: 3, work_description: 'x', price })],
        }),
      );
      expect(createScopeChangeIntentStore(storage).get(REQUEST, A), String(price)).toBeUndefined();
    }
    storage.setItem(
      SCOPE_CHANGE_INTENTS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        intents: [
          entry('request', { expected_version: 3, work_description: 'x', price: PRICE, y: 1 }),
        ],
      }),
    );
    expect(createScopeChangeIntentStore(storage).get(REQUEST, A)?.body).toEqual({
      expected_version: 3,
      work_description: 'x',
      price: PRICE,
    });
  });

  it('the scope-change store and the scope store are separate: neither reads or sends the other', () => {
    const storage = deviceStorage();
    createScopeIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'confirm',
      { expected_version: 2, work_description: 'Scope words', price: PRICE },
    );
    const changes = createScopeChangeIntentStore(storage, { generateId: ids() });
    expect(changes.get(REQUEST, A)).toBeUndefined();
    expect(changes.begin(REQUEST, A, WORK_ORDER, 'request', REQUEST_BODY).kind).toBe('intent');
    expect(createScopeIntentStore(storage).get(REQUEST, A)?.action).toBe('confirm');
    expect(storage.raw(SCOPE_INTENTS_STORAGE_KEY)).not.toContain('Clear the line');
  });

  it('OD-W5-12 option A: the sign-out clears every scope-change send of the device, through the session', () => {
    const storage = deviceStorage();
    createScopeChangeIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'request',
      REQUEST_BODY,
    );
    let cleanup: (() => void) | undefined;
    const unregister = clearScopeChangeIntentsOnSignOut(
      {
        onSignOut: (run: () => void) => {
          cleanup = run;
          return () => undefined;
        },
      },
      storage,
    );
    expect(typeof unregister).toBe('function');
    cleanup?.();
    expect(storage.raw(SCOPE_CHANGE_INTENTS_STORAGE_KEY)).toBeNull();
    createScopeChangeIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'request',
      REQUEST_BODY,
    );
    clearScopeChangeIntents(storage);
    expect(storage.raw(SCOPE_CHANGE_INTENTS_STORAGE_KEY)).toBeNull();
  });
});
