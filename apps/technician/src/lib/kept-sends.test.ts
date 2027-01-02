import { describe, expect, it } from 'vitest';

import { createActionIntentStore } from './action-intents';
import { type TestDevice, blockedDevice, testDevice, testIds } from './device.test-support';
import {
  FINDING_INTENTS_STORAGE_KEY,
  type FindingIntent,
  clearFindingIntents,
  createFindingIntentStore,
} from './finding-intents';
import { keptSend, maySend, namesIn, refusedForget } from './kept-sends';
import { OFFLINE_QUEUE_STORAGE_KEY, createOfflineQueue } from './offline-queue';
import { createReplayer } from './offline-replay';
import { type OwnerRefusal, ownerAllows, runBound } from './owner';
import { beginStep, subjectOf } from './profile-onboarding';
import { createPageSends } from './shown-send';
import { createReplayGate } from './pwa/replay-gate';
import { checkLocalState } from './pwa/local-state';

/**
 * FIX-TECH-017 section 10: the four states of a kept send, and the table of the orders of events, row
 * by row (the number of the row begins each name). The orders an outside check named are in
 * `kept-sends-reported.test.ts`.
 */
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const T0 = Date.parse('2030-01-05T15:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const BODY = {
  expected_version: 3,
  description: 'A worn valve.',
  observed_at: '2030-01-05T15:00:00.000Z',
  supersedes_finding_id: null,
};
const ids = testIds();
let clock = T0;
const options = { now: () => clock, generateId: ids };
type Store = ReturnType<typeof createFindingIntentStore>;
const open = (storage: TestDevice | undefined, more = {}): Store =>
  createFindingIntentStore(storage, { ...options, ...more });
const begin = (store: Store, who = A, body = BODY, at = REQUEST): FindingIntent => {
  const begun = store.begin(at, who, WORK_ORDER, 'record', body);
  if (begun.kind !== 'intent') throw new Error(`expected a send, got ${begun.kind}`);
  return begun.intent;
};
const keys = (store: Store, who = A) => store.list(who).map((i) => i.idempotencyKey);
const finding = (ownerId = A, description = 'A worn valve.', subjectId = REQUEST) => ({
  type: 'service.record_finding',
  subjectId,
  ownerId,
  entityId: WORK_ORDER,
  payload: { ...BODY, description },
});

/** What the build before this one did with its single record: read it all, write it all back. */
const earlierBuild = (storage: TestDevice, storageKey = FINDING_INTENTS_STORAGE_KEY) => {
  const read = (): { idempotencyKey: string }[] =>
    (
      JSON.parse(storage.getItem(storageKey) ?? '{"intents":[]}') as {
        intents: { idempotencyKey: string }[];
      }
    ).intents;
  const write = (intents: unknown[]): void => {
    storage.setItem(storageKey, JSON.stringify({ version: 1, intents }));
  };
  return {
    read,
    write,
    add: (intent: unknown) => {
      write([...read(), intent]);
    },
    remove: (key: string) => {
      write(read().filter((i) => i.idempotencyKey !== key));
    },
  };
};
const made = (ownerId = A, subjectId = REQUEST, createdAt = T0) => ({
  subjectId,
  ownerId,
  workOrderId: WORK_ORDER,
  action: 'record' as const,
  idempotencyKey: ids(),
  correlationId: ids(),
  body: BODY,
  createdAt,
});

