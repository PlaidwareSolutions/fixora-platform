import { describe, expect, it } from 'vitest';

import { JOB_INTENT_MAX_AGE_MS } from './job-intents';
import { PART_INTENTS_STORAGE_KEY, createPartIntentStore } from './part-intents';
import {
  TASK_INTENTS_STORAGE_KEY,
  type TaskBody,
  type TaskIntent,
  clearTaskIntents,
  clearTaskIntentsOnSignOut,
  createTaskIntentStore,
} from './task-intents';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const V1 = '33333333-3333-4333-8333-333333333333';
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
const BODY: TaskBody = {
  expected_version: 6,
  scope_version_id: V1,
  description: 'Cleared the trap',
  completed_at: '2030-01-05T15:00:00.000Z',
};

describe('the task intent store (D-6): one persisted key and exact body per job, owner-bound', () => {
  it('writes the intent before any send; a second tab and a reload see the same key and body', () => {
    const storage = deviceStorage();
    const begun = createTaskIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    expect(begun.kind).toBe('intent');
    const intent = (begun as { intent: TaskIntent }).intent;
    expect(JSON.parse(storage.raw(TASK_INTENTS_STORAGE_KEY) ?? '')).toEqual({
      version: 1,
      intents: [intent],
    });
    expect(createTaskIntentStore(storage).get(REQUEST, A)).toEqual(intent);
  });

  it('a different task of the same job is blocked while one is unresolved; another job is not', () => {
    const store = createTaskIntentStore(deviceStorage(), { generateId: ids() });
    store.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    expect(
      store.begin(REQUEST, A, WORK_ORDER, 'record', { ...BODY, description: 'Other' }).kind,
    ).toBe('blocked');
    expect(store.begin(OTHER_REQUEST, A, WORK_ORDER, 'record', BODY).kind).toBe('intent');
  });

  it("another person never sees or sends an earlier person's words; theirs are deleted", () => {
    const storage = deviceStorage();
    createTaskIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    expect(createTaskIntentStore(storage).get(REQUEST, B)).toBeUndefined();
    expect(storage.raw(TASK_INTENTS_STORAGE_KEY)).not.toContain('Cleared');
  });

  it('resolve removes only the send whose key was answered; the 30-day bound drops an old one', () => {
    let now = 1_000_000;
    const storage = deviceStorage();
    const store = createTaskIntentStore(storage, { now: () => now, generateId: ids() });
    const intent = (store.begin(REQUEST, A, WORK_ORDER, 'record', BODY) as { intent: TaskIntent })
      .intent;
    store.resolve(REQUEST, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    expect(store.get(REQUEST, A)).toEqual(intent);
    store.resolve(REQUEST, intent.idempotencyKey);
    expect(store.get(REQUEST, A)).toBeUndefined();
    store.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    now += JOB_INTENT_MAX_AGE_MS + 1;
    expect(createTaskIntentStore(storage, { now: () => now }).get(REQUEST, A)).toBeUndefined();
  });

  it('a stored body of another kind, a bad scope version or version, or a money field is never read or sent', () => {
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
      entry('confirm', { ...BODY }),
      entry('record', { ...BODY, scope_version_id: 'x' }),
      entry('record', { ...BODY, scope_version_id: null }),
      entry('record', { ...BODY, description: 7 }),
      entry('record', { ...BODY, completed_at: 1 }),
      entry('record', { ...BODY, expected_version: 'x' }),
    ]) {
      storage.setItem(TASK_INTENTS_STORAGE_KEY, JSON.stringify({ version: 1, intents: [bad] }));
      expect(
        createTaskIntentStore(storage).get(REQUEST, A),
        JSON.stringify(bad.body),
      ).toBeUndefined();
    }
    storage.setItem(
      TASK_INTENTS_STORAGE_KEY,
      JSON.stringify({ version: 1, intents: [entry('record', { ...BODY, price: 1 })] }),
    );
    expect(createTaskIntentStore(storage).get(REQUEST, A)?.body).toEqual(BODY);
  });

  it('the task store and the part store are separate: neither reads or sends the other', () => {
    const storage = deviceStorage();
    createPartIntentStore(storage, { generateId: ids() }).begin(REQUEST, A, WORK_ORDER, 'record', {
      expected_version: 2,
      description: 'P-trap',
      quantity: 1,
      installed_at: '2030-01-05T15:00:00.000Z',
      manufacturer: null,
      model_number: null,
      serial_number: null,
      supersedes_installed_part_id: null,
      equipment_id: null,
    });
    const tasks = createTaskIntentStore(storage, { generateId: ids() });
    expect(tasks.get(REQUEST, A)).toBeUndefined();
    expect(tasks.begin(REQUEST, A, WORK_ORDER, 'record', BODY).kind).toBe('intent');
    expect(storage.raw(PART_INTENTS_STORAGE_KEY)).not.toContain('Cleared');
  });

  it('OD-W5-12 option A: the sign-out clears every task send of the device, through the session', () => {
    const storage = deviceStorage();
    createTaskIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    let cleanup: (() => void) | undefined;
    clearTaskIntentsOnSignOut(
      {
        onSignOut: (run: () => void) => {
          cleanup = run;
          return () => undefined;
        },
      },
      storage,
    );
    cleanup?.();
    expect(storage.raw(TASK_INTENTS_STORAGE_KEY)).toBeNull();
    createTaskIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    clearTaskIntents(storage);
    expect(storage.raw(TASK_INTENTS_STORAGE_KEY)).toBeNull();
  });
});
