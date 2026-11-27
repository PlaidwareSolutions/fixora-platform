import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import type { FindingSettled } from './findings';
import {
  OFFLINE_QUEUE_STORAGE_KEY,
  type RecordFindingPayload,
  createOfflineQueue,
} from './offline-queue';
import {
  type ReplayResult,
  classifyReplay,
  createReplayer,
  settledOf,
  startReplayTriggers,
} from './offline-replay';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';
const T0 = Date.parse('2030-01-05T15:00:00.000Z');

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
const ids = () => {
  let n = 0;
  return () => `aaaaaaaa-aaaa-4aaa-8aaa-${String((n += 1)).padStart(12, '0')}`;
};
const PAYLOAD: RecordFindingPayload = {
  expected_version: 4,
  description: 'Corroded valve',
  observed_at: '2030-01-05T15:00:00.000Z',
  supersedes_finding_id: null,
};
const ok = <T>(data: T): ApiResult<T> => ({
  ok: true,
  status: 200,
  data,
  replayed: false,
  correlationId: 'c',
});
const failure = (status: number, code: string, details = {}): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'x',
    retryable: false,
    details,
    correlationId: 'ref-1',
  } satisfies ApiFailure,
});
const offline: ApiResult<never> = {
  ok: false,
  failure: { kind: 'network', correlationId: 'n' } as ApiFailure,
};
const memberships = (userId = A) => ok({ user_id: userId, memberships: [] });

/** An API that answers the memberships read and then each finding send from a script. */
function scripted(sends: ApiResult<unknown>[], userId = A) {
  const seen: { operation: string; input: Record<string, unknown> }[] = [];
  const queue = [...sends];
  return {
    seen,
    finds: () => seen.filter((s) => s.operation === 'recordTechnicianFinding'),
    api: {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        if (operation === 'getOrganizationMemberships') return Promise.resolve(memberships(userId));
        return Promise.resolve(queue.shift() ?? offline);
      },
    } as never,
  };
}
const signedIn = (status = 'signed_in') => ({
  withRenewal: <T>(run: () => Promise<T>) => run(),
  getState: () => ({ status }),
});
const fast = { sleep: () => Promise.resolve(), attempts: 1 };

function setup(sends: ApiResult<unknown>[], options: { userId?: string; status?: string } = {}) {
  const queue = createOfflineQueue(memoryStorage(), { now: () => T0, generateId: ids() });
  const api = scripted(sends, options.userId);
  const replayer = createReplayer({
    api: api.api,
    session: signedIn(options.status) as never,
    queue,
    command: fast,
  });
  return { queue, replayer, ...api };
}
const enqueue = (
  queue: ReturnType<typeof createOfflineQueue>,
  subjectId = REQUEST,
  ownerId = A,
) => {
  const made = queue.enqueue({
    type: 'service.record_finding',
    subjectId,
    ownerId,
    entityId: WORK_ORDER,
    payload: PAYLOAD,
  });
  if (made.kind !== 'queued') throw new Error('expected queued');
  return made.operation;
};

describe('the outcome classes (API section 15; plan section 3)', () => {
  it('maps every settled kind to exactly one class', () => {
    const table: [FindingSettled, string][] = [
      [{ kind: 'saved' }, 'COMMITTED'],
      [{ kind: 'changed' }, 'CONFLICT'],
      [{ kind: 'correction_stale' }, 'CONFLICT'],
      [{ kind: 'not_now' }, 'CONFLICT'],
      [{ kind: 'forbidden' }, 'REJECTED'],
      [{ kind: 'invalid', fields: [] }, 'REJECTED'],
      [{ kind: 'key_reused' }, 'REJECTED'],
      [{ kind: 'failed', state: 'unexpected', reference: 'r' }, 'REJECTED'],
      [{ kind: 'unconfirmed' }, 'RETRYABLE_FAILURE'],
      [{ kind: 'not_delivered' }, 'RETRYABLE_FAILURE'],
    ];
    for (const [settled, expected] of table)
      expect(classifyReplay(settled), settled.kind).toBe(expected);
  });
});

describe('AC-1: a queued operation replays exactly once, with its stored key and version', () => {
  it('sends the stored key, correlation id and EXACT body once; committed, it is removed and not sent again', async () => {
    const { queue, replayer, finds } = setup([ok({ work_order: { id: WORK_ORDER } })]);
    const op = enqueue(queue);
    const results = await replayer.replay();
    expect(results.map((r) => r.replay)).toEqual(['COMMITTED']);
    expect(finds()).toHaveLength(1);
    expect(finds()[0]?.input).toEqual({
      params: { workOrderId: WORK_ORDER },
      body: PAYLOAD,
      idempotencyKey: op.operation_id,
      correlationId: op.correlation_id,
    });
    expect(queue.hasAny()).toBe(false);
    await replayer.replay();
    expect(finds()).toHaveLength(1);
  });

  it('no definite answer: it stays queued and the next trigger sends the SAME key and version', async () => {
    const { queue, replayer, finds } = setup([offline, ok({ work_order: { id: WORK_ORDER } })]);
    const op = enqueue(queue);
    expect((await replayer.replay()).map((r) => r.replay)).toEqual(['RETRYABLE_FAILURE']);
    expect(queue.get(REQUEST, A)?.status).toBe('QUEUED');
    expect((await replayer.replay()).map((r) => r.replay)).toEqual(['COMMITTED']);
    const keys = finds().map((f) => f.input.idempotencyKey);
    expect(keys).toEqual([op.operation_id, op.operation_id]);
    expect(finds().map((f) => (f.input.body as RecordFindingPayload).expected_version)).toEqual([
      4, 4,
    ]);
  });

  it('a 503 (not taken) is retryable too and stops the round, keeping the order', async () => {
    const { queue, replayer, finds } = setup([failure(503, 'SERVICE_UNAVAILABLE')]);
    enqueue(queue);
    enqueue(queue, OTHER_REQUEST);
    const results = await replayer.replay();
    expect(results.map((r) => r.replay)).toEqual(['RETRYABLE_FAILURE']);
    expect(finds()).toHaveLength(1);
    expect(queue.list(A).map((o) => o.status)).toEqual(['QUEUED', 'QUEUED']);
  });

  it('single flight: two triggers at once send once', async () => {
    const { queue, replayer, finds } = setup([ok({ work_order: { id: WORK_ORDER } })]);
    enqueue(queue);
    await Promise.all([replayer.replay(), replayer.replay()]);
    expect(finds()).toHaveLength(1);
  });

  it('listeners hear each answered operation with its envelope', async () => {
    const { queue, replayer } = setup([ok({ work_order: { id: WORK_ORDER } })]);
    const op = enqueue(queue);
    const heard: ReplayResult[] = [];
    replayer.onResult((r) => heard.push(r));
    await replayer.replay();
    expect(heard).toEqual([
      {
        operationId: op.operation_id,
        subjectId: REQUEST,
        operation: op,
        replay: 'COMMITTED',
        settled: { kind: 'saved' },
      },
    ]);
  });
});