describe('the four states and what each allows', () => {
  it('stored and memory may be sent; unsure and gone may not', () => {
    expect((['stored', 'memory', 'unsure', 'gone'] as const).map(maySend)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('a send goes from one to the next as the device answers', () => {
    const storage = testDevice();
    const store = open(storage);
    const { idempotencyKey: key } = begin(store);
    expect(store.standing(A, key)).toBe('stored');
    expect(store.standing(B, key)).toBe('gone');
    storage.state.unreadable = true;
    expect([store.standing(A, key), store.peek(REQUEST, A)?.idempotencyKey]).toEqual([
      'unsure',
      key,
    ]);
    expect(store.holds(key)).toBeUndefined();
    storage.state.unreadable = false;
    expect([store.standing(A, key), store.holds(key)]).toEqual(['stored', true]);
    expect(open(storage).forget(REQUEST, key, A)).toBe(true);
    expect([store.standing(A, key), store.holds(key)]).toEqual(['gone', false]);
    const refusing = testDevice();
    refusing.state.refusesWrites = true;
    const other = open(refusing);
    expect(other.standing(A, begin(other).idempotencyKey)).toBe('memory');
  });

  it('what the screen says: gone elsewhere, not to be checked now, or not confirmed once a try went out', () => {
    const said: string[] = [];
    let stands: ReturnType<Store['standing']> = 'stored';
    const kept = keptSend(
      () => stands,
      (why) => said.push(why),
    );
    expect(kept.still()).toBe(true);
    stands = 'unsure';
    expect(kept.still()).toBe(false);
    // the device answers again in between: what was heard at the attempt is what is said
    stands = 'stored';
    kept.gone(false);
    kept.gone(true);
    stands = 'gone';
    expect(kept.still()).toBe(false);
    kept.gone(false);
    kept.gone(true);
    expect(said).toEqual(['unchecked', 'unconfirmed', 'elsewhere', 'elsewhere']);
  });
});

describe('what is said after a "Forget it" that was not confirmed', () => {
  it('"still kept" only while that is known; otherwise that it could not be checked', () => {
    expect((['stored', 'suspended', 'provisional'] as const).map(refusedForget)).toEqual([
      'kept',
      'kept',
      'kept',
    ]);
    expect((['unsure', 'missing', 'gone'] as const).map(refusedForget)).toEqual([
      'not_seen',
      'not_seen',
      'not_seen',
    ]);
  });
});

describe('the device cannot be read for a moment', () => {
  it('row 1: after a reload nothing is known, so nothing new is begun and nothing is called empty', () => {
    const storage = testDevice();
    const { idempotencyKey: key } = begin(open(storage));
    const reloaded = open(storage);
    storage.state.unreadable = true;
    expect(reloaded.held(REQUEST, A)).toEqual({ kind: 'unreadable' });
    expect(reloaded.canRead()).toBe(false);
    expect(reloaded.begin(REQUEST, A, WORK_ORDER, 'record', BODY)).toEqual({ kind: 'unreadable' });
    expect(reloaded.forget(REQUEST, key, A)).toBe(false);
    storage.state.unreadable = false;
    expect(keys(reloaded)).toEqual([key]);
  });

  it('row 2: another screen of the same page knows what the first one was told', () => {
    const storage = testDevice();
    const kept = createPageSends();
    const { idempotencyKey: key } = begin(open(storage, { kept }));
    storage.state.unreadable = true;
    const next = open(storage, { kept });
    expect(next.get(REQUEST, A)?.idempotencyKey).toBe(key);
    expect(next.standing(A, key)).toBe('unsure');
    expect(begin(next).idempotencyKey).toBe(key);
  });

  it('row 3: the same for a send only this page has: another screen of it keeps the key', () => {
    const storage = blockedDevice();
    const kept = createPageSends();
    const { idempotencyKey: key } = begin(open(storage, { kept }));
    const next = open(storage, { kept });
    expect(next.standing(A, key)).toBe('memory');
    expect(begin(next).idempotencyKey).toBe(key);
  });

  it('row 4: answered while the device refuses the removal: this page never shows or sends it again, and removes it later', () => {
    const storage = testDevice();
    const store = open(storage);
    const { idempotencyKey: key } = begin(store);
    storage.state.refusesWrites = true;
    store.resolve(REQUEST, key, A);
    expect([store.get(REQUEST, A), store.standing(A, key)]).toEqual([undefined, 'gone']);
    expect(storage.text()).toContain(key);
    storage.state.refusesWrites = false;
    store.peek(REQUEST, A);
    expect(storage.text()).not.toContain(key);
  });

  it('row 5: removed, and the device cannot say so: kept until it can, then not there', () => {
    const storage = testDevice();
    const store = open(storage);
    const { idempotencyKey: key } = begin(store);
    storage.state.afterWrite = () => {
      storage.state.unreadable = true;
    };
    expect(store.forget(REQUEST, key, A)).toBe(false);
    expect(store.standing(A, key)).toBe('unsure');
    storage.state.unreadable = false;
    expect([store.peek(REQUEST, A), store.standing(A, key)]).toEqual([undefined, 'missing']);
  });

  it('row 6: a name that goes while the names are counted hides no other one', () => {
    const storage = testDevice({ a: '1', b: '2', c: '3' });
    const key = (index: number) => storage.key(index);
    let calls = 0;
    const moving = Object.defineProperties(Object.create(storage) as TestDevice, {
      key: {
        value: (index: number) => {
          const name = key(index);
          calls += 1;
          // in the second count, which would otherwise settle it
          if (calls === 4) storage.removeItem('a');
          return name;
        },
      },
    });
    expect(namesIn(moving)).toEqual(['b', 'c']);
  });

  it('row 7: a profile step that cannot be checked is neither dropped nor replaced', () => {
    const storage = testDevice();
    const store = createActionIntentStore(storage, options);
    const first = beginStep(store, A, 'profile_submit', 't1', 3);
    storage.state.unreadable = true;
    expect(beginStep(store, A, 'profile_submit', 't1', 4)).toBe('unreadable');
    expect(beginStep(createActionIntentStore(storage, options), A, 'profile_submit', 't1', 4)).toBe(
      'unreadable',
    );
    storage.state.unreadable = false;
    expect(store.peek(subjectOf('profile_submit', 't1'), A)).toEqual(first);
  });
});

describe('the device never allows storage, or refuses a write', () => {
  it.each([
    ['no storage at all', () => undefined],
    ['every read and write refused', blockedDevice],
  ])('row 8: %s: sends live on this page and can be answered and forgotten', (_name, device) => {
    const store = open(device());
    expect(store.canRead()).toBe(true);
    const first = begin(store);
    expect(store.standing(A, first.idempotencyKey)).toBe('memory');
    store.resolve(REQUEST, first.idempotencyKey, A);
    const second = begin(store);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(store.forget(REQUEST, second.idempotencyKey, A)).toBe(true);
    expect(keys(store)).toEqual([]);
  });

  it('row 9: reads refused and writes allowed is not "no storage": nothing is begun blindly', () => {
    const storage = testDevice();
    begin(open(storage));
    storage.state.unreadable = true;
    const store = open(storage);
    expect(store.begin(REQUEST, A, WORK_ORDER, 'record', BODY).kind).toBe('unreadable');
  });

  it('row 9: a device that took one write is not one that never allows storage', () => {
    const storage = blockedDevice();
    const under = storage.tab();
    storage.setItem = (name, value) => {
      if (!name.startsWith('fixora-technician-send')) throw new Error('refused');
      under.setItem(name, value);
    };
    const store = open(storage);
    expect(store.canRead()).toBe(true);
    // taken, and nobody can look: it does not go out
    expect(store.begin(REQUEST, A, WORK_ORDER, 'record', BODY).kind).toBe('unreadable');
    expect(store.canRead()).toBe(false);
  });

  it('a key that is kept already is never given to another send', () => {
    const storage = testDevice();
    const first = begin(open(storage));
    const given = [first.idempotencyKey, ids(), ids(), ids(), ids(), ids()];
    const store = open(storage, { generateId: () => given.shift() ?? ids() });
    const second = begin(store, A, BODY, OTHER_REQUEST);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(keys(open(storage)).sort()).toEqual(
      [first.idempotencyKey, second.idempotencyKey].sort(),
    );
  });

  it('row 10: a full device that takes writes again keeps the send after all, so a reload finds it', () => {
    const storage = testDevice();
    storage.state.full = true;
    const store = open(storage);
    const { idempotencyKey: key } = begin(store);
    expect(storage.keys()).toEqual([]);
    storage.state.full = false;
    expect(store.peek(REQUEST, A)?.idempotencyKey).toBe(key);
    expect(keys(open(storage))).toEqual([key]);
    // from then on the device says whether it still counts
    expect(open(storage).forget(REQUEST, key, A)).toBe(true);
    expect(store.standing(A, key)).toBe('gone');
  });

  it('row 11: a full device still lets a send go', () => {
    const storage = testDevice();
    const store = open(storage);
    const { idempotencyKey: key } = begin(store);
    storage.state.full = true;
    expect(store.forget(REQUEST, key, A)).toBe(true);
    expect(keys(open(storage))).toEqual([]);
  });
});

describe('two tabs in the same moment', () => {
  it('row 12: both begin for the same thing: at most one goes out, and only under one key', () => {
    const storage = testDevice();
    const [one, two] = [open(storage), open(storage)];
    let theirs: ReturnType<Store['begin']> | undefined;
    storage.state.beforeWrite = () => {
      theirs = two.begin(REQUEST, A, WORK_ORDER, 'record', { ...BODY, description: 'Theirs' });
    };
    const mine = one.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
    expect([mine.kind, theirs?.kind]).toEqual(['blocked', 'intent']);
    const kept = theirs?.kind === 'intent' ? theirs.intent.idempotencyKey : '';
    expect([keys(one), keys(two), keys(open(storage))]).toEqual([[kept], [kept], [kept]]);
  });

  it('row 13: the same when the other one comes right after the write: it is the other that steps back', () => {
    const storage = testDevice();
    const [one, two] = [open(storage), open(storage)];
    let theirs: ReturnType<Store['begin']> | undefined;
    storage.state.afterWrite = () => {
      theirs = two.begin(REQUEST, A, WORK_ORDER, 'record', { ...BODY, description: 'Theirs' });
    };
    const mine = begin(one);
    expect(theirs?.kind).toBe('blocked');
    expect(keys(open(storage))).toEqual([mine.idempotencyKey]);
  });

  it('row 14: a person’s page that loads leaves what somebody else begins in that moment', () => {
    const storage = testDevice();
    const old = made(B, OTHER_REQUEST, T0 - 1000);
    earlierBuild(storage).add(old);
    const [one, two] = [open(storage, { openedAt: T0 - 500 }), open(storage)];
    let theirs: FindingIntent | undefined;
    storage.state.beforeWrite = () => {
      theirs = begin(two, B);
    };
    one.get(REQUEST, A);
    expect(keys(open(storage), B)).toEqual([theirs?.idempotencyKey]);
  });
});

describe('the earlier build: its record, and a tab that still runs it', () => {
  it('row 15: a send in its record is found, keeps its key, and stays where that tab looks for it', () => {
    const storage = testDevice();
    const old = made();
    earlierBuild(storage).add(old);
    const store = open(storage);
    expect(store.get(REQUEST, A)).toEqual(old);
    expect(begin(store).idempotencyKey).toBe(old.idempotencyKey);
    expect(
      earlierBuild(storage)
        .read()
        .map((i) => i.idempotencyKey),
    ).toEqual([old.idempotencyKey]);
  });

  it('row 16: forgotten here, and written back by that tab from a list it read before: it stays gone', () => {
    const storage = testDevice();
    const tab = earlierBuild(storage);
    const [old, later] = [made(), made(A, OTHER_REQUEST)];
    tab.add(old);
    const before = tab.read();
    const store = open(storage);
    expect(store.forget(REQUEST, old.idempotencyKey, A)).toBe(true);
    expect(tab.read()).toEqual([]);
    tab.write([...before, later]);
    for (const reader of [store, open(storage)]) {
      expect(keys(reader)).toEqual([later.idempotencyKey]);
      expect(reader.standing(A, old.idempotencyKey)).toBe('gone');
    }
    // and its words go from the device with the next load
    open(storage).get(REQUEST, A);
    expect(storage.raw(FINDING_INTENTS_STORAGE_KEY)).not.toContain(old.idempotencyKey);
    expect(storage.raw(FINDING_INTENTS_STORAGE_KEY)).toContain(later.idempotencyKey);
  });

  it('row 17: whatever that tab writes, a send kept by this build is untouched, and theirs is found too', () => {
    const storage = testDevice();
    const tab = earlierBuild(storage);
    const mine = begin(open(storage));
    clock = T0 + 1;
    const theirs = made(A, REQUEST, T0 + 1);
    tab.write([theirs]);
    const store = open(storage);
    // neither is lost: the older is shown first, then the other
    expect(keys(store)).toEqual([mine.idempotencyKey, theirs.idempotencyKey]);
    expect(store.peek(REQUEST, A)?.idempotencyKey).toBe(mine.idempotencyKey);
    store.resolve(REQUEST, mine.idempotencyKey, A);
    expect(store.peek(REQUEST, A)?.idempotencyKey).toBe(theirs.idempotencyKey);
    tab.write([]);
    expect(store.standing(A, theirs.idempotencyKey)).toBe('gone');
    clock = T0;
  });

  it('row 18: the earlier build loads anew and deletes every name of its own it does not know: none of ours', () => {
    const storage = testDevice();
    const mine = begin(open(storage));
    for (const name of storage.keys())
      if (name.startsWith('fixora.technician.')) storage.removeItem(name);
    expect(keys(open(storage))).toEqual([mine.idempotencyKey]);
  });

  it('row 19: a mark goes after 30 days, and only then', () => {
    const storage = testDevice();
    const old = made();
    earlierBuild(storage).add(old);
    open(storage).forget(REQUEST, old.idempotencyKey, A);
    const marks = () => storage.keys().filter((name) => name.startsWith('fixora-technician-gone'));
    expect(marks()).toHaveLength(1);
    clock = T0 + 29 * DAY;
    open(storage).get(REQUEST, A);
    expect(marks()).toHaveLength(1);
    clock = T0 + 31 * DAY;
    open(storage).get(REQUEST, A);
    expect(marks()).toEqual([]);
    clock = T0;
  });

  it('row 20: the record of the queue cannot be read by this build: it goes alone, the entries stay', () => {
    const storage = testDevice();
    const kept = createOfflineQueue(storage, options).enqueue(finding());
    if (kept.kind !== 'queued') throw new Error('expected queued');
    storage.setItem(OFFLINE_QUEUE_STORAGE_KEY, '{not json');
    const told: string[] = [];
    expect(checkLocalState(storage, (why) => told.push(why))).toEqual({
      recordsRemoved: 1,
      changesRemoved: 0,
    });
    expect(told).toEqual(['malformed']);
    expect(createOfflineQueue(storage, options).list(A)).toEqual([kept.operation]);
  });

  it('row 21: an entry this build cannot read is removed and told, never sent; every other one stays', () => {
    const storage = testDevice();
    const queue = createOfflineQueue(storage, options);
    const kept = queue.enqueue(finding());
    if (kept.kind !== 'queued') throw new Error('expected queued');
    const mine = begin(open(storage));
    const name = (store: string) => `fixora-technician-send.v1/${store}/${A}/${ids()}`;
    storage.setItem(name(OFFLINE_QUEUE_STORAGE_KEY), '{"operation_type":"another"}');
    storage.setItem(name(FINDING_INTENTS_STORAGE_KEY), 'not json');
    storage.setItem(name('fixora.technician.unknown.v1'), '{}');
    expect(queue.hasAny()).toBe(true);
    const told: string[] = [];
    expect(checkLocalState(storage, (why) => told.push(why))).toEqual({
      recordsRemoved: 2,
      changesRemoved: 1,
    });
    expect(told.sort()).toEqual(['malformed', 'unknown_key', 'unreadable_operation']);
    expect(queue.list(A)).toEqual([kept.operation]);
    expect(keys(open(storage))).toEqual([mine.idempotencyKey]);
    // and a device that cannot be read has nothing removed
    storage.state.unreadable = true;
    expect(checkLocalState(storage, () => undefined)).toEqual({
      recordsRemoved: 0,
      changesRemoved: 0,
    });
  });
});

describe('signing out', () => {
  it('row 22: everything of the store goes, whoever’s; of the earlier record the random ids stay, no more', () => {
    const storage = testDevice();
    const old = made();
    earlierBuild(storage).add(old);
    const store = open(storage);
    store.forget(REQUEST, old.idempotencyKey, A);
    const other = made(B);
    earlierBuild(storage).add(other);
    begin(store);
    begin(store, B, BODY, OTHER_REQUEST);
    clearFindingIntents(storage);
    const left = [old, other].map((s) => `fixora-technician-ended.v1/${s.idempotencyKey}`);
    expect([...storage.keys()].sort()).toEqual(left.sort());
    expect([storage.text().includes(A), storage.text().includes(B)]).toEqual([false, false]);
    expect([keys(store), keys(store, B)]).toEqual([[], []]);
  });
});

/** An app over a device: the replayer with an API that answers as the test says. */
function app(storage: TestDevice) {
  const queue = createOfflineQueue(storage, options);
  const sent: string[] = [];
  const at: { ownerRead?: () => void; send?: () => void; wait?: () => void } = {};
  const withRenewal = <T>(run: () => Promise<T>) => run();
  const session: { status: 'signed_in' | 'session_expired' } = { status: 'signed_in' };
  let saves = false;
  const replayer = createReplayer({
    api: {
      call: (operation: string, input: { body?: typeof BODY }) => {
        if (operation === 'getOrganizationMemberships') {
          at.ownerRead?.();
          return Promise.resolve({ ok: true, status: 200, data: { user_id: A, memberships: [] } });
        }
        sent.push(input.body?.description ?? '');
        at.send?.();
        return Promise.resolve(
          saves
            ? { ok: true, status: 201, data: {} }
            : { ok: false, failure: { kind: 'network', correlationId: 'n' } },
        );
      },
    } as never,
    session: {
      withRenewal,
      getState: () => session,
      bind: () => ({ withRenewal, current: () => true }),
    },
    queue,
    command: {
      sleep: () => {
        at.wait?.();
        return Promise.resolve();
      },
    },
  });
  const keep = (description: string, subjectId = REQUEST): string => {
    const kept = queue.enqueue(finding(A, description, subjectId));
    if (kept.kind !== 'queued') throw new Error('expected queued');
    return kept.operation.operation_id;
  };
  return {
    queue,
    replayer,
    session,
    sent,
    at,
    keep,
    saves: () => {
      saves = true;
    },
  };
}

describe('a send stopped by what the device or the server says', () => {
  /** One tap on a kept send, as the screens make it; what happens at each moment is the test's. */
  async function tap(
    happens: {
      readonly ownerRead?: (storage: TestDevice, key: string) => void;
      readonly gate?: (storage: TestDevice, key: string) => void;
      readonly wait?: (storage: TestDevice, key: string) => void;
    },
    answer: unknown = { ok: false, failure: { kind: 'network', correlationId: 'n' } },
    renewedTo?: string,
  ) {
    const storage = testDevice();
    const store = open(storage);
    const { idempotencyKey: key } = begin(store);
    const said: string[] = [];
    let person = A;
    let sent = 0;
    const api = {
      call: () => {
        happens.ownerRead?.(storage, key);
        return Promise.resolve({ ok: true, status: 200, data: { user_id: person } });
      },
    } as never;
    const session = {
      current: () => true,
      withRenewal: async <T>(call: () => Promise<T>, expired: (answer: T) => boolean) => {
        const first = await call();
        if (renewedTo === undefined || !expired(first)) return first;
        person = renewedTo;
        return call();
      },
    };
    const refuse: OwnerRefusal = {
      other: () => said.push('other person'),
      failed: () => said.push('failed'),
    };
    const gate = await ownerAllows(
      api,
      session,
      A,
      'c',
      refuse,
      keptSend(
        () => store.standing(A, key),
        (why) => said.push(why),
      ),
    );
    if (gate !== undefined) {
      happens.gate?.(storage, key);
      await runBound(
        gate.session,
        () => {
          sent += 1;
          return Promise.resolve(answer as never);
        },
        {
          sleep: () => {
            happens.wait?.(storage, key);
            return Promise.resolve();
          },
        },
      );
      expect(gate.stopped()).toBe(true);
    }
    storage.state.unreadable = false;
    return { sent, said, kept: keys(open(storage)).includes(key) };
  }
  const unreadable = (storage: TestDevice) => {
    storage.state.unreadable = true;
  };
  const forgotten = (storage: TestDevice, key: string) => {
    open(storage).forget(REQUEST, key, A);
  };

  it('row 30: the device cannot be read before the first try: nothing was sent, and that is said', async () => {
    const stopped = { sent: 0, said: ['unchecked'], kept: true };
    expect(await tap({ ownerRead: unreadable })).toEqual(stopped);
    // the check of the person let it through, the one right before the request does not
    expect(await tap({ gate: unreadable })).toEqual(stopped);
  });

  it('row 30: the device cannot be read after a try without an answer: not confirmed, and still kept', async () => {
    expect(await tap({ wait: unreadable })).toEqual({
      sent: 1,
      said: ['unconfirmed'],
      kept: true,
    });
  });

  it('row 31: gone before or after a try: answered or forgotten elsewhere, with no word about sending', async () => {
    const gone = { said: ['elsewhere'], kept: false };
    expect(await tap({ ownerRead: forgotten })).toEqual({ sent: 0, ...gone });
    expect(await tap({ gate: forgotten })).toEqual({ sent: 0, ...gone });
    expect(await tap({ wait: forgotten })).toEqual({ sent: 1, ...gone });
  });

  it('row 31: another person after a try: the page is read for them, and nothing is said of the send', async () => {
    const expired = {
      ok: false,
      failure: { kind: 'api', status: 401, code: 'AUTH_SESSION_EXPIRED', correlationId: 'e' },
    };
    expect(await tap({}, expired, B)).toEqual({ sent: 1, said: ['other person'], kept: true });
  });
});

describe('the offline replay', () => {
  it('row 23: the device stops being readable between two tries: no further try, and it stays kept', async () => {
    const storage = testDevice();
    const one = app(storage);
    const id = one.keep('First');
    one.at.wait = () => {
      storage.state.unreadable = true;
    };
    // the try that went out may have been taken: it is told as one without an answer
    expect(await one.replayer.replay()).toMatchObject([
      { operationId: id, replay: 'RETRYABLE_FAILURE', settled: { kind: 'unconfirmed' } },
    ]);
    expect(one.sent).toEqual(['First']);
    expect(one.replayer.lastTry(id)).toEqual({ kind: 'unconfirmed' });
    expect(one.queue.standing(A, id)).toBe('unsure');
    // a round that is stopped before its first try tells nothing new and forgets nothing heard
    expect(await one.replayer.replay([id])).toEqual([]);
    expect(one.sent).toEqual(['First']);
    expect(one.replayer.lastTry(id)).toEqual({ kind: 'unconfirmed' });
    storage.state.unreadable = false;
    delete one.at.wait;
    await one.replayer.replay();
    expect(one.sent.length).toBeGreaterThan(1);
  });

  it('row 32: a round that ends without an answer says whether a try of a finding went out', async () => {
    const storage = testDevice();
    const one = app(storage);
    const id = one.keep('First');
    // stopped before the first try: nothing went out
    one.at.ownerRead = () => {
      storage.state.unreadable = true;
    };
    expect(await one.replayer.replay()).toEqual([]);
    expect([one.sent, one.replayer.wentOut(id)]).toEqual([[], false]);
    storage.state.unreadable = false;
    delete one.at.ownerRead;
    // forgotten in another tab after the first try
    one.at.wait = () => {
      createOfflineQueue(storage, options).forget(id, A);
    };
    expect(await one.replayer.replay()).toEqual([]);
    expect([one.sent, one.replayer.wentOut(id)]).toEqual([['First'], true]);
    // the session ends after the first try, and so does everything known of it at a sign-out
    const next = one.keep('Second');
    one.at.wait = () => {
      one.session.status = 'session_expired';
    };
    expect(await one.replayer.replay()).toEqual([]);
    expect([one.sent, one.replayer.wentOut(next)]).toEqual([['First', 'Second'], true]);
    one.replayer.clear();
    expect(one.replayer.wentOut(next)).toBe(false);
    // an answer that is told leaves nothing open
    one.session.status = 'signed_in';
    delete one.at.wait;
    one.saves();
    expect(await one.replayer.replay()).toMatchObject([{ replay: 'COMMITTED' }]);
    expect(one.replayer.wentOut(next)).toBe(false);
  });

  it('row 24: Send now for one finding leaves the other ones; the app’s own round sends them all', async () => {
    const one = app(testDevice());
    one.saves();
    one.keep('First');
    clock = T0 + 1;
    const second = one.keep('Second', OTHER_REQUEST);
    clock = T0;
    await one.replayer.replay([second]);
    expect(one.sent).toEqual(['Second']);
    await one.replayer.replay();
    expect(one.sent).toEqual(['Second', 'First']);
  });

  it('row 24: the same through the gate the app puts around the replayer', async () => {
    const one = app(testDevice());
    one.saves();
    one.keep('First');
    clock = T0 + 1;
    const second = one.keep('Second', OTHER_REQUEST);
    clock = T0;
    const { replayer } = createReplayGate({
      replayer: one.replayer,
      isStale: () => false,
      report: () => undefined,
    });
    await replayer.replay([second]);
    expect(one.sent).toEqual(['Second']);
    await replayer.replay([]);
    expect(one.sent).toEqual(['Second']);
    await replayer.replay();
    expect(one.sent).toEqual(['Second', 'First']);
  });

  it('row 25: a tap during the app’s own round joins it, or has its own round when that one never came to it', async () => {
    const one = app(testDevice());
    one.keep('First');
    clock = T0 + 1;
    const second = one.keep('Second', OTHER_REQUEST);
    clock = T0;
    // the round stops at the first one, which gets no answer
    const round = one.replayer.replay();
    await Promise.all([round, one.replayer.replay([second])]);
    expect(new Set(one.sent)).toEqual(new Set(['First', 'Second']));
    const before = one.sent.length;
    const again = one.replayer.replay([second]);
    await Promise.all([again, one.replayer.replay([second])]);
    // joined: the tries of one round, not of two
    expect(one.sent.length - before).toBe(one.sent.filter((d) => d === 'Second').length / 2);
  });

  it('row 26: the connection is back while a tap is being sent: the app’s own round follows it', async () => {
    const one = app(testDevice());
    one.saves();
    const first = one.keep('First');
    clock = T0 + 1;
    one.keep('Second', OTHER_REQUEST);
    clock = T0;
    const tap = one.replayer.replay([first]);
    await Promise.all([tap, one.replayer.replay()]);
    expect(one.sent).toEqual(['First', 'Second']);
  });

  it('row 27: answered while the device cannot be read or written: this page does not send it again', async () => {
    const storage = testDevice();
    const one = app(storage);
    one.saves();
    one.keep('First');
    one.at.send = () => {
      storage.state.unreadable = true;
      storage.state.refusesWrites = true;
    };
    await one.replayer.replay();
    await one.replayer.replay();
    expect(one.sent).toEqual(['First']);
    storage.state.unreadable = false;
    storage.state.refusesWrites = false;
    expect(one.queue.list(A)).toEqual([]);
    expect(createOfflineQueue(storage, options).list(A)).toEqual([]);
  });

  it('row 28: a finding kept while nothing can be read is not taken, and the next one is', () => {
    const storage = testDevice();
    const one = app(storage);
    storage.state.unreadable = true;
    expect(one.queue.enqueue(finding())).toEqual({ kind: 'unreadable' });
    storage.state.unreadable = false;
    expect(one.queue.list(A)).toEqual([]);
    expect(one.queue.enqueue(finding()).kind).toBe('queued');
  });
});
