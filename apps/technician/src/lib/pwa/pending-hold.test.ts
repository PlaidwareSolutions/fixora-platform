import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { OFFLINE_QUEUE_STORAGE_KEY, createOfflineQueue } from '../offline-queue';
import { createReplayer } from '../offline-replay';
import { createAppReplayGate, createReplayGate } from './replay-gate';
import { connectPendingHold } from './start';
import { createUpdateController, updateNoticeFor } from './update-controller';

/**
 * FIX-TECH-015 D6 `pending` (review M1, M6, m3): what holds a waiting build, composed as the app
 * composes it, over the real queue, replayer, gate and update controller.
 */

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const A = '44444444-4444-4444-8444-444444444444';

const memoryStorage = () => {
  let value: string | null = null;
  return {
    getItem: (key: string) => (key === OFFLINE_QUEUE_STORAGE_KEY ? value : null),
    setItem: (_key: string, next: string) => {
      value = next;
    },
    removeItem: () => {
      value = null;
    },
  };
};
const conflict: ApiResult<never> = {
  ok: false,
  failure: {
    kind: 'api',
    status: 409,
    code: 'VERSION_CONFLICT',
    message: 'x',
    retryable: false,
    details: { current_version: 6 },
    correlationId: 'r',
  },
};
const refused: ApiResult<never> = {
  ok: false,
  failure: {
    kind: 'api',
    status: 403,
    code: 'FORBIDDEN',
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'r',
  },
};
const saved = {
  ok: true,
  status: 200,
  data: { work_order: { id: WORK_ORDER } },
  replayed: false,
  correlationId: 'c',
} as ApiResult<unknown>;

function world(sends: ApiResult<unknown>[], options: { mayContinue?: () => boolean } = {}) {
  let n = 0;
  const queue = createOfflineQueue(memoryStorage(), {
    generateId: () => `aaaaaaaa-aaaa-4aaa-8aaa-${String((n += 1)).padStart(12, '0')}`,
  });
  const answers = [...sends];
  let release: (() => void) | undefined;
  const gated = { hold: false };
  const finds: string[] = [];
  const api = {
    call: async (operation: string, input: { idempotencyKey?: string }) => {
      if (operation === 'getOrganizationMemberships') {
        return { ok: true, status: 200, data: { user_id: A, memberships: [] }, replayed: false };
      }
      finds.push(input.idempotencyKey ?? '');
      if (gated.hold) await new Promise<void>((resolve) => (release = resolve));
      return answers.shift() ?? conflict;
    },
  } as never;
  const session = {
    withRenewal: <T>(run: () => Promise<T>) => run(),
    getState: () => ({ status: 'signed_in', epoch: 1 }),
    bind: () => ({ withRenewal: <T>(run: () => Promise<T>) => run(), current: () => true }),
  } as never;
  const replayer = createReplayer({
    api,
    session,
    queue,
    command: { sleep: () => Promise.resolve(), attempts: 1 },
    ...(options.mayContinue === undefined ? {} : { mayContinue: options.mayContinue }),
  });
  const updates = createUpdateController({ report: () => undefined });
  const gate = createReplayGate({ replayer, isStale: () => false, report: () => undefined });
  connectPendingHold(updates, queue, gate);
  const enqueue = (subjectId = REQUEST) =>
    queue.enqueue({
      type: 'service.record_finding',
      subjectId,
      ownerId: A,
      entityId: WORK_ORDER,
      payload: {
        expected_version: 4,
        description: 'Corroded valve',
        observed_at: '2030-01-05T15:00:00.000Z',
        supersedes_finding_id: null,
      },
    });
  return { queue, replayer, gate, updates, enqueue, finds, gated, release: () => release?.() };
}

