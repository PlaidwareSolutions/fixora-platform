import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createActionIntentStore } from './action-intents';
import { type TestDevice, testDevice, testIds } from './device.test-support';
import { createFindingIntentStore } from './finding-intents';
import { createOfflineQueue } from './offline-queue';
import { createReplayer } from './offline-replay';
import { createIntentStore } from './pending-intents';
import { createTaskIntentStore } from './task-intents';
import { type SyncStores, forgetUnconfirmed, unconfirmedOf } from './sync-center';

/**
 * FIX-TECH-017 section 10: the orders of events an outside check of the kept sends named, each as it
 * was told: what was forgotten is not sent, a button means what it shows, a read that failed removes
 * nothing, and one tab's change never takes another send with it.
 */
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const T0 = Date.parse('2030-01-05T15:00:00.000Z');
const BODY = {
  expected_version: 3,
  description: 'A worn valve.',
  observed_at: '2030-01-05T15:00:00.000Z',
  supersedes_finding_id: null,
};
const ids = testIds();
const options = { now: () => T0, generateId: ids };
const queued = (ownerId = A, subjectId = REQUEST, description = 'A worn valve.') => ({
  type: 'service.record_finding',
  subjectId,
  ownerId,
  entityId: WORK_ORDER,
  payload: { ...BODY, description },
});

/** The stores as one tab sees them: begin a send, read it as a loaded screen does, list, forget. */
const TAB = {
  offers: (storage: TestDevice) => {
    const store = createIntentStore(storage, options);
    return {
      begin: (who = A, at = REQUEST) => store.begin(at, who, 'accept')?.idempotencyKey,
      load: (who = A) => store.get(REQUEST, who)?.idempotencyKey,
      keys: (who = A) => store.list(who).map((i) => i.idempotencyKey),
      answered: (key: string, who = A) => {
        store.resolve(REQUEST, who, key);
      },
    };
  },
  visits: (storage: TestDevice) => {
    const store = createActionIntentStore(storage, options);
    return {
      begin: (who = A, at = REQUEST) => {
        const begun = store.begin(at, who, 'cancel', {});
        return begun.kind === 'intent' ? begun.intent.idempotencyKey : undefined;
      },
      load: (who = A) => store.get(REQUEST, who)?.idempotencyKey,
      keys: (who = A) => store.list(who).map((i) => i.idempotencyKey),
      answered: (key: string, who = A) => {
        store.resolve(REQUEST, who, key);
      },
    };
  },
  jobs: (storage: TestDevice) => {
    const store = createFindingIntentStore(storage, options);
    return {
      begin: (who = A, at = REQUEST) => {
        const begun = store.begin(at, who, WORK_ORDER, 'record', BODY);
        return begun.kind === 'intent' ? begun.intent.idempotencyKey : undefined;
      },
      load: (who = A) => store.get(REQUEST, who)?.idempotencyKey,
      keys: (who = A) => store.list(who).map((i) => i.idempotencyKey),
      answered: (key: string) => {
        store.resolve(REQUEST, key);
      },
    };
  },
};

/** An app over a device: the replayer with an API that records what it is sent. */
function replaying(storage: TestDevice) {
  const queue = createOfflineQueue(storage, options);
  const sent: { key: unknown; description: unknown }[] = [];
  const during: { ownerRead: (() => void) | undefined } = { ownerRead: undefined };
  const withRenewal = <T>(run: () => Promise<T>) => run();
  const api = {
    call: (operation: string, input: { idempotencyKey?: string; body?: typeof BODY }) => {
      if (operation === 'getOrganizationMemberships') {
        during.ownerRead?.();
        return Promise.resolve({ ok: true, status: 200, data: { user_id: A, memberships: [] } });
      }
      sent.push({ key: input.idempotencyKey, description: input.body?.description });
      return Promise.resolve({
        ok: false,
        failure: { kind: 'network', correlationId: 'n' },
      } as ApiResult<never>);
    },
  };
  const replayer = createReplayer({
    api: api as never,
    session: {
      withRenewal,
      getState: () => ({ status: 'signed_in' as const }),
      bind: () => ({ withRenewal, current: () => true }),
    },
    queue,
    command: { sleep: () => Promise.resolve() },
  });
  return { queue, replayer, sent, during };
}

describe('1: what was forgotten is not sent', () => {
  it('forgotten in the other tab, then the device cannot be read: the replay sends nothing', async () => {
    const storage = testDevice();
    const one = replaying(storage);
    const made = one.queue.enqueue(queued());
    if (made.kind !== 'queued') throw new Error('expected queued');
    expect(createOfflineQueue(storage, options).forget(made.operation.operation_id, A)).toBe(true);
    storage.state.unreadable = true;
    await one.replayer.replay();
    expect(one.sent).toEqual([]);
    storage.state.unreadable = false;
    await one.replayer.replay();
    expect(one.sent).toEqual([]);
  });
});

describe('2: Send now means the finding it shows', () => {
  it('replaced in the other tab while the person is read: the replacement is not sent by that tap', async () => {
    const storage = testDevice();
    const one = replaying(storage);
    const made = one.queue.enqueue(queued());
    if (made.kind !== 'queued') throw new Error('expected queued');
    const shown = made.operation.operation_id;
    const two = createOfflineQueue(storage, options);
    one.during.ownerRead = () => {
      two.forget(shown, A);
      two.enqueue(queued(A, REQUEST, 'The replacement'));
    };
    await (one.replayer.replay as (only?: readonly string[]) => Promise<unknown>)([shown]);
    expect(one.sent).toEqual([]);
    expect(two.list(A).map((op) => op.payload.description)).toEqual(['The replacement']);
  });
});

