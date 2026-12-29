import type { SessionState, SessionStatus } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import { createActionIntentStore } from './action-intents';
import { createFindingIntentStore } from './finding-intents';
import { createIntentStore } from './pending-intents';
import { beginStep } from './profile-onboarding';
import { followSignIns, stillStored, storedOutcome, thisPage } from './shown-send';

const A = 'user-a';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const TECH = 'abcdef12-3333-4333-8333-333333333333';
const BODY = {
  expected_version: 3,
  description: 'A worn valve.',
  observed_at: '2030-01-05T15:00:00.000Z',
  supersedes_finding_id: null,
};

/** One device: what every tab of the browser reads and writes. */
function device() {
  const values = new Map<string, string>();
  const state = { refusesWrites: false, unreadable: false };
  return {
    state,
    getItem: (key: string) => {
      if (state.unreadable) throw new Error('SecurityError');
      return values.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (state.refusesWrites) throw new Error('QuotaExceededError');
      values.set(key, value);
    },
  };
}
let made = 0;
const options = {
  now: () => 1000,
  generateId: () => `aaaaaaaa-aaaa-4aaa-8aaa-${String((made += 1)).padStart(12, '0')}`,
};

const B = 'user-b';
/** The three stores as one tab sees them, for whoever is signed in there. */
const SHARED = {
  offers: (
    storage: ReturnType<typeof device>,
    now: () => number,
    openedAt: number,
    sends?: Set<string>,
  ) => {
    const store = createIntentStore(storage, {
      ...options,
      now,
      openedAt,
      ...(sends && { sends }),
    });
    return {
      begin: (who: string) => store.begin('offer-1', who, 'accept')?.idempotencyKey,
      load: (who: string) => store.get('offer-1', who)?.idempotencyKey,
      press: (who: string) => store.peek('offer-1', who)?.idempotencyKey,
      forget: (who: string, key: string) => {
        store.resolve('offer-1', who, key);
      },
    };
  },
  visits: (
    storage: ReturnType<typeof device>,
    now: () => number,
    openedAt: number,
    sends?: Set<string>,
  ) => {
    const store = createActionIntentStore(storage, {
      ...options,
      now,
      openedAt,
      ...(sends && { sends }),
    });
    return {
      begin: (who: string) => {
        const begun = store.begin('visit-1', who, 'cancel', {});
        return begun.kind === 'intent' ? begun.intent.idempotencyKey : undefined;
      },
      load: (who: string) => store.get('visit-1', who)?.idempotencyKey,
      press: (who: string) => store.peek('visit-1', who)?.idempotencyKey,
      forget: (who: string, key: string) => {
        store.resolve('visit-1', who, key);
      },
    };
  },
  jobs: (
    storage: ReturnType<typeof device>,
    now: () => number,
    openedAt: number,
    sends?: Set<string>,
  ) => {
    const store = createFindingIntentStore(storage, {
      ...options,
      now,
      openedAt,
      ...(sends && { sends }),
    });
    return {
      begin: (who: string) => {
        const begun = store.begin(REQUEST, who, WORK_ORDER, 'record', BODY);
        return begun.kind === 'intent' ? begun.intent.idempotencyKey : undefined;
      },
      load: (who: string) => store.get(REQUEST, who)?.idempotencyKey,
      press: (who: string) => store.peek(REQUEST, who)?.idempotencyKey,
      forget: (_who: string, key: string) => {
        store.resolve(REQUEST, key);
      },
    };
  },
};

