import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { type TestDevice, testDevice, testIds } from './device.test-support';
import { OFFLINE_QUEUE_STORAGE_KEY, createOfflineQueue } from './offline-queue';
import { createAppReplayGate } from './pwa/replay-gate';
import { connectPendingHold } from './pwa/start';

/**
 * FIX-TECH-017 section 10: nothing is sent by the app itself, and nothing is told as done, unless the
 * device confirmed it. The real queue, replayer and update gate, each order of events once. Every
 * order together is in `kept-sends-model.test.ts`.
 */
const A = '44444444-4444-4444-8444-444444444444';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const T0 = Date.parse('2030-01-05T15:00:00.000Z');
const ids = testIds();
const finding = (description = 'A worn valve.') => ({
  type: 'service.record_finding',
  subjectId: REQUEST,
  ownerId: A,
  entityId: WORK_ORDER,
  payload: {
    expected_version: 3,
    description,
    observed_at: '2030-01-05T15:00:00.000Z',
    supersedes_finding_id: null,
  },
});
const EXPIRED = {
  ok: false as const,
  failure: {
    kind: 'api' as const,
    status: 401,
    code: 'AUTH_CREDENTIAL_EXPIRED',
    message: '',
    retryable: false,
    details: {},
    correlationId: 'n',
  },
};

/** One page of the app over the device: its queue, its replayer behind the gate, and what went out. */
function page(storage: TestDevice) {
  const queue = createOfflineQueue(storage, { now: () => T0, generateId: ids });
  const build = { stale: false };
  const sent: unknown[] = [];
  const during: {
    owner?: (() => void) | undefined;
    send?: (() => ApiResult<never> | undefined) | undefined;
  } = {};
  // a request refused for its sign-in is made once more, as the session controller does
  const withRenewal = async <T>(
    run: () => Promise<T>,
    expired: (answer: T) => boolean,
  ): Promise<T> => {
    const first = await run();
    return expired(first) ? run() : first;
  };
  const gate = createAppReplayGate({
    replayer: {
      api: {
        call: (operation: string, input: { idempotencyKey?: string }) => {
          if (operation === 'getOrganizationMemberships') {
            during.owner?.();
            return Promise.resolve({ ok: true, status: 200, data: { user_id: A } });
          }
          sent.push(input.idempotencyKey);
          return Promise.resolve(
            during.send?.() ?? { ok: false, failure: { kind: 'network', correlationId: 'n' } },
          );
        },
      } as never,
      session: {
        withRenewal,
        getState: () => ({ status: 'signed_in' as const }),
        bind: () => ({ withRenewal, current: () => true }),
      },
      queue,
      command: { sleep: () => Promise.resolve() },
    },
    updates: { getSnapshot: () => build },
    report: () => undefined,
  });
  return { queue, replayer: gate.replayer, gate, sent, build, during };
}
type Page = ReturnType<typeof page>;

const keep = (at: Page, words?: string): string => {
  const made = at.queue.enqueue(finding(words));
  if (made.kind !== 'queued') throw new Error(`expected queued, got ${made.kind}`);
  return made.operation.operation_id;
};
const keys = (at: Page) => at.queue.list(A).map((op) => op.operation_id);

describe('a finding that goes between its write and its check', () => {
  it('was forgotten in the other tab: it is not said to wait, not written again and not sent', async () => {
    const storage = testDevice();
    const one = page(storage);
    const other = page(storage.tab());
    storage.state.afterWrite = () => {
      for (const key of keys(other)) expect(other.queue.forget(key, A)).toBe(true);
    };
    const made = one.queue.enqueue(finding());
    await one.replayer.replay();
    await page(storage.tab()).replayer.replay();
    expect([one.sent, keys(one), keys(other)]).toEqual([[], [], []]);
    // the page does not say that it waits: another tab ended it
    if (made.kind !== 'queued') throw new Error('expected queued');
    expect([made.sure, one.queue.standing(A, made.operation.operation_id)]).toEqual([
      false,
      'gone',
    ]);
  });
});

