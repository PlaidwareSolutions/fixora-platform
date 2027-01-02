import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import type { FindingSettled } from './findings';
import { type RecordFindingPayload, createOfflineQueue } from './offline-queue';
import {
  type ReplayResult,
  classifyReplay,
  createReplayer,
  startReplayTriggers,
} from './offline-replay';
import { testDevice } from './device.test-support';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';
const T0 = Date.parse('2030-01-05T15:00:00.000Z');

const memoryStorage = testDevice;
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

/** A session whose state the test changes (sign-out, another person: review MINOR-3). */
function controllable(status = 'signed_in') {
  const state: { status: string; epoch?: number } = { status };
  const withRenewal = <T>(run: () => Promise<T>) => run();
  return {
    state,
    session: {
      withRenewal,
      getState: () => ({ ...state }),
      /**
       * G-CMD-RETRY-PERSON-1: a stand-in for the controller's generation: once the test has signed
       * out or moved the epoch, the binding stays stale (the real controller is used in
       * `send-person-bound.test.ts`)
       */
      bind: () => {
        const at = state.epoch ?? 0;
        let stale = false;
        return {
          withRenewal,
          current: () => {
            if (state.status === 'signed_out' || (state.epoch ?? 0) !== at) stale = true;
            return !stale;
          },
        };
      },
    },
  };
}

/** An API that answers the memberships read and then each finding send from a script. */
function scripted(
  sends: ApiResult<unknown>[],
  userId = A,
  options: {
    membershipsFail?: boolean;
    membershipsAnswer?: ApiResult<unknown>;
    onFind?: () => void;
  } = {},
) {
  const seen: { operation: string; input: Record<string, unknown> }[] = [];
  const queue = [...sends];
  return {
    seen,
    finds: () => seen.filter((s) => s.operation === 'recordTechnicianFinding'),
    api: {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        if (operation === 'getOrganizationMemberships') {
          return Promise.resolve(
            options.membershipsFail === true
              ? failure(503, 'SERVICE_UNAVAILABLE')
              : (options.membershipsAnswer ?? memberships(userId)),
          );
        }
        options.onFind?.();
        return Promise.resolve(queue.shift() ?? offline);
      },
    } as never,
  };
}
const fast = { sleep: () => Promise.resolve(), attempts: 1 };

function setup(
  sends: ApiResult<unknown>[],
  options: {
    userId?: string;
    status?: string;
    membershipsFail?: boolean;
    membershipsAnswer?: ApiResult<unknown>;
    attempts?: number;
    onFind?: (state: { status: string; epoch?: number }) => void;
    now?: () => number;
  } = {},
) {
  const queue = createOfflineQueue(memoryStorage(), {
    now: options.now ?? (() => T0),
    generateId: ids(),
  });
  const control = controllable(options.status);
  const api = scripted(sends, options.userId, {
    ...(options.membershipsFail === undefined ? {} : { membershipsFail: options.membershipsFail }),
    ...(options.membershipsAnswer === undefined
      ? {}
      : { membershipsAnswer: options.membershipsAnswer }),
    onFind: () => options.onFind?.(control.state),
  });
  const replayer = createReplayer({
    api: api.api,
    session: control.session as never,
    queue,
    command: { ...fast, attempts: options.attempts ?? 1 },
  });
  return { queue, replayer, state: control.state, ...api };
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
      [{ kind: 'failed', state: 'account_restricted', reference: 'r' }, 'RETRYABLE_FAILURE'],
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
  });

  it('M7: clear drops an answer no screen has taken yet', async () => {
    const { queue, replayer } = setup([ok({ work_order: { id: WORK_ORDER } })]);
    enqueue(queue);
    await replayer.replay();
    replayer.clear();
    expect(replayer.take(REQUEST, A)).toBeUndefined();
  });
});

describe('M9: oldest first', () => {
  it('sends the older entry first whatever the stored order', async () => {
    let clock = T0 + 2000;
    const { queue, replayer, finds } = setup(
      [ok({ work_order: { id: WORK_ORDER } }), ok({ work_order: { id: WORK_ORDER } })],
      { now: () => clock },
    );
    const newer = enqueue(queue, OTHER_REQUEST);
    clock = T0 + 1000;
    const older = enqueue(queue, REQUEST);
    await replayer.replay();
    expect(finds().map((f) => f.input.idempotencyKey)).toEqual([
      older.operation_id,
      newer.operation_id,
    ]);
  });
});