describe.each(Object.entries(SHARED))('two people, two tabs of one device: %s', (_name, open) => {
  let clock = 0;
  const now = () => clock;

  it('the old page of one person leaves the send another person made since: pressed, sent, forgotten or read again', () => {
    const storage = device();
    clock = 100;
    const old = open(storage, now, 100);
    old.load(A);
    // A signed out and B signed in, in another tab; B's send gets no answer
    clock = 200;
    const theirs = open(storage, now, 200);
    const key = theirs.begin(B) ?? '';
    clock = 300;
    expect(old.press(A)).toBeUndefined();
    expect(theirs.press(B)).toBe(key);
    old.forget(A, 'aaaaaaaa-aaaa-4aaa-8aaa-ffffffffffff');
    expect(theirs.press(B)).toBe(key);
    // the old page still reads as A for a moment: B's send is newer than the page
    expect(old.load(A)).toBeUndefined();
    expect(theirs.press(B)).toBe(key);
    // both have a send for the same thing: each keeps their own
    const mine = old.begin(A) ?? '';
    expect(mine).not.toBe(key);
    expect([old.press(A), theirs.press(B)]).toEqual([mine, key]);
    old.forget(A, mine);
    expect([old.press(A), theirs.press(B)]).toEqual([undefined, key]);
    // and B's is there after a reload
    expect(open(storage, now, 400).load(B)).toBe(key);
  });

  it('a page opened later removes what another person left, and shows and reuses nothing of it', () => {
    const storage = device();
    clock = 100;
    const key = open(storage, now, 50).begin(A) ?? '';
    clock = 300;
    const next = open(storage, now, 200);
    // a button alone removes nothing, however old it is
    expect(next.press(B)).toBeUndefined();
    expect(open(storage, now, 200).press(A)).toBe(key);
    expect(next.load(B)).toBeUndefined();
    expect(open(storage, now, 200).load(A)).toBeUndefined();
    expect(next.begin(B)).not.toBe(key);
  });

  it('another person signs in on the same page: what the page made for the one before goes', () => {
    const storage = device();
    clock = 200;
    const page = open(storage, now, 100);
    const key = page.begin(A) ?? '';
    expect(page.load(B)).toBeUndefined();
    expect(open(storage, now, 100).press(A)).toBeUndefined();
    expect(page.begin(B)).not.toBe(key);
  });

  it('another person signs in on the same page, and another screen of it is loaded: the same', () => {
    const storage = device();
    clock = 200;
    const sends = new Set<string>();
    open(storage, now, 100, sends).begin(A);
    expect(open(storage, now, 100, sends).load(B)).toBeUndefined();
    expect(open(storage, now, 100).press(A)).toBeUndefined();
  });

  it('what another person left while the device’s clock was ahead does not stay for ever', () => {
    const storage = device();
    clock = 9000;
    const key = open(storage, now, 50).begin(A) ?? '';
    clock = 300;
    const next = open(storage, now, 200);
    expect(next.press(B)).toBeUndefined();
    expect(open(storage, now, 200).press(A)).toBe(key);
    expect(next.load(B)).toBeUndefined();
    expect(open(storage, now, 200).press(A)).toBeUndefined();
  });

  it('a send made in the very moment of another tab’s read stays', () => {
    const storage = device();
    clock = 300;
    const key = open(storage, now, 250).begin(B);
    expect(open(storage, now, 200).load(A)).toBeUndefined();
    expect(open(storage, now, 250).press(B)).toBe(key);
  });

  it('a send the device took, and could not be read back at once, is on the device all the same', () => {
    const storage = device();
    clock = 100;
    const tab = open(storage, now, 50);
    const write = storage.setItem;
    storage.setItem = (key, value) => {
      write(key, value);
      storage.state.unreadable = true;
    };
    const key = tab.begin(A) ?? '';
    storage.setItem = write;
    storage.state.unreadable = false;
    open(storage, now, 60).forget(A, key);
    expect(tab.press(A)).toBeUndefined();
  });
});

/** The three stores, each as one tab sees it: begin a send, read it, forget it. */
const STORES = {
  offers: (storage: ReturnType<typeof device>) => {
    const store = createIntentStore(storage, options);
    return {
      begin: () => store.begin('offer-1', A, 'accept')?.idempotencyKey,
      get: () => store.get('offer-1', A)?.idempotencyKey,
      forget: (key: string) => {
        store.resolve('offer-1', A, key);
      },
    };
  },
  visits: (storage: ReturnType<typeof device>) => {
    const store = createActionIntentStore(storage, options);
    return {
      begin: () => {
        const begun = store.begin('visit-1', A, 'cancel', {});
        return begun.kind === 'intent' ? begun.intent.idempotencyKey : undefined;
      },
      get: () => store.get('visit-1', A)?.idempotencyKey,
      forget: (key: string) => {
        store.resolve('visit-1', A, key);
      },
    };
  },
  jobs: (storage: ReturnType<typeof device>) => {
    const store = createFindingIntentStore(storage, options);
    return {
      begin: () => {
        const begun = store.begin(REQUEST, A, WORK_ORDER, 'record', BODY);
        return begun.kind === 'intent' ? begun.intent.idempotencyKey : undefined;
      },
      get: () => store.get(REQUEST, A)?.idempotencyKey,
      forget: (key: string) => {
        store.resolve(REQUEST, key);
      },
    };
  },
};

