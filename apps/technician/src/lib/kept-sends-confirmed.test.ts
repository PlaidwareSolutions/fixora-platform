import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { type TestDevice, testDevice, testIds } from './device.test-support';
import { createFindingIntentStore } from './finding-intents';
import { keptSend } from './kept-sends';
import { earlierTry, recordAsNew, shownAfterSave, toldEarlierTries } from './offline-findings';
import { OFFLINE_QUEUE_STORAGE_KEY, createOfflineQueue } from './offline-queue';
import { createAppReplayGate } from './pwa/replay-gate';
import { connectPendingHold } from './pwa/start';
import { createPageSends, endedElsewhere } from './shown-send';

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
  const kept = createPageSends();
  const queue = createOfflineQueue(storage, { now: () => T0, generateId: ids, kept });
  const online = createFindingIntentStore(storage, { now: () => T0, generateId: ids, kept });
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
  return { queue, online, replayer: gate.replayer, gate, sent, build, during };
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
      'missing',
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

describe('words whose keeping could not be checked, saved again', () => {
  const again = (one: Page) => {
    const made = one.queue.enqueue(finding());
    if (made.kind === 'refused') throw new Error('not refused');
    return shownAfterSave(made, (op) => one.queue.standing(A, op.operation_id));
  };

  it('this page took them back, and the read after it failed: the words stay, and the next Save keeps them', () => {
    const storage = testDevice();
    const one = page(storage);
    storage.state.afterWrite = () => {
      storage.state.unreadable = true;
    };
    expect(again(one)).toEqual({ kind: 'words_stay', say: 'unchecked' });
    storage.state.unreadable = false;
    expect(storage.keys()).toEqual([]);
    // it is told once that the earlier try is not there, without saying why
    expect(again(one)).toEqual({ kind: 'words_stay', say: 'missing' });
    expect(again(one)).toMatchObject({ kind: 'waiting', blocked: false, empties: true });
    expect(keys(page(storage.tab()))).toHaveLength(1);
  });

  it('another finding of the job appeared, and one read failed: no Save empties the form unless the words are kept', () => {
    const told = new Set<string>();
    const elsewhere = testDevice();
    keep(page(elsewhere), 'Other words.');
    for (let at = 1; at < 60; at += 1) {
      const base = testDevice();
      let reads = 0;
      const failing = <T>(value: () => T): T => {
        reads += 1;
        if (reads === at) throw new Error('SecurityError');
        return value();
      };
      const storage: TestDevice = {
        ...base,
        get length() {
          return failing(() => base.length);
        },
        getItem: (name) => failing(() => base.getItem(name)),
      };
      const one = page(storage);
      const theirs = base.tab();
      const other = page(theirs);
      base.state.afterWrite = () => {
        // theirs was written in the same moment, before either page saw the other
        for (const name of elsewhere.keys()) theirs.setItem(name, elsewhere.getItem(name) ?? '');
      };
      again(one);
      // the other one is finished in its own tab
      for (const key of keys(other)) other.queue.remove(key, A);
      for (let tap = 0; tap < 3; tap += 1) {
        const shown = again(one);
        told.add(shown.kind === 'words_stay' ? shown.say : shown.kind);
        if (shown.kind !== 'waiting' || !shown.empties) continue;
        expect(base.text()).toContain('A worn valve.');
        break;
      }
      expect(base.text(), `read ${String(at)}`).toContain('A worn valve.');
    }
    expect(told).toContain('waiting');
  });

  it('there is no room for the second name: that is said, and nothing is left', () => {
    const storage = testDevice();
    const one = page(storage);
    storage.state.afterWrite = () => {
      storage.state.full = true;
    };
    expect(again(one)).toEqual({ kind: 'words_stay', say: 'full' });
    expect(storage.keys()).toEqual([]);
  });

  it('sent in another tab meanwhile: that it is not there is told before a second key is made', async () => {
    const storage = testDevice();
    const one = page(storage);
    storage.state.afterWrite = () => {
      storage.state.unreadable = true;
      storage.state.refusesWrites = true;
    };
    again(one);
    storage.state.unreadable = false;
    storage.state.refusesWrites = false;
    const other = page(storage.tab());
    other.during.send = () => ({ ok: true, status: 201, data: {} }) as never;
    const [key = ''] = keys(other);
    await other.replayer.replay([key]);
    expect(other.sent).toEqual([key]);
    expect(again(one)).toEqual({ kind: 'words_stay', say: 'missing' });
    expect(keys(one)).toEqual([]);
  });
});