describe('AC-3: a stale version is a conflict, kept with the draft, never resent', () => {
  it('409 VERSION_CONFLICT: CONFLICT, kept with the text, not sent again; never a new version', async () => {
    const { queue, replayer, finds } = setup([
      failure(409, 'VERSION_CONFLICT', { current_version: 6 }),
    ]);
    const op = enqueue(queue);
    expect((await replayer.replay()).map((r) => r.replay)).toEqual(['CONFLICT']);
    // MAJOR-1: removed from the device; the words reach the screen in memory only
    expect(queue.hasAny()).toBe(false);
    const held = replayer.take(REQUEST, A);
    expect(held?.operation.payload).toEqual(PAYLOAD);
    expect(held?.operation.operation_id).toBe(op.operation_id);
    await replayer.replay();
    expect(finds()).toHaveLength(1);
  });

  it('403 (ended or suspended assignment): REJECTED, removed from the device, not sent again', async () => {
    const { queue, replayer, finds } = setup([failure(403, 'FORBIDDEN')]);
    enqueue(queue);
    expect((await replayer.replay()).map((r) => r.replay)).toEqual(['REJECTED']);
    expect(queue.hasAny()).toBe(false);
    await replayer.replay();
    expect(finds()).toHaveLength(1);
  });

  it('MINOR-2: sign-in answers (provider unavailable, not registered, restricted) claim no refusal: still queued', async () => {
    for (const code of [
      'AUTH_PROVIDER_UNAVAILABLE',
      'API_ACTOR_NOT_REGISTERED',
      'IDENTITY_ACCOUNT_RESTRICTED',
    ]) {
      const { queue, replayer } = setup([failure(503, code)]);
      enqueue(queue);
      expect(
        (await replayer.replay()).map((r) => r.replay),
        code,
      ).toEqual(['RETRYABLE_FAILURE']);
      expect(queue.get(REQUEST, A), code).toBeDefined();
    }
  });
});