describe('a finding the device took and could not confirm', () => {
  const unconfirmed = () => {
    const storage = testDevice();
    const one = page(storage);
    storage.state.afterWrite = () => {
      storage.state.unreadable = true;
      storage.state.refusesWrites = true;
    };
    expect(one.queue.enqueue(finding()).kind).toBe('unreadable');
    storage.state.unreadable = false;
    storage.state.refusesWrites = false;
    return { storage, one };
  };

  it('is not sent by a page opened later, which shows it', async () => {
    const { storage } = unconfirmed();
    const later = page(storage.tab());
    await later.replayer.replay();
    expect(later.sent).toEqual([]);
    expect(keys(later)).toHaveLength(1);
  });

  it('is sent by the tap of the person who sees it, under its own key', async () => {
    const { storage } = unconfirmed();
    const later = page(storage.tab());
    const [key = ''] = keys(later);
    expect(later.queue.enqueue(finding('Again.')).kind).toBe('blocked');
    await later.replayer.replay([key]);
    expect(new Set(later.sent)).toEqual(new Set([key]));
  });

  it('is not given a second key while it cannot be taken back', () => {
    const { storage, one } = unconfirmed();
    storage.state.refusesRemovals = true;
    expect(one.queue.enqueue(finding('Again.')).kind).toBe('blocked');
    const [key = ''] = keys(one);
    expect(one.queue.standing(A, key)).toBe('provisional');
    expect(one.queue.forget(key, A)).toBe(false);
    storage.state.refusesRemovals = false;
    expect(one.queue.forget(key, A)).toBe(true);
    const again = keep(one, 'Again.');
    expect(keys(page(storage.tab()))).toEqual([again]);
  });
});

describe('a build that is replaced while a finding is being sent', () => {
  it('sends no further try; the finding stays, and it is known that one went out', async () => {
    const one = page(testDevice());
    const key = keep(one);
    one.during.send = () => {
      one.build.stale = true;
      return undefined;
    };
    await one.replayer.replay();
    expect(one.sent).toEqual([key]);
    expect(keys(one)).toEqual([key]);
    expect(one.replayer.lastTry(key)).toEqual({ kind: 'unconfirmed' });
  });

  it('sends nothing after the sign-in was renewed', async () => {
    const one = page(testDevice());
    const key = keep(one);
    one.during.send = () => {
      one.build.stale = true;
      return EXPIRED;
    };
    await one.replayer.replay();
    expect(one.sent).toEqual([key]);
    expect(keys(one)).toEqual([key]);
  });

  it('sends nothing at all when it is replaced while the person is read', async () => {
    const one = page(testDevice());
    keep(one);
    one.during.owner = () => {
      one.build.stale = true;
    };
    await one.replayer.replay();
    expect(one.sent).toEqual([]);
  });
});

describe('a finding in the list of the earlier build', () => {
  it('is not said to be forgotten before that is marked, and is not sent when the list comes back', async () => {
    const storage = testDevice();
    const key = keep(page(storage));
    const entry = storage.keys().find((name) => name.startsWith('fixora-technician-send.')) ?? '';
    const list = JSON.stringify({
      version: 1,
      operations: [JSON.parse(storage.getItem(entry) ?? 'null')],
    });
    storage.only(OFFLINE_QUEUE_STORAGE_KEY, list);
    const one = page(storage);
    expect(keys(one)).toEqual([key]);
    storage.state.full = true;
    expect(one.queue.forget(key, A)).toBe(false);
    // asked again while the mark is still refused: still not done
    expect(one.queue.forget(key, A)).toBe(false);
    storage.state.full = false;
    // that tab writes back what it had read before
    storage.setItem(OFFLINE_QUEUE_STORAGE_KEY, list);
    await one.replayer.replay();
    expect(one.sent).toEqual([]);
    expect(one.queue.forget(key, A)).toBe(true);
    storage.setItem(OFFLINE_QUEUE_STORAGE_KEY, list);
    const later = page(storage.tab());
    await later.replayer.replay();
    expect([later.sent, keys(later)]).toEqual([[], []]);
  });
});

describe('the update hold', () => {
  it('counts a queue that cannot be read as waiting, and looks again until it can be', () => {
    const storage = testDevice();
    const key = keep(page(storage));
    storage.state.unreadable = true;
    storage.state.refusesWrites = true;
    const fresh = page(storage);
    expect(fresh.queue.hasAny()).toBe(true);
    const held: boolean[] = [];
    const looks: (() => void)[] = [];
    const stop = connectPendingHold(
      { setPending: (pending) => void held.push(pending), setWordsHeld: () => undefined },
      fresh.queue,
      fresh.gate,
      (look: () => void) => {
        looks.push(look);
        return () => undefined;
      },
    );
    expect(held).toEqual([true]);
    storage.state.unreadable = false;
    storage.state.refusesWrites = false;
    expect(page(storage.tab()).queue.forget(key, A)).toBe(true);
    looks.at(-1)?.();
    expect(held.at(-1)).toBe(false);
    stop();
  });
});