describe('the pending hold', () => {
  it('holds while a replay is in flight even when the queue is already empty (T-PH-1, review M6)', async () => {
    const w = world([saved]);
    w.enqueue();
    w.gated.hold = true;
    const running = w.gate.replayer.replay();
    // let the round reach the send
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(w.finds).toHaveLength(1);
    // the entry is still stored until the answer; take it away to isolate the in-flight half
    w.queue.remove(w.queue.list(A)[0]?.operation_id ?? '');
    expect(w.queue.hasAny()).toBe(false);
    expect(w.gate.inFlight()).toBe(true);
    expect(w.updates.getSnapshot().pending).toBe(true);
    w.release();
    await running;
    expect(w.updates.getSnapshot().pending).toBe(false);
  });

  it('a conflict leaves the words in memory only: the update stays held, with no button, until the screen takes them (T-PH-2, review M1)', async () => {
    const w = world([conflict]);
    w.enqueue();
    expect(w.updates.getSnapshot().pending).toBe(true);
    await w.gate.replayer.replay();
    // the device keeps nothing of it, but this tab's memory holds the words
    expect(w.queue.hasAny()).toBe(false);
    expect(w.replayer.holdsWords()).toBe(true);
    expect(w.updates.getSnapshot().pending).toBe(true);
    expect(updateNoticeFor({ ...w.updates.getSnapshot(), status: 'ready' })).toBe('ready_pending');
    // the findings screen takes the words back into its form (a critical page from then on)
    const taken = w.gate.replayer.take(REQUEST, A);
    expect(taken?.replay).toBe('CONFLICT');
    // FIX-TECH-017 (merge line 1): the Sync Center's log still keeps the words, so the hold stays
    expect(w.replayer.holdsWords()).toBe(true);
    expect(w.updates.getSnapshot().pending).toBe(true);
    // removed there, nothing of them is left in memory
    w.gate.replayer.dismiss(taken?.operationId ?? '');
    expect(w.replayer.holdsWords()).toBe(false);
    expect(w.updates.getSnapshot().pending).toBe(false);
  });

  it('a refusal (403) also leaves words in memory only: held until the screen takes them (T-PH-2b, second review m-a)', async () => {
    const w = world([refused]);
    w.enqueue();
    await w.gate.replayer.replay();
    expect(w.queue.hasAny()).toBe(false);
    expect(w.replayer.holdsWords()).toBe(true);
    expect(w.updates.getSnapshot()).toMatchObject({ pending: true, wordsHeld: true });
    const taken = w.gate.replayer.take(REQUEST, A);
    expect(taken?.replay).toBe('REJECTED');
    expect(w.updates.getSnapshot()).toMatchObject({ pending: true, wordsHeld: true });
    w.gate.replayer.dismiss(taken?.operationId ?? '');
    expect(w.updates.getSnapshot()).toMatchObject({ pending: false, wordsHeld: false });
  });

  it('the app wiring stops a running round once this page’s build is replaced, and sends nothing in a new one (T-PH-5, second review m-b)', async () => {
    let n = 0;
    const queue = createOfflineQueue(memoryStorage(), {
      generateId: () => `cccccccc-cccc-4ccc-8ccc-${String((n += 1)).padStart(12, '0')}`,
    });
    let release: (() => void) | undefined;
    const finds: string[] = [];
    const api = {
      call: async (operation: string, input: { idempotencyKey?: string }) => {
        if (operation === 'getOrganizationMemberships') {
          return { ok: true, status: 200, data: { user_id: A, memberships: [] }, replayed: false };
        }
        finds.push(input.idempotencyKey ?? '');
        await new Promise<void>((resolve) => (release = resolve));
        return saved;
      },
    } as never;
    const session = {
      withRenewal: <T>(run: () => Promise<T>) => run(),
      getState: () => ({ status: 'signed_in', epoch: 1 }),
      bind: () => ({ withRenewal: <T>(run: () => Promise<T>) => run(), current: () => true }),
    } as never;
    const snapshot = { stale: false };
    const gate = createAppReplayGate({
      replayer: { api, session, queue, command: { sleep: () => Promise.resolve(), attempts: 1 } },
      updates: { getSnapshot: () => snapshot },
      report: () => undefined,
    });
    for (const subjectId of [REQUEST, '88888888-8888-4888-8888-888888888888']) {
      queue.enqueue({
        type: 'service.record_finding',
        subjectId,
        ownerId: A,
        entityId: WORK_ORDER,
        payload: {
          expected_version: 4,
          description: 'Corroded valve',
          observed_at: '2030-01-05T15:00:00.000Z',
          supersedes_finding_id: null,
        },
      });
    }
    const running = gate.replayer.replay();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(finds).toHaveLength(1);
    snapshot.stale = true;
    release?.();
    await running;
    expect(finds).toHaveLength(1);
    expect(await gate.replayer.replay()).toEqual([]);
    expect(finds).toHaveLength(1);
    expect(queue.list(A)).toHaveLength(1);
  });

  for (const [label, answer, replay] of [
    ['a conflict (409)', conflict, 'CONFLICT'],
    ['a refusal (403)', refused, 'REJECTED'],
  ] as const) {
    it(`${label} removed in the Sync Center BEFORE the job's screen took it: released at once, and the removed words are not handed back (T-PH-6, third review MAJOR-1)`, async () => {
      const w = world([answer]);
      w.enqueue();
      await w.gate.replayer.replay();
      expect(w.updates.getSnapshot()).toMatchObject({ pending: true, wordsHeld: true });
      const [logged] = w.gate.replayer.answers();
      expect(logged?.replay).toBe(replay);
      w.gate.replayer.dismiss(logged?.operationId ?? '');
      expect(w.replayer.holdsWords()).toBe(false);
      expect(w.updates.getSnapshot()).toMatchObject({ pending: false, wordsHeld: false });
      // the findings screen opened later gets nothing back: the person removed those words
      expect(w.gate.replayer.take(REQUEST, A)).toBeUndefined();
    });
  }

  it('removing an OLDER answer of a job keeps the newer one of the same job, and it is still handed back (T-PH-7, narrow review 3)', async () => {
    const w = world([conflict, conflict]);
    w.enqueue();
    await w.gate.replayer.replay();
    const [older] = w.gate.replayer.answers();
    // the person writes again on the same job; it is queued and also answered with a conflict
    w.enqueue();
    await w.gate.replayer.replay();
    const newer = w.gate.replayer.answers().find((a) => a.operationId !== older?.operationId);
    expect(newer).toBeDefined();
    w.gate.replayer.dismiss(older?.operationId ?? '');
    expect(w.replayer.holdsWords()).toBe(true);
    expect(w.gate.replayer.take(REQUEST, A)?.operationId).toBe(newer?.operationId);
  });

  it('the hold covers ANY queued entry by construction, a kind this build cannot read included (T-PH-8, lead ruling)', () => {
    // a newer build (FIX-TECH-016 Part 3) stores an evidence-metadata envelope in the same queue
    let stored: string | null = null;
    const storage = {
      getItem: () => stored,
      setItem: (_key: string, value: string) => {
        stored = value;
      },
      removeItem: () => {
        stored = null;
      },
    };
    const queue = createOfflineQueue(storage);
    const updates = createUpdateController({ report: () => undefined });
    const gate = createReplayGate({
      replayer: { holdsWords: () => false } as never,
      isStale: () => false,
      report: () => undefined,
    });
    connectPendingHold(updates, queue, gate);
    expect(updates.getSnapshot().pending).toBe(false);
    stored = JSON.stringify({
      version: 1,
      operations: [{ operation_type: 'service.add_completion_evidence_metadata', owner_id: A }],
    });
    // this build cannot read it (never listed, never sent), but it is pending work on the device
    expect(queue.list(A)).toEqual([]);
    expect(queue.hasAny()).toBe(true);
    (queue as unknown as { notify: () => void }).notify();
    expect(updates.getSnapshot().pending).toBe(true);
    expect(updateNoticeFor({ ...updates.getSnapshot(), status: 'ready' })).toBe('ready_pending');
    expect(updates.apply()).toBe(false);
    // an unparsable record counts too; an empty queue does not
    stored = '{not json';
    expect(queue.hasAny()).toBe(true);
    stored = JSON.stringify({ version: 1, operations: [] });
    expect(queue.hasAny()).toBe(false);
  });

  it('a commit leaves no words: nothing is held after it (T-PH-3)', async () => {
    const w = world([saved]);
    w.enqueue();
    await w.gate.replayer.replay();
    expect(w.replayer.holdsWords()).toBe(false);
    expect(w.updates.getSnapshot().pending).toBe(false);
  });

  it('a round stops before its next send once mayContinue says no (T-PH-4, review m3)', async () => {
    let stale = false;
    const w = world([saved, saved], {
      mayContinue: () => !stale,
    });
    w.enqueue(REQUEST);
    w.enqueue('88888888-8888-4888-8888-888888888888');
    w.gated.hold = true;
    const running = w.replayer.replay();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(w.finds).toHaveLength(1);
    stale = true;
    w.gated.hold = false;
    w.release();
    await running;
    expect(w.finds).toHaveLength(1);
    expect(w.queue.hasAny()).toBe(true);
  });
});