describe('an earlier try of the same words, asked about by every Save in both places', () => {
  const WORDS = 'A worn valve.';
  const asked = (at: Page, words = WORDS) =>
    earlierTry({ sent: at.online, queue: at.queue }, REQUEST, A, words);
  const sendOnline = (at: Page, words = WORDS): string => {
    const begun = at.online.begin(REQUEST, A, WORK_ORDER, 'record', finding(words).payload);
    if (begun.kind !== 'intent') throw new Error(`expected an intent, got ${begun.kind}`);
    return begun.intent.idempotencyKey;
  };

  it('kept offline and not confirmed, then sent in the other tab: neither kind of Save makes a second one', async () => {
    const storage = testDevice();
    const one = page(storage);
    storage.state.afterWrite = () => {
      storage.state.unreadable = true;
      storage.state.refusesWrites = true;
    };
    expect(one.queue.enqueue(finding()).kind).toBe('unreadable');
    // this page knows of it and shows it, whatever the device says now; another page cannot say
    expect(asked(one)).toMatchObject({ kind: 'waiting' });
    storage.state.refusesWrites = false;
    expect(asked(page(storage))).toEqual({ kind: 'unknown' });
    storage.state.unreadable = false;
    expect(asked(one)).toMatchObject({ kind: 'waiting' });
    const other = page(storage.tab());
    other.during.send = () => ({ ok: true, status: 201, data: {} }) as never;
    await other.replayer.replay(keys(other));
    expect(other.sent).toHaveLength(1);
    expect(asked(one)).toEqual({ kind: 'not_here', sameWords: true });
    // spaces do not make it another finding; other words are stopped once, until that was told
    expect(asked(one, ' A  worn valve.\n')).toEqual({ kind: 'not_here', sameWords: true });
    expect(asked(one, 'A worn valve, left.')).toEqual({ kind: 'not_here', sameWords: false });
    toldEarlierTries({ sent: one.online, queue: one.queue }, REQUEST, A);
    expect(asked(one, 'A worn valve, left.')).toEqual({ kind: 'none' });
    expect(asked(one)).toEqual({ kind: 'not_here', sameWords: true });
    // only the person's decision ends it
    recordAsNew({ sent: one.online, queue: one.queue }, REQUEST, A, WORDS);
    expect(asked(one)).toEqual({ kind: 'none' });
  });

  it('sent online without an answer, then answered in the other tab: neither kind of Save makes a second one', () => {
    const storage = testDevice();
    const one = page(storage);
    const key = sendOnline(one);
    expect(asked(one)).toMatchObject({ kind: 'pending' });
    const other = page(storage.tab());
    expect(asked(other)).toMatchObject({ kind: 'pending', intent: { idempotencyKey: key } });
    other.online.resolve(REQUEST, key, A);
    expect(asked(one)).toEqual({ kind: 'not_here', sameWords: true });
    // its keeping was confirmed: other words are another finding
    expect(asked(one, 'The pipe leaks.')).toEqual({ kind: 'none' });
  });

  it('answered or forgotten on this page: the same words are a new finding', () => {
    const one = page(testDevice());
    one.queue.remove(keep(one), A);
    expect(asked(one)).toEqual({ kind: 'none' });
    expect(one.queue.forget(keep(one), A)).toBe(true);
    expect(asked(one)).toEqual({ kind: 'none' });
    one.online.resolve(REQUEST, sendOnline(one), A);
    expect(asked(one)).toEqual({ kind: 'none' });
    expect(one.online.forget(REQUEST, sendOnline(one), A)).toBe(true);
    expect(asked(one)).toEqual({ kind: 'none' });
  });

  it('answered on this page after another tab had removed it: nothing is asked about it', () => {
    const storage = testDevice();
    const one = page(storage);
    const key = sendOnline(one);
    page(storage.tab()).online.resolve(REQUEST, key, A);
    expect(asked(one)).toEqual({ kind: 'not_here', sameWords: true });
    one.online.resolve(REQUEST, key, A);
    expect(asked(one)).toEqual({ kind: 'none' });
  });

  it('a screen loaded for another person: nothing of this one stays in the page’s memory', () => {
    const storage = testDevice();
    const one = page(storage);
    const key = sendOnline(one);
    page(storage.tab()).online.resolve(REQUEST, key, A);
    expect(one.online.unaccounted(REQUEST, A)).toHaveLength(1);
    one.online.get(REQUEST, 'somebody-else');
    expect(one.online.unaccounted(REQUEST, A)).toEqual([]);
  });

  it('is for that person and that job only', () => {
    const storage = testDevice();
    const one = page(storage);
    const key = keep(one);
    page(storage.tab()).queue.remove(key, A);
    const stores = { sent: one.online, queue: one.queue };
    expect(earlierTry(stores, WORK_ORDER, A, WORDS)).toEqual({ kind: 'none' });
    expect(earlierTry(stores, REQUEST, 'somebody-else', WORDS)).toEqual({ kind: 'none' });
    expect(asked(one)).toEqual({ kind: 'not_here', sameWords: true });
  });
});