describe.each(Object.entries(STORES))('two tabs of one device: %s', (_name, open) => {
  it('a send forgotten in the other tab does not come back from this tab’s memory', () => {
    const storage = device();
    const [one, two] = [open(storage), open(storage)];
    const key = one.begin() ?? '';
    expect(two.get()).toBe(key);
    two.forget(key);
    expect(one.get()).toBeUndefined();
    // something new is a new send
    expect(one.begin()).not.toBe(key);
  });

  it('an older send does not come back once the one that replaced it was answered', () => {
    const storage = device();
    const [one, two] = [open(storage), open(storage)];
    two.forget(one.begin() ?? '');
    const second = two.begin() ?? '';
    expect(one.get()).toBe(second);
    two.forget(second);
    expect(one.get()).toBeUndefined();
  });

  it('a send the device refused to keep lives in this tab’s memory', () => {
    const storage = device();
    storage.state.refusesWrites = true;
    const one = open(storage);
    const key = one.begin();
    expect(key).toBeDefined();
    expect(one.get()).toBe(key);
    storage.state.refusesWrites = false;
    expect(one.get()).toBe(key);
  });

  it('a kept send is not lost while the storage cannot be read: the same key is used again', () => {
    const storage = device();
    const one = open(storage);
    const key = one.begin();
    storage.state.unreadable = true;
    expect(one.get()).toBe(key);
    expect(one.begin()).toBe(key);
  });

  it('a send read after a reload is not lost while the storage cannot be read, and not brought back', () => {
    const storage = device();
    const key = open(storage).begin() ?? '';
    const reloaded = open(storage);
    expect(reloaded.get()).toBe(key);
    storage.state.unreadable = true;
    expect(reloaded.get()).toBe(key);
    storage.state.unreadable = false;
    open(storage).forget(key);
    expect(reloaded.get()).toBeUndefined();
  });
});

describe('forgetting says the truth', () => {
  const jobs = (storage: ReturnType<typeof device>) => {
    const store = createFindingIntentStore(storage, options);
    return {
      begin: () => store.begin(REQUEST, A, WORK_ORDER, 'record', BODY),
      get: () => store.get(REQUEST, A)?.idempotencyKey,
      forget: (key: string) => store.forget(REQUEST, key),
    };
  };
  const visits = (storage: ReturnType<typeof device>) => {
    const store = createActionIntentStore(storage, options);
    return {
      begin: () => store.begin('visit-1', A, 'cancel', {}),
      get: () => store.get('visit-1', A)?.idempotencyKey,
      forget: (key: string) => store.forget('visit-1', A, key),
    };
  };
  const begin = (store: ReturnType<typeof jobs> | ReturnType<typeof visits>): string => {
    const begun = store.begin();
    if (begun.kind !== 'intent') throw new Error('expected a send');
    return begun.intent.idempotencyKey;
  };

  it.each([
    ['jobs', jobs],
    ['visits', visits],
  ] as const)('%s: a refused or unreadable device still keeps and shows it', (_name, open) => {
    const storage = device();
    const store = open(storage);
    const key = begin(store);
    storage.state.refusesWrites = true;
    expect([store.forget(key), store.get()]).toEqual([false, key]);
    storage.state.refusesWrites = false;
    storage.state.unreadable = true;
    expect([store.forget(key), store.get()]).toEqual([false, key]);
    storage.state.unreadable = false;
    expect([store.forget(key), store.get()]).toEqual([true, undefined]);
  });

  it.each([
    ['jobs', jobs],
    ['visits', visits],
  ] as const)('%s: one the device never kept can always be forgotten', (_name, open) => {
    const storage = device();
    storage.state.refusesWrites = true;
    storage.state.unreadable = true;
    const store = open(storage);
    const key = begin(store);
    expect(store.get()).toBe(key);
    expect([store.forget(key), store.get()]).toEqual([true, undefined]);
  });
});