describe('an answer no screen has shown yet (the replay can finish before the screen opens)', () => {
  it('is taken once, only by its owner, and dropped by clear', async () => {
    const { queue, replayer } = setup([
      ok({ work_order: { id: WORK_ORDER } }),
      ok({ work_order: { id: WORK_ORDER } }),
    ]);
    enqueue(queue);
    await replayer.replay();
    expect(replayer.take(REQUEST, B)).toBeUndefined();
    enqueue(queue);
    await replayer.replay();
    expect(replayer.take(REQUEST.toUpperCase(), A)?.replay).toBe('COMMITTED');
    expect(replayer.take(REQUEST, A)).toBeUndefined();
    enqueue(queue, OTHER_REQUEST);
    replayer.clear();
    expect(replayer.take(OTHER_REQUEST, A)).toBeUndefined();
  });
});

describe('AC-3: a stale version is a conflict, kept with the draft, never resent', () => {
  it('409 VERSION_CONFLICT: CONFLICT, kept with the text, not sent again; never a new version', async () => {
    const { queue, replayer, finds } = setup([
      failure(409, 'VERSION_CONFLICT', { current_version: 6 }),
    ]);
    const op = enqueue(queue);
    expect((await replayer.replay()).map((r) => r.replay)).toEqual(['CONFLICT']);
    const kept = queue.get(REQUEST, A);
    expect(kept).toMatchObject({
      status: 'CONFLICT',
      reason: 'changed',
      payload: PAYLOAD,
      operation_id: op.operation_id,
    });
    expect(kept === undefined ? undefined : settledOf(kept)).toEqual({ kind: 'changed' });
    await replayer.replay();
    expect(finds()).toHaveLength(1);
  });

  it('403 (ended or suspended assignment): REJECTED, kept, not sent again', async () => {
    const { queue, replayer, finds } = setup([failure(403, 'FORBIDDEN')]);
    enqueue(queue);
    expect((await replayer.replay()).map((r) => r.replay)).toEqual(['REJECTED']);
    expect(queue.get(REQUEST, A)).toMatchObject({ status: 'REJECTED', reason: 'forbidden' });
    await replayer.replay();
    expect(finds()).toHaveLength(1);
  });
});

describe('the owner and the session decide what may be sent', () => {
  it('nothing is sent while the session is not signed in (not even the owner read)', async () => {
    const { queue, replayer, seen } = setup([], { status: 'session_expired' });
    enqueue(queue);
    expect(await replayer.replay()).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('an empty queue reads nothing at all', async () => {
    const { replayer, seen } = setup([]);
    expect(await replayer.replay()).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('another person signed in: the first person’s entry is deleted, never sent', async () => {
    const { queue, replayer, finds } = setup([], { userId: B });
    enqueue(queue);
    expect(await replayer.replay()).toEqual([]);
    expect(finds()).toEqual([]);
    expect(queue.hasAny()).toBe(false);
  });
});

describe('the triggers (D-7)', () => {
  it('the online event and a sign-in fire a replay; a stop removes them', () => {
    let fired = 0;
    const replayer = {
      replay: () => {
        fired += 1;
        return Promise.resolve([]);
      },
      onResult: () => () => undefined,
      take: () => undefined,
      clear: () => undefined,
    };
    let status = 'signed_out';
    let listener: ((s: { status: string }) => void) | undefined;
    const session = {
      getState: () => ({ status }),
      subscribe: (l: (s: { status: string }) => void) => {
        listener = l;
        return () => {
          listener = undefined;
        };
      },
    };
    const handlers = new Map<string, () => void>();
    const target = {
      addEventListener: (name: string, h: () => void) => handlers.set(name, h),
      removeEventListener: (name: string) => handlers.delete(name),
    };
    const stop = startReplayTriggers(replayer, session as never, target as never);
    expect(fired).toBe(0);
    handlers.get('online')?.();
    expect(fired).toBe(1);
    status = 'signed_in';
    listener?.({ status });
    expect(fired).toBe(2);
    listener?.({ status });
    expect(fired).toBe(2);
    stop();
    expect(handlers.size).toBe(0);
    expect(listener).toBeUndefined();
  });
});