describe('the account refused during a round: heard once, whoever asked; the queue keeps the finding', () => {
  it.each(['API_ACTOR_NOT_REGISTERED', 'IDENTITY_ACCOUNT_RESTRICTED'])(
    '%s by the send',
    async (code) => {
      const { queue, replayer, finds } = setup([
        failure(403, code),
        ok({ work_order: { id: WORK_ORDER } }),
      ]);
      const op = enqueue(queue);
      const heard: string[] = [];
      const stop = replayer.onAccountRefused((refusal) => heard.push(refusal.state));
      await replayer.replay();
      expect(heard).toEqual([
        code === 'API_ACTOR_NOT_REGISTERED' ? 'not_registered' : 'account_restricted',
      ]);
      // a later round sends the same key and body
      expect((await replayer.replay()).map((r) => r.replay)).toEqual(['COMMITTED']);
      expect(finds().map((c) => c.input.idempotencyKey)).toEqual([
        op.operation_id,
        op.operation_id,
      ]);
      expect(heard).toHaveLength(1);
      stop();
    },
  );

  it('by the owner read before the send: nothing is sent, the refusal is heard', async () => {
    const { queue, replayer, finds } = setup([], {
      membershipsAnswer: failure(403, 'IDENTITY_ACCOUNT_RESTRICTED'),
    });
    enqueue(queue);
    const heard: string[] = [];
    replayer.onAccountRefused((refusal) => heard.push(refusal.state));
    expect(await replayer.replay()).toEqual([]);
    expect(finds()).toEqual([]);
    expect(heard).toEqual(['account_restricted']);
    expect(queue.hasAny()).toBe(true);
  });

  it('an outage, a refusal of the job, or an answer after a sign-out is not one', async () => {
    const heard: string[] = [];
    for (const [answer, signOut] of [
      [failure(503, 'AUTH_PROVIDER_UNAVAILABLE'), false],
      [failure(403, 'FORBIDDEN'), false],
      [failure(403, 'IDENTITY_ACCOUNT_RESTRICTED'), true],
    ] as const) {
      const { queue, replayer } = setup([answer], {
        onFind: (state) => {
          if (signOut) state.status = 'signed_out';
        },
      });
      enqueue(queue);
      replayer.onAccountRefused((refusal) => heard.push(refusal.state));
      await replayer.replay();
    }
    expect(heard).toEqual([]);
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

  it('another person signed in: the first person’s entry is never sent (and is left for the sign-out clear)', async () => {
    const { queue, replayer, finds } = setup([], { userId: B });
    enqueue(queue);
    expect(await replayer.replay()).toEqual([]);
    expect(finds()).toEqual([]);
    expect(queue.list(B)).toEqual([]);
  });

  it('M2b: the owner read fails: nothing is sent', async () => {
    const { queue, replayer, finds } = setup([ok({ work_order: { id: WORK_ORDER } })], {
      membershipsFail: true,
    });
    enqueue(queue);
    expect(await replayer.replay()).toEqual([]);
    expect(finds()).toEqual([]);
    expect(queue.hasAny()).toBe(true);
  });

  it('MINOR-3: signed out during a send: no further attempt (the runner retry included), nothing kept', async () => {
    const { queue, replayer, finds } = setup([offline, ok({ work_order: { id: WORK_ORDER } })], {
      attempts: 3,
      onFind: (state) => {
        state.status = 'signed_out';
      },
    });
    enqueue(queue);
    enqueue(queue, OTHER_REQUEST);
    expect(await replayer.replay()).toEqual([]);
    expect(finds()).toHaveLength(1);
    expect(replayer.take(REQUEST, A)).toBeUndefined();
  });

  it('MINOR-3: another person signed in during a send (a new epoch): nothing more is sent under their credential', async () => {
    const { queue, replayer, finds } = setup([ok({ work_order: { id: WORK_ORDER } })], {
      onFind: (state) => {
        state.epoch = 1;
      },
    });
    enqueue(queue);
    enqueue(queue, OTHER_REQUEST);
    expect(await replayer.replay()).toEqual([]);
    expect(finds()).toHaveLength(1);
    expect(replayer.take(REQUEST, A)).toBeUndefined();
    // the answer is not applied: the entry is still queued for its owner's next round
    expect(queue.list(A)).toHaveLength(2);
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
      onAccountRefused: () => () => undefined,
      take: () => undefined,
      clear: () => undefined,
      answers: () => [],
      wentOut: () => false,
      lastTry: () => undefined,
      dismiss: () => undefined,
      restore: () => false,
      knownOwner: () => undefined,
      rememberOwner: () => undefined,
      onChange: () => () => undefined,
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
    const stop = startReplayTriggers(
      { ...replayer, holdsWords: () => false },
      session as never,
      target as never,
    );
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

describe('FIX-TECH-017 S-6: the log of answers the Sync Center lists (memory only)', () => {
  it('records every definite answer, newest first; a commit keeps no words, a conflict keeps them', async () => {
    const { queue, replayer } = setup([
      ok({ work_order: { id: WORK_ORDER } }),
      failure(409, 'VERSION_CONFLICT', { current_version: 6 }),
    ]);
    const first = enqueue(queue);
    const second = enqueue(queue, OTHER_REQUEST);
    let heard = 0;
    replayer.onChange(() => {
      heard += 1;
    });
    await replayer.replay();
    const answers = replayer.answers();
    expect(answers.map((a) => [a.operationId, a.replay])).toEqual([
      [second.operation_id, 'CONFLICT'],
      [first.operation_id, 'COMMITTED'],
    ]);
    expect(answers[1]?.words).toBeNull();
    expect(answers[0]?.words).toEqual({ text: PAYLOAD.description, correcting: null });
    expect(answers[0]).toMatchObject({
      subjectId: OTHER_REQUEST,
      ownerId: A,
      entityId: WORK_ORDER,
      correlationId: second.correlation_id,
      queuedAt: second.created_at,
      settled: { kind: 'changed' },
    });
    expect(heard).toBeGreaterThanOrEqual(2);
    // the device keeps nothing of either
    expect(queue.hasAny()).toBe(false);
  });

  it('a retry without a definite answer is a last try, not a log entry; the answer then replaces it', async () => {
    const { queue, replayer } = setup([offline, ok({ work_order: { id: WORK_ORDER } })]);
    const op = enqueue(queue);
    await replayer.replay();
    expect(replayer.answers()).toEqual([]);
    expect(replayer.lastTry(op.operation_id)?.kind).toBe('unconfirmed');
    await replayer.replay();
    expect(replayer.lastTry(op.operation_id)).toBeUndefined();
    expect(replayer.answers().map((a) => a.replay)).toEqual(['COMMITTED']);
  });

  it('restore hands a conflict back to the job screen once more, never a commit; dismiss removes it', async () => {
    const { queue, replayer, finds } = setup([
      failure(409, 'VERSION_CONFLICT', { current_version: 6 }),
    ]);
    const op = enqueue(queue);
    await replayer.replay();
    expect(replayer.take(REQUEST, A)?.operationId).toBe(op.operation_id);
    expect(replayer.take(REQUEST, A)).toBeUndefined();
    expect(replayer.restore(op.operation_id)).toBe(true);
    expect(replayer.take(REQUEST, A)?.operation.payload).toEqual(PAYLOAD);
    // nothing was sent by the restore, and nothing was put back on the device
    expect(finds()).toHaveLength(1);
    expect(queue.hasAny()).toBe(false);
    replayer.dismiss(op.operation_id);
    expect(replayer.answers()).toEqual([]);
    expect(replayer.restore(op.operation_id)).toBe(false);
  });

  it('a commit is never restored', async () => {
    const { queue, replayer } = setup([ok({ work_order: { id: WORK_ORDER } })]);
    const op = enqueue(queue);
    await replayer.replay();
    replayer.take(REQUEST, A);
    expect(replayer.restore(op.operation_id)).toBe(false);
    expect(replayer.take(REQUEST, A)).toBeUndefined();
  });

  it('clear (every sign-out) drops the log, the last tries and the known owner', async () => {
    const { queue, replayer } = setup([failure(403, 'FORBIDDEN')]);
    enqueue(queue);
    await replayer.replay();
    expect(replayer.answers()).toHaveLength(1);
    expect(replayer.knownOwner()).toBe(A);
    replayer.clear();
    expect(replayer.answers()).toEqual([]);
    expect(replayer.knownOwner()).toBeUndefined();
  });

  it('S-5: the known owner is the one the server named in this session, and only while signed in with the same epoch', async () => {
    const { queue, replayer, state } = setup([ok({ work_order: { id: WORK_ORDER } })]);
    expect(replayer.knownOwner()).toBeUndefined();
    enqueue(queue);
    await replayer.replay();
    expect(replayer.knownOwner()).toBe(A);
    state.epoch = 1;
    expect(replayer.knownOwner()).toBeUndefined();
    replayer.rememberOwner(B);
    expect(replayer.knownOwner()).toBe(B);
    state.status = 'signed_out';
    expect(replayer.knownOwner()).toBeUndefined();
    replayer.rememberOwner(A);
    state.status = 'signed_in';
    // nothing is remembered while signed out
    expect(replayer.knownOwner()).toBe(B);
  });
});

describe('a tap on a finding that the round under way left out', () => {
  it('has a round of its own afterwards: each goes out once, the confirmed one first', async () => {
    const device = testDevice();
    const maker = createOfflineQueue(device, { now: () => T0, generateId: ids() });
    const first = enqueue(maker);
    const second = enqueue(maker, OTHER_REQUEST);
    // the first one was never confirmed
    const ready = device
      .keys()
      .find(
        (name) => name.startsWith('fixora-technician-ready.') && name.endsWith(first.operation_id),
      );
    device.removeItem(ready ?? '');
    const queue = createOfflineQueue(device, { now: () => T0 });
    const saved = ok({ work_order: { id: WORK_ORDER } });
    let tap: Promise<unknown> | undefined;
    const api = scripted([saved, saved], A, {
      onFind: () => {
        tap ??= replayer.replay([first.operation_id]);
      },
    });
    const replayer = createReplayer({
      api: api.api,
      session: controllable().session as never,
      queue,
      command: fast,
    });
    await replayer.replay();
    await tap;
    expect(api.finds().map((s) => s.input.idempotencyKey)).toEqual([
      second.operation_id,
      first.operation_id,
    ]);
  });
});

describe('a finding another tab sent or forgot during a round', () => {
  /** The queue of a round whose first send gets no answer; `during` runs as that send is on its way. */
  const forgottenDuring = async (attempts: number, sends: ApiResult<unknown>[]) => {
    let forget = (): void => undefined;
    const world = setup(sends, {
      attempts,
      onFind: () => {
        forget();
        forget = () => undefined;
      },
    });
    const first = enqueue(world.queue);
    const second = enqueue(world.queue, OTHER_REQUEST);
    forget = () => {
      world.queue.remove(first.operation_id, A);
    };
    const heard: ReplayResult[] = [];
    world.replayer.onResult((result) => heard.push(result));
    const results = await world.replayer.replay();
    return { ...world, first, second, heard, results };
  };

  it('is not sent again by a retry, is not reported, and the next one still goes out', async () => {
    const saved = ok({ work_order: { id: WORK_ORDER } });
    const w = await forgottenDuring(3, [offline, saved, saved]);
    expect(w.finds().map((s) => s.input.idempotencyKey)).toEqual([
      w.first.operation_id,
      w.second.operation_id,
    ]);
    expect(w.heard.map((r) => r.operationId)).toEqual([w.second.operation_id]);
    expect(w.results.map((r) => r.replay)).toEqual(['COMMITTED']);
    expect(w.replayer.answers().map((a) => a.operationId)).toEqual([w.second.operation_id]);
    expect(w.replayer.lastTry(w.first.operation_id)).toBeUndefined();
    expect(w.queue.hasAny()).toBe(false);
  });

  it('an answer that came anyway is still told: it is what Fixora did', async () => {
    const saved = ok({ work_order: { id: WORK_ORDER } });
    const w = await forgottenDuring(3, [saved, saved]);
    expect(w.results.map((r) => r.operationId)).toEqual([
      w.first.operation_id,
      w.second.operation_id,
    ]);
  });
});
