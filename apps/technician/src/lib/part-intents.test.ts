import { describe, expect, it } from 'vitest';

import { FINDING_INTENTS_STORAGE_KEY, createFindingIntentStore } from './finding-intents';
import { JOB_INTENT_MAX_AGE_MS } from './job-intents';
import {
  PART_INTENTS_STORAGE_KEY,
  type PartBody,
  type PartIntent,
  clearPartIntents,
  clearPartIntentsOnSignOut,
  createPartIntentStore,
} from './part-intents';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const P1 = '11111111-1111-4111-8111-111111111111';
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
const BODY: PartBody = {
  expected_version: 6,
  description: 'P-trap, 1.5 inch',
  quantity: 2,
  installed_at: '2030-01-05T15:00:00.000Z',
  manufacturer: 'Acme',
  model_number: null,
  serial_number: 'SN-1',
  supersedes_installed_part_id: null,
  equipment_id: null,
};
const E1 = 'eeeeeeee-1111-4111-8111-111111111111';

describe('the part intent store (D-6): one persisted key and exact body per job, owner-bound', () => {
  it('writes the intent before any send; a second tab and a reload see the same key and body', () => {
    const storage = deviceStorage();
    const tab1 = createPartIntentStore(storage, { generateId: ids() });
    const begun = tab1.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    expect(begun.kind).toBe('intent');
    const intent = (begun as { intent: PartIntent }).intent;
    expect(JSON.parse(storage.raw(PART_INTENTS_STORAGE_KEY) ?? '')).toEqual({
      version: 1,
      intents: [intent],
    });
    const tab2 = createPartIntentStore(storage, { generateId: ids() });
    expect(tab2.get(REQUEST, A)).toEqual(intent);
    // the same stored body (another tab, a reload) begins the same intent with the same key; a
    // double tap on the screen is held by its in-flight guard (installed_at is fresh per tap)
    expect(tab2.begin(REQUEST, A, WORK_ORDER, 'record', BODY)).toEqual({ kind: 'intent', intent });
  });

  it('a different part of the same job is blocked while one is unresolved; another job is not', () => {
    const store = createPartIntentStore(deviceStorage(), { generateId: ids() });
    store.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    expect(store.begin(REQUEST, A, WORK_ORDER, 'record', { ...BODY, quantity: 3 }).kind).toBe(
      'blocked',
    );
    expect(store.begin(OTHER_REQUEST, A, WORK_ORDER, 'record', BODY).kind).toBe('intent');
  });

  it("another person never sees or sends an earlier person's words; theirs are deleted", () => {
    const storage = deviceStorage();
    createPartIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    expect(createPartIntentStore(storage).get(REQUEST, B)).toBeUndefined();
    expect(storage.raw(PART_INTENTS_STORAGE_KEY)).not.toContain('P-trap');
  });

  it('resolve removes only the send whose key was answered; the 30-day bound drops an old one', () => {
    let now = 1_000_000;
    const storage = deviceStorage();
    const store = createPartIntentStore(storage, { now: () => now, generateId: ids() });
    const intent = (store.begin(REQUEST, A, WORK_ORDER, 'record', BODY) as { intent: PartIntent })
      .intent;
    store.resolve(REQUEST, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    expect(store.get(REQUEST, A)).toEqual(intent);
    store.resolve(REQUEST, intent.idempotencyKey);
    expect(store.get(REQUEST, A)).toBeUndefined();
    store.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    now += JOB_INTENT_MAX_AGE_MS + 1;
    expect(createPartIntentStore(storage, { now: () => now }).get(REQUEST, A)).toBeUndefined();
  });

  it('a stored body of another kind, a bad quantity or id, or a money field is never read or sent', () => {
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
      entry('record', { ...BODY, quantity: 0 }),
      entry('record', { ...BODY, quantity: '2' }),
      entry('record', { ...BODY, manufacturer: 7 }),
      entry('record', { ...BODY, supersedes_installed_part_id: 'x' }),
      entry('record', { ...BODY, expected_version: 'x' }),
    ]) {
      storage.setItem(PART_INTENTS_STORAGE_KEY, JSON.stringify({ version: 1, intents: [bad] }));
      expect(
        createPartIntentStore(storage).get(REQUEST, A),
        JSON.stringify(bad.body),
      ).toBeUndefined();
    }
    storage.setItem(
      PART_INTENTS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        intents: [entry('record', { ...BODY, supersedes_installed_part_id: P1, price: 1 })],
      }),
    );
    expect(createPartIntentStore(storage).get(REQUEST, A)?.body).toEqual({
      ...BODY,
      supersedes_installed_part_id: P1,
    });
  });

  it('U-7 FIX-SVC-008 Part B D-6: an entry stored before Part B (no equipment_id) reads as none; an id is kept; any other value drops the entry; another choice while unresolved is blocked', () => {
    const storage = deviceStorage();
    const entry = (body: Record<string, unknown>) => ({
      subjectId: REQUEST,
      ownerId: A,
      workOrderId: WORK_ORDER,
      action: 'record',
      idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
      correlationId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
      body,
      createdAt: Date.now(),
    });
    const write = (body: Record<string, unknown>) => {
      storage.setItem(
        PART_INTENTS_STORAGE_KEY,
        JSON.stringify({ version: 1, intents: [entry(body)] }),
      );
    };
    const before: Record<string, unknown> = { ...BODY };
    delete before.equipment_id;
    expect(Object.keys(before)).not.toContain('equipment_id');
    write(before);
    expect(createPartIntentStore(storage).get(REQUEST, A)?.body).toEqual({
      ...BODY,
      equipment_id: null,
    });
    write({ ...BODY, equipment_id: E1 });
    expect(createPartIntentStore(storage).get(REQUEST, A)?.body.equipment_id).toBe(E1);
    for (const bad of ['x', 7, '', {}, E1.slice(1)]) {
      write({ ...BODY, equipment_id: bad });
      expect(createPartIntentStore(storage).get(REQUEST, A), JSON.stringify(bad)).toBeUndefined();
    }
    // the choice is part of the stored body: another choice while a send is unresolved is blocked
    const store = createPartIntentStore(deviceStorage(), { generateId: ids() });
    store.begin(REQUEST, A, WORK_ORDER, 'record', { ...BODY, equipment_id: E1 });
    expect(store.begin(REQUEST, A, WORK_ORDER, 'record', BODY).kind).toBe('blocked');
    expect(store.begin(REQUEST, A, WORK_ORDER, 'record', { ...BODY, equipment_id: E1 }).kind).toBe(
      'intent',
    );
  });

  it('the part store and the finding store are separate: neither reads or sends the other', () => {
    const storage = deviceStorage();
    createFindingIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      {
        expected_version: 2,
        description: 'Corroded valve',
        observed_at: '2030-01-05T15:00:00.000Z',
        supersedes_finding_id: null,
      },
    );
    const parts = createPartIntentStore(storage, { generateId: ids() });
    expect(parts.get(REQUEST, A)).toBeUndefined();
    expect(parts.begin(REQUEST, A, WORK_ORDER, 'record', BODY).kind).toBe('intent');
    expect(storage.raw(FINDING_INTENTS_STORAGE_KEY)).not.toContain('P-trap');
  });

  it('OD-W5-12 option A: the sign-out clears every part send of the device, through the session', () => {
    const storage = deviceStorage();
    createPartIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    let cleanup: (() => void) | undefined;
    clearPartIntentsOnSignOut(
      {
        onSignOut: (run: () => void) => {
          cleanup = run;
          return () => undefined;
        },
      },
      storage,
    );
    cleanup?.();
    expect(storage.raw(PART_INTENTS_STORAGE_KEY)).toBeNull();
    createPartIntentStore(storage, { generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    clearPartIntents(storage);
    expect(storage.raw(PART_INTENTS_STORAGE_KEY)).toBeNull();
  });
});