describe('a button means the send its screen shows', () => {
  const one = { idempotencyKey: 'one' };
  it('only the send shown is sent or removed', () => {
    expect(stillStored(one, 'one')).toBe(one);
    expect(stillStored(one, 'two')).toBeUndefined();
    expect(stillStored(one, undefined)).toBeUndefined();
    expect(stillStored(undefined, 'one')).toBeUndefined();
  });

  it('after a new read the page shows the stored send, never one replaced or forgotten elsewhere', () => {
    const shown = { kind: 'pending' as const, intent: one, notTaken: true };
    const two = { idempotencyKey: 'two' };
    expect(storedOutcome(shown, one)).toBe(shown);
    expect(storedOutcome(shown, two)).toEqual({ kind: 'pending', intent: two, initial: true });
    expect(storedOutcome(shown, undefined)).toBeUndefined();
    const settled = { kind: 'settled' as const };
    expect(storedOutcome(settled, undefined)).toBe(settled);
  });

  it('an old profile screen neither drops nor replaces the step a newer screen has sent', () => {
    const store = createActionIntentStore(device(), options);
    const newer = beginStep(store, A, 'profile_submit', TECH, 4);
    expect(beginStep(store, A, 'profile_submit', TECH, 3)).toBeUndefined();
    expect(store.get(`profile_submit:${TECH}`, A)).toEqual(newer);
    // the other way round, the step of an earlier version is over and makes room
    expect(beginStep(store, A, 'profile_submit', TECH, 5)?.payload).toEqual({
      expected_version: 5,
    });
  });
});

describe('a sign-in on an open page counts as opening it', () => {
  function session(first: SessionStatus) {
    let state: SessionState = { status: first };
    const listeners = new Set<(state: SessionState) => void>();
    return {
      getState: () => state,
      subscribe: (listener: (state: SessionState) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      to: (status: SessionStatus) => {
        state = { status };
        for (const listener of listeners) listener(state);
      },
    };
  }

  it('from the sign-in page or over an ended session, and not when the page takes its session up again', () => {
    const opened = thisPage().openedAt;
    let clock = opened + 1000;
    const page = session('restoring');
    const stop = followSignIns(page, () => clock);
    page.to('signed_in');
    expect(thisPage().openedAt).toBe(opened);
    page.to('unavailable');
    page.to('signed_in');
    expect(thisPage().openedAt).toBe(opened);
    page.to('session_expired');
    expect(thisPage().openedAt).toBe(opened);
    page.to('signed_in');
    expect(thisPage().openedAt).toBe(opened + 1000);
    clock = opened + 2000;
    page.to('signed_out');
    page.to('signing_in');
    page.to('signed_in');
    expect(thisPage().openedAt).toBe(opened + 2000);
    // a clock set back never makes the page older
    clock = opened;
    page.to('signing_in');
    page.to('signed_in');
    expect(thisPage().openedAt).toBe(opened + 2000);
    stop();
  });

  it.each(Object.entries(SHARED))('a store already made follows it: %s', (_name, open) => {
    const storage = device();
    const start = thisPage().openedAt;
    let clock = start + 10;
    const now = () => clock;
    // somebody else's tab sent this after the page was opened, and got no answer
    const theirs = open(storage, now, start + 5);
    const key = theirs.begin(B);
    const facts = { openedAt: start };
    const mine = openLive[_name as keyof typeof openLive](storage, now, facts);
    clock = start + 20;
    mine(A);
    expect(theirs.press(B)).toBe(key);
    facts.openedAt = start + 15;
    mine(A);
    expect(open(storage, now, start).press(B)).toBeUndefined();
  });
});

/** The load of one store that is handed the page itself, as the stores of the device are. */
const openLive = {
  offers: (storage: ReturnType<typeof device>, now: () => number, page: { openedAt: number }) => {
    const store = createIntentStore(storage, live(now, page));
    return (who: string) => store.get('offer-1', who);
  },
  visits: (storage: ReturnType<typeof device>, now: () => number, page: { openedAt: number }) => {
    const store = createActionIntentStore(storage, live(now, page));
    return (who: string) => store.get('visit-1', who);
  },
  jobs: (storage: ReturnType<typeof device>, now: () => number, page: { openedAt: number }) => {
    const store = createFindingIntentStore(storage, live(now, page));
    return (who: string) => store.get(REQUEST, who);
  },
};
function live(now: () => number, page: { openedAt: number }) {
  return {
    now,
    get openedAt() {
      return page.openedAt;
    },
  };
}