describe('"Forget it" that the device did not confirm', () => {
  const refused = () => {
    const storage = testDevice();
    const one = page(storage);
    const key = keep(one);
    storage.state.refusesWrites = true;
    expect(one.queue.forget(key, A)).toBe(false);
    return { storage, one, key };
  };

  it('is not followed by this page’s own round; "Send now" takes the wish back', async () => {
    const { storage, one, key } = refused();
    storage.state.refusesWrites = false;
    await one.replayer.replay();
    expect([one.sent, one.queue.standing(A, key)]).toEqual([[], 'suspended']);
    await sendNow(one, key);
    expect(new Set(one.sent)).toEqual(new Set([key]));
    expect(one.queue.standing(A, key)).toBe('stored');
  });

  /** The device refuses one removal: the wish is known to this page only. */
  const refusedForgetOf = (storage: TestDevice, forget: () => boolean): void => {
    storage.state.refusesRemovals = true;
    expect(forget()).toBe(false);
    storage.state.refusesRemovals = false;
  };
  const sendNow = (at: Page, key: string) => {
    at.queue.takeBack(A, key);
    return at.replayer.replay([key]);
  };

  it('pressed after "Send now", while the person is read: nothing goes out; a new tap sends it', async () => {
    const storage = testDevice();
    const one = page(storage);
    const key = keep(one);
    one.during.owner = () => {
      refusedForgetOf(storage, () => one.queue.forget(key, A));
      one.during.owner = undefined;
    };
    await sendNow(one, key);
    expect([one.sent, one.queue.standing(A, key)]).toEqual([[], 'suspended']);
    await sendNow(one, key);
    expect(new Set(one.sent)).toEqual(new Set([key]));
  });

  it('pressed between two tries of "Send now": no further try goes out', async () => {
    const storage = testDevice();
    const one = page(storage);
    const key = keep(one);
    one.during.send = () => {
      refusedForgetOf(storage, () => one.queue.forget(key, A));
      one.during.send = undefined;
      return undefined;
    };
    await sendNow(one, key);
    expect(one.sent).toEqual([key]);
    expect(one.queue.standing(A, key)).toBe('suspended');
    expect(one.replayer.lastTry(key)).toEqual({ kind: 'unconfirmed' });
  });

  it('pressed while an earlier finding of the same round goes out: this one stays', async () => {
    const storage = testDevice();
    const one = page(storage);
    const first = keep(one);
    const made = one.queue.enqueue({ ...finding('Another job.'), subjectId: WORK_ORDER });
    if (made.kind !== 'queued') throw new Error('expected queued');
    const second = made.operation.operation_id;
    one.during.send = () => {
      if (one.queue.standing(A, second) !== 'suspended')
        refusedForgetOf(storage, () => one.queue.forget(second, A));
      return { ok: true, status: 201, data: {} } as never;
    };
    await one.replayer.replay([first, second]);
    expect(one.sent).toEqual([first]);
    await sendNow(one, second);
    expect(one.sent).toEqual([first, second]);
  });

  it('pressed on another screen while a send online is under way: no further try, and that it is kept is said', () => {
    const storage = testDevice();
    const one = page(storage);
    const begun = one.online.begin(REQUEST, A, WORK_ORDER, 'record', finding().payload);
    if (begun.kind !== 'intent') throw new Error('expected an intent');
    const key = begun.intent.idempotencyKey;
    const told: string[] = [];
    const tap = keptSend(
      () => one.online.standing(A, key),
      (why) => told.push(why),
    );
    expect(tap.still()).toBe(true);
    refusedForgetOf(storage, () => one.online.forget(REQUEST, key, A));
    expect(tap.still()).toBe(false);
    tap.gone(true);
    expect(told).toEqual(['kept']);
    one.online.takeBack(A, key);
    expect(tap.still()).toBe(true);
  });

  it('that worked and could not be checked is not told as ended in another tab', () => {
    const storage = testDevice();
    const one = page(storage);
    const key = keep(one);
    storage.state.afterWrite = () => {
      storage.state.unreadable = true;
    };
    expect(one.queue.forget(key, A)).toBe(false);
    storage.state.unreadable = false;
    expect(endedElsewhere([one.online, one.queue], REQUEST, A, key)).toBe('missing');
  });

  it('a page opened afterwards does not know of it, and its round sends the finding (the plan, 10.6)', async () => {
    const { storage, key } = refused();
    storage.state.refusesWrites = false;
    const later = page(storage.tab());
    await later.replayer.replay();
    expect(new Set(later.sent)).toEqual(new Set([key]));
  });

  it('ends when another tab forgets it: nothing is shown as kept any more', () => {
    const { storage, one, key } = refused();
    expect(page(storage.tab()).queue.forget(key, A)).toBe(true);
    expect([keys(one), one.queue.standing(A, key)]).toEqual([[], 'missing']);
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
    const unread: (boolean | undefined)[] = [];
    const looks: (() => void)[] = [];
    const stop = connectPendingHold(
      {
        setPending: (pending, unknown) => {
          held.push(pending);
          unread.push(unknown);
        },
        setWordsHeld: () => undefined,
      },
      fresh.queue,
      fresh.gate,
      (look: () => void) => {
        looks.push(look);
        return () => undefined;
      },
    );
    expect([held, unread]).toEqual([[true], [true]]);
    storage.state.unreadable = false;
    storage.state.refusesWrites = false;
    expect(page(storage.tab()).queue.forget(key, A)).toBe(true);
    looks.at(-1)?.();
    expect(held.at(-1)).toBe(false);
    stop();
  });
});
