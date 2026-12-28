import { describe, expect, it } from 'vitest';

import {
  OFFLINE_OPERATION_TYPES,
  OFFLINE_QUEUE_STORAGE_KEY,
  type RecordFindingPayload,
  clearOfflineQueue,
  clearOfflineQueueOnSignOut,
  createOfflineQueue,
  deviceOfflineQueue,
  isQueueable,
} from './offline-queue';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';
const DAY = 24 * 60 * 60 * 1000;

/** One storage shared by "two tabs" (two queues over the same storage). */
const memoryStorage = (initial?: string) => {
  let value: string | null = initial ?? null;
  return {
    getItem: (key: string) => (key === OFFLINE_QUEUE_STORAGE_KEY ? value : null),
    setItem: (key: string, next: string) => {
      if (key === OFFLINE_QUEUE_STORAGE_KEY) value = next;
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
const PAYLOAD: RecordFindingPayload = {
  expected_version: 4,
  description: 'Corroded shut-off valve under the sink.\nSlow drip.',
  observed_at: '2030-01-05T15:00:00.000Z',
  supersedes_finding_id: null,
};
const T0 = Date.parse('2030-01-05T15:00:00.000Z');
const input = (over: Record<string, unknown> = {}) => ({
  type: 'service.record_finding',
  subjectId: REQUEST,
  ownerId: A,
  entityId: WORK_ORDER,
  payload: PAYLOAD,
  ...over,
});

describe('the allowlist (FIX-TECH-016 D-1, D-2; OD-W5-12 option A)', () => {
  it('holds exactly one operation type: the finding record', () => {
    expect(Object.keys(OFFLINE_OPERATION_TYPES)).toEqual(['service.record_finding']);
    expect(isQueueable('service.record_finding')).toBe(true);
    for (const type of [
      'service.accept_work_order',
      'service.confirm_scope',
      'service.start_work',
      'service.request_scope_change',
      'service.complete_work',
      'service.add_completion_evidence_metadata',
      'service.record_installed_part',
      'fulfillment.mark_arrived',
      'toString',
      '__proto__',
      '',
    ]) {
      expect(isQueueable(type), type).toBe(false);
    }
  });

  it('AC-2: a non-allowlisted operation is refused and NOTHING is written', () => {
    const storage = memoryStorage();
    const queue = createOfflineQueue(storage, { now: () => T0, generateId: ids() });
    for (const type of ['service.complete_work', 'service.confirm_scope', 'toString']) {
      expect(queue.enqueue(input({ type }))).toEqual({ kind: 'refused' });
    }
    expect(storage.raw()).toBeNull();
    expect(queue.hasAny()).toBe(false);
  });

  it('AC-2: a stored envelope of another type is dropped when read, never returned', () => {
    const storage = memoryStorage();
    const queue = createOfflineQueue(storage, { now: () => T0, generateId: ids() });
    const made = queue.enqueue(input());
    if (made.kind !== 'queued') throw new Error('expected queued');
    const forged = { ...made.operation, operation_type: 'service.complete_work' };
    storage.setItem(
      OFFLINE_QUEUE_STORAGE_KEY,
      JSON.stringify({ version: 1, operations: [forged] }),
    );
    expect(queue.list(A)).toEqual([]);
    // FIX-TECH-015 lead ruling: it is never returned or sent, but it still counts as pending work on
    // the device, so the update hold covers it (kind-agnostic `hasAny`, T-PH-8)
    expect(queue.hasAny()).toBe(true);
  });

  it('a malformed payload is refused: only the fields the route takes', () => {
    const queue = createOfflineQueue(memoryStorage(), { now: () => T0, generateId: ids() });
    expect(queue.enqueue(input({ payload: { ...PAYLOAD, observed_at: 'yesterday' } }))).toEqual({
      kind: 'refused',
    });
    expect(queue.enqueue(input({ payload: { ...PAYLOAD, expected_version: 1.5 } }))).toEqual({
      kind: 'refused',
    });
    expect(queue.enqueue(input({ ownerId: '' }))).toEqual({ kind: 'refused' });
  });
});

describe('the envelope (CES section 13; D-3)', () => {
  it('holds the operation id, type, version, entity, expected version, time and the EXACT body', () => {
    const storage = memoryStorage();
    const queue = createOfflineQueue(storage, { now: () => T0, generateId: ids() });
    const made = queue.enqueue(input());
    if (made.kind !== 'queued') throw new Error('expected queued');
    expect(made.operation).toEqual({
      operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
      operation_type: 'service.record_finding',
      operation_version: 1,
      entity_type: 'WorkOrder',
      entity_id: WORK_ORDER,
      expected_entity_version: 4,
      created_at: '2030-01-05T15:00:00.000Z',
      payload: PAYLOAD,
      subject_id: REQUEST,
      owner_id: A,
      correlation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
      status: 'QUEUED',
    });
    // written at once, before anything could be sent
    expect(JSON.parse(storage.raw() ?? '{}')).toEqual({ version: 1, operations: [made.operation] });
  });

  it('an entry whose expected version is not its payload version is unreadable', () => {
    const storage = memoryStorage();
    const queue = createOfflineQueue(storage, { now: () => T0, generateId: ids() });
    const made = queue.enqueue(input());
    if (made.kind !== 'queued') throw new Error('expected queued');
    const bent = { ...made.operation, expected_entity_version: 9 };
    storage.setItem(OFFLINE_QUEUE_STORAGE_KEY, JSON.stringify({ version: 1, operations: [bent] }));
    expect(queue.get(REQUEST, A)).toBeUndefined();
  });

  it('stores no link, photo, brief or address: only the listed fields', () => {
    const storage = memoryStorage();
    const queue = createOfflineQueue(storage, { now: () => T0, generateId: ids() });
    queue.enqueue(input({ payload: { ...PAYLOAD, upload_url: 'https://x', brief: 'y' } }));
    expect(storage.raw()).not.toMatch(/upload_url|https:|brief/);
  });
});

describe('AC-4: survives a reload, bound to its owner, cleared at sign-out', () => {
  it('a reload (a new queue over the same storage) finds the same envelope', () => {
    const storage = memoryStorage();
    const first = createOfflineQueue(storage, { now: () => T0, generateId: ids() });
    const made = first.enqueue(input());
    const second = createOfflineQueue(storage, { now: () => T0 + 1000 });
    expect(second.get(REQUEST, A)).toEqual(made.kind === 'queued' ? made.operation : undefined);
    expect(second.list(A)).toHaveLength(1);
  });

  it('MINOR-4: another person never sees it, and reading as them deletes nothing', () => {
    const storage = memoryStorage();
    const queue = createOfflineQueue(storage, { now: () => T0, generateId: ids() });
    const made = queue.enqueue(input());
    if (made.kind !== 'queued') throw new Error('expected queued');
    expect(queue.list(B)).toEqual([]);
    expect(queue.get(REQUEST, B)).toBeUndefined();
    expect(queue.get(REQUEST, A)).toEqual(made.operation);
    // B queueing for the same job keeps A's entry; each sees only their own
    const b = queue.enqueue(input({ ownerId: B }));
    expect(b.kind).toBe('queued');
    expect(queue.list(A)).toEqual([made.operation]);
    expect(queue.list(B)).toHaveLength(1);
  });

  it('M4: an envelope of another operation version or entity type is unreadable', () => {
    const storage = memoryStorage();
    const queue = createOfflineQueue(storage, { now: () => T0, generateId: ids() });
    const made = queue.enqueue(input());
    if (made.kind !== 'queued') throw new Error('expected queued');
    for (const bent of [
      { ...made.operation, operation_version: 2 },
      { ...made.operation, entity_type: 'Appointment' },
      { ...made.operation, status: 'CONFLICT' },
    ]) {
      storage.setItem(
        OFFLINE_QUEUE_STORAGE_KEY,
        JSON.stringify({ version: 1, operations: [bent] }),
      );
      expect(queue.get(REQUEST, A), JSON.stringify(bent)).toBeUndefined();
    }
  });

  it('every sign-out empties it, through the session’s own cleanups', () => {
    const storage = memoryStorage();
    const queue = createOfflineQueue(storage, { now: () => T0, generateId: ids() });
    queue.enqueue(input());
    const cleanups: (() => void)[] = [];
    clearOfflineQueueOnSignOut(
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
    clearOfflineQueue(storage);
    expect(queue.hasAny()).toBe(false);
  });

  it('review fix round: no silent time drop; a queued entry waits for an answer, a forget or a sign-out', () => {
    const storage = memoryStorage();
    let now = T0;
    const queue = createOfflineQueue(storage, { now: () => now, generateId: ids() });
    queue.enqueue(input());
    now = T0 + 365 * DAY;
    expect(queue.get(REQUEST, A)).toBeDefined();
  });

  it('M7, M12: with no storage, the sign-out clear empties the memory copy too', () => {
    const queue = deviceOfflineQueue();
    queue.enqueue(input({ subjectId: OTHER_REQUEST }));
    expect(queue.hasAny()).toBe(true);
    clearOfflineQueue(undefined);
    expect(queue.hasAny()).toBe(false);
    expect(queue.list(A)).toEqual([]);
  });
});

describe('one unresolved operation per job (D-5) and its answers', () => {
  it('a second tap on the same job is blocked by the queued one; another job is not', () => {
    const queue = createOfflineQueue(memoryStorage(), { now: () => T0, generateId: ids() });
    const first = queue.enqueue(input());
    if (first.kind !== 'queued') throw new Error('expected queued');
    expect(queue.enqueue(input({ payload: { ...PAYLOAD, description: 'Other' } }))).toEqual({
      kind: 'blocked',
      operation: first.operation,
    });
    expect(queue.enqueue(input({ subjectId: OTHER_REQUEST })).kind).toBe('queued');
    expect(queue.list(A)).toHaveLength(2);
  });

  it('MINOR-4: a second tab queueing for the same job is refused against storage; nothing is overwritten', () => {
    const storage = memoryStorage();
    const tab1 = createOfflineQueue(storage, { now: () => T0, generateId: ids() });
    const tab2 = createOfflineQueue(storage, {
      now: () => T0,
      generateId: () => 'bbbbbbbb-aaaa-4aaa-8aaa-000000000001',
    });
    const first = tab1.enqueue(input());
    if (first.kind !== 'queued') throw new Error('expected queued');
    const second = tab2.enqueue(input({ payload: { ...PAYLOAD, description: 'Tab two words' } }));
    expect(second).toEqual({ kind: 'blocked', operation: first.operation });
    expect(storage.raw()).not.toContain('Tab two words');
    expect(createOfflineQueue(storage).list(A)).toEqual([first.operation]);
  });

  it('remove drops only that key; subscribers hear every change', () => {
    const queue = createOfflineQueue(memoryStorage(), { now: () => T0, generateId: ids() });
    let heard = 0;
    queue.subscribe(() => {
      heard += 1;
    });
    const made = queue.enqueue(input());
    if (made.kind !== 'queued') throw new Error('expected queued');
    queue.remove('bbbbbbbb-aaaa-4aaa-8aaa-000000000001');
    expect(queue.hasAny()).toBe(true);
    queue.remove(made.operation.operation_id);
    expect(queue.hasAny()).toBe(false);
    expect(heard).toBe(2);
  });

  it('a device that refuses writes: what another tab sent or forgot does not come back from memory', () => {
    const storage = memoryStorage();
    let refuses = false;
    const full = {
      ...storage,
      setItem: (key: string, next: string) => {
        if (refuses) throw new Error('QuotaExceededError');
        storage.setItem(key, next);
      },
    };
    const generateId = ids();
    const one = createOfflineQueue(full, { now: () => T0, generateId });
    const two = createOfflineQueue(storage, { now: () => T0, generateId });
    const first = one.enqueue(input());
    refuses = true;
    const second = one.enqueue(input({ subjectId: OTHER_REQUEST }));
    if (first.kind !== 'queued' || second.kind !== 'queued') throw new Error('expected two');
    expect(one.list(A)).toHaveLength(2);
    two.remove(first.operation.operation_id);
    // the one the device never kept stays: it is nowhere else
    expect(one.list(A)).toEqual([second.operation]);
    expect(one.hasAny()).toBe(true);
  });

  it('forget: true only once the device keeps it no more; a refused removal changes nothing', () => {
    const storage = memoryStorage();
    const device = { refuses: false, unreadable: false };
    const guarded = {
      ...storage,
      getItem: (key: string) => {
        if (device.unreadable) throw new Error('SecurityError');
        return storage.getItem(key);
      },
      setItem: (key: string, next: string) => {
        if (device.refuses) throw new Error('QuotaExceededError');
        storage.setItem(key, next);
      },
    };
    const generateId = ids();
    const queue = createOfflineQueue(guarded, { now: () => T0, generateId });
    const first = queue.enqueue(input());
    if (first.kind !== 'queued') throw new Error('expected queued');
    let heard = 0;
    queue.subscribe(() => {
      heard += 1;
    });
    device.refuses = true;
    expect(queue.forget(first.operation.operation_id)).toBe(false);
    expect([heard, queue.list(A)]).toEqual([0, [first.operation]]);
    // one this device never kept is only here, so it can always be forgotten
    const second = queue.enqueue(input({ subjectId: OTHER_REQUEST }));
    if (second.kind !== 'queued') throw new Error('expected queued');
    expect(queue.forget(second.operation.operation_id)).toBe(true);
    expect(queue.list(A)).toEqual([first.operation]);
    // a storage that cannot be read may still hold it
    device.refuses = false;
    device.unreadable = true;
    expect(queue.forget(first.operation.operation_id)).toBe(false);
    device.unreadable = false;
    expect(queue.forget(first.operation.operation_id)).toBe(true);
    expect(queue.list(A)).toEqual([]);
    expect(createOfflineQueue(storage).list(A)).toEqual([]);
    // already gone: nothing is kept
    expect(queue.forget(first.operation.operation_id)).toBe(true);
  });

  it('with no storage the queue lives in memory and still keeps its rules', () => {
    const queue = createOfflineQueue(undefined, { now: () => T0, generateId: ids() });
    expect(queue.enqueue(input()).kind).toBe('queued');
    expect(queue.enqueue(input()).kind).toBe('blocked');
    expect(queue.list(B)).toEqual([]);
    expect(queue.list(A)).toHaveLength(1);
  });
});