describe.each(Object.entries(TAB))('3 and 5, every store: %s', (_name, open) => {
  it('3: a screen whose first reads fail removes nothing of what is kept', () => {
    for (const failing of [1, 2, 3, 4]) {
      const storage = testDevice();
      const key = open(storage).begin() ?? '';
      const reloaded = open(storage);
      storage.state.failReads = failing;
      reloaded.load();
      storage.state.failReads = 0;
      expect(reloaded.load(), String(failing)).toBe(key);
    }
  });

  it('3: after a read that failed no second key is given', () => {
    const storage = testDevice();
    const key = open(storage).begin() ?? '';
    const reloaded = open(storage);
    storage.state.failReads = 1;
    expect([undefined, key]).toContain(reloaded.begin());
    storage.state.failReads = 0;
    expect(reloaded.keys()).toEqual([key]);
  });

  it('5: another person’s send stored in the very moment of a removal stays', () => {
    const storage = testDevice();
    const [one, two] = [open(storage), open(storage)];
    const mine = one.begin() ?? '';
    let theirs: string | undefined;
    storage.state.beforeWrite = () => {
      theirs = two.begin(B);
    };
    one.answered(mine);
    expect(theirs).toBeDefined();
    expect([open(storage).keys(), open(storage).keys(B)]).toEqual([[], [theirs]]);
  });

  it('5: and one stored in the very moment another one is stored', () => {
    const storage = testDevice();
    const [one, two] = [open(storage), open(storage)];
    let theirs: string | undefined;
    storage.state.beforeWrite = () => {
      theirs = two.begin(B);
    };
    const mine = one.begin(A, OTHER_REQUEST);
    expect([open(storage).keys(), open(storage).keys(B)]).toEqual([[mine], [theirs]]);
  });
});

describe('4: the offline queue after a read that failed', () => {
  it('shows the finding again, and keeps no second one for the same job', () => {
    const storage = testDevice();
    const made = createOfflineQueue(storage, options).enqueue(queued());
    if (made.kind !== 'queued') throw new Error('expected queued');
    const reloaded = createOfflineQueue(storage, options);
    expect(reloaded.list(A)).toHaveLength(1);
    storage.state.failReads = 1;
    reloaded.list(A);
    storage.state.failReads = 0;
    expect(reloaded.list(A)).toEqual([made.operation]);
    expect(reloaded.enqueue(queued()).kind).not.toBe('queued');
    expect(createOfflineQueue(storage, options).list(A)).toEqual([made.operation]);
  });

  it('5: a finding another person kept in the very moment of a removal stays', () => {
    const storage = testDevice();
    const [one, two] = [createOfflineQueue(storage, options), createOfflineQueue(storage, options)];
    const mine = one.enqueue(queued());
    if (mine.kind !== 'queued') throw new Error('expected queued');
    storage.state.beforeWrite = () => {
      two.enqueue(queued(B));
    };
    expect(one.forget(mine.operation.operation_id, A)).toBe(true);
    const after = createOfflineQueue(storage, options);
    expect([after.list(A).length, after.list(B).length]).toEqual([0, 1]);
  });
});

describe('6: Forget says done only when the device says so', () => {
  it.each(['jobs', 'visits'] as const)(
    '%s: the removal is refused and cannot be checked: it is still kept',
    (name) => {
      const storage = testDevice();
      const job = createFindingIntentStore(storage, options);
      const visit = createActionIntentStore(storage, options);
      const begun =
        name === 'jobs'
          ? job.begin(REQUEST, A, WORK_ORDER, 'record', BODY)
          : visit.begin(REQUEST, A, 'cancel', {});
      if (begun.kind !== 'intent') throw new Error('expected a send');
      const key = begun.intent.idempotencyKey;
      storage.state.beforeWrite = () => {
        storage.state.refusesWrites = true;
        storage.state.unreadable = true;
      };
      expect(name === 'jobs' ? job.forget(REQUEST, key) : visit.forget(REQUEST, A, key)).toBe(
        false,
      );
      storage.state.refusesWrites = false;
      storage.state.unreadable = false;
      const again = name === 'jobs' ? job.get(REQUEST, A) : visit.get(REQUEST, A);
      expect(again?.idempotencyKey).toBe(key);
    },
  );
});

describe('two people’s sends that carry the same key', () => {
  it('only the caller’s own is forgotten, and it is said to be forgotten', () => {
    const KEY = 'dddddddd-dddd-4ddd-8ddd-000000000004';
    const item = (ownerId: string) => ({
      subjectId: REQUEST,
      ownerId,
      workOrderId: WORK_ORDER,
      action: 'record',
      idempotencyKey: KEY,
      correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      body: {
        expected_version: 3,
        scope_version_id: WORK_ORDER,
        description: 'Cleaned the valve',
        completed_at: '2030-01-05T15:00:00.000Z',
      },
      createdAt: T0,
    });
    const storage = testDevice({
      'fixora.technician.task-intents.v1': JSON.stringify({
        version: 1,
        intents: [item(A), item(B)],
      }),
    });
    const none = createFindingIntentStore(testDevice(), options);
    const stores: SyncStores = {
      finding: none,
      scope: none,
      scopeChange: none,
      part: none,
      task: createTaskIntentStore(storage, options),
      action: createActionIntentStore(storage, options),
      offer: createIntentStore(storage, options),
    };
    const shared = unconfirmedOf(stores, A).items[0]?.key ?? '';
    expect(shared).toBe(`task:${KEY}`);
    expect(unconfirmedOf(stores, B).items.map((i) => i.key)).toEqual([shared]);
    expect(forgetUnconfirmed(stores, A, shared)).toBe('forgotten');
    expect(unconfirmedOf(stores, A).items).toEqual([]);
    expect(unconfirmedOf(stores, B).items.map((i) => i.key)).toEqual([shared]);
  });
});
