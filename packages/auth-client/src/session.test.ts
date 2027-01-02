import { describe, expect, it, vi } from 'vitest';

import { createFixtureSignInProvider, fixtureSubject } from './adapters/fixture.js';
import { DESTINATION_KEY, createDestinationStore, isSafePath } from './destination.js';
import type { SignInProvider } from './port.js';
import { SessionChangedError, createSessionController } from './session.js';

function memoryStorage(): Map<string, string> & {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
} {
  const map = new Map<string, string>();
  return Object.assign(map, {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  });
}

const TOKEN = 'fixture-0123456789abcdef';

describe('session controller with the fixture adapter', () => {
  it('signs in, hands out the credential, and signs out clearing storage and the deep link (AC-12)', async () => {
    const storage = memoryStorage();
    const destinations = createDestinationStore(storage);
    const controller = createSessionController({
      provider: createFixtureSignInProvider(storage),
      destinations,
    });
    expect((await controller.restore()).status).toBe('signed_out');
    expect(await controller.credential()).toBeUndefined();
    expect(await controller.signIn({ method: 'fixture', token: TOKEN })).toEqual({
      kind: 'signed_in',
    });
    expect(controller.getState().status).toBe('signed_in');
    expect(await controller.credential()).toBe(TOKEN);
    destinations.remember('/households/abc');
    let cleaned = 0;
    controller.onSignOut(() => {
      cleaned += 1;
    });
    await controller.signOut();
    expect(controller.getState()).toEqual({ status: 'signed_out', signedOutByUser: true }); // review finding C
    expect(await controller.credential()).toBeUndefined();
    expect(storage.size).toBe(0);
    expect(cleaned).toBe(1);
  });

  it('restores a session from the tab storage after a reload', async () => {
    const storage = memoryStorage();
    await createFixtureSignInProvider(storage).signIn({ method: 'fixture', token: TOKEN });
    const controller = createSessionController({ provider: createFixtureSignInProvider(storage) });
    expect((await controller.restore()).status).toBe('signed_in');
  });

  it('refuses a token outside the fixture grammar and a method the adapter lacks', async () => {
    const controller = createSessionController({
      provider: createFixtureSignInProvider(memoryStorage()),
    });
    await controller.restore();
    expect(await controller.signIn({ method: 'fixture', token: 'not a token' })).toEqual({
      kind: 'failed',
      reason: 'invalid',
    });
    expect(await controller.signIn({ method: 'passkey' })).toEqual({
      kind: 'failed',
      reason: 'not_supported',
    });
    expect(controller.getState().status).toBe('signed_out');
  });

  it('marks an expired session without signing out, and a provider outage neither signs in nor out (AC-08)', async () => {
    let available = true;
    const provider: SignInProvider = {
      name: 'scripted',
      methods: ['password'],
      oauthProviders: [],
      contentSecurityOrigins: { connect: [], frame: [], script: [] },
      restore: () => Promise.resolve('signed_in'),
      signIn: () =>
        available ? Promise.resolve({ kind: 'signed_in' }) : Promise.reject(new Error('down')),
      credential: () => Promise.resolve('cred'),
      signOut: () => Promise.reject(new Error('down')),
    };
    const controller = createSessionController({ provider });
    await controller.restore();
    const seen: string[] = [];
    controller.subscribe((state) => seen.push(state.status));
    controller.markExpired();
    expect(controller.getState().status).toBe('session_expired');
    available = false;
    expect(await controller.signIn({ method: 'password', email: 'e', password: 'p' })).toEqual({
      kind: 'failed',
      reason: 'unavailable',
    });
    expect(controller.getState().status).toBe('session_expired');
    await controller.signOut(); // the provider failing never keeps the person signed in
    expect(controller.getState().status).toBe('signed_out');
    // re-authenticating from session_expired never passes through signing_in (review finding A)
    expect(seen).toEqual(['session_expired', 'signing_out', 'signed_out']);
  });
});

describe('destination store', () => {
  it.each(['/home', '/households/1?x=1#y'])('keeps the same-origin path %s', (path) => {
    expect(isSafePath(path)).toBe(true);
  });

  it.each(['https://evil.test/', '//evil.test', '/\\evil.test', 'home', '/a\nb', ''])(
    'refuses %j',
    (path) => {
      expect(isSafePath(path)).toBe(false);
    },
  );

  it('takes the remembered path once and ignores a tampered value', () => {
    const storage = memoryStorage();
    const store = createDestinationStore(storage);
    store.remember('/households/abc');
    expect(store.take()).toBe('/households/abc');
    expect(store.take()).toBeUndefined();
    storage.setItem(DESTINATION_KEY, '//evil.test');
    expect(store.take()).toBeUndefined();
  });
});

describe('passkey registration through the controller', () => {
  const scripted = (registered: { calls: number }, capable = true): SignInProvider => ({
    name: 'scripted',
    methods: ['passkey'],
    oauthProviders: [],
    contentSecurityOrigins: { connect: [], frame: [], script: [] },
    restore: () => Promise.resolve('signed_out'),
    signIn: () => Promise.resolve({ kind: 'signed_in' }),
    ...(capable
      ? {
          registerPasskey: () => {
            registered.calls += 1;
            return Promise.resolve({ kind: 'registered' } as const);
          },
        }
      : {}),
    credential: () => Promise.resolve('c'),
    signOut: () => Promise.resolve(),
  });

  it('is refused while signed out, delegated while signed in, and not supported without the capability', async () => {
    const seen = { calls: 0 };
    const controller = createSessionController({ provider: scripted(seen) });
    await controller.restore();
    expect(await controller.registerPasskey()).toEqual({ kind: 'failed', reason: 'not_supported' });
    await controller.signIn({ method: 'passkey' });
    expect(await controller.registerPasskey()).toEqual({ kind: 'registered' });
    expect(seen.calls).toBe(1);

    const bare = createSessionController({
      provider: scripted(seen, false),
    });
    await bare.signIn({ method: 'passkey' });
    expect(await bare.registerPasskey()).toEqual({ kind: 'failed', reason: 'not_supported' });
  });
});

describe('session renewal (FIX-HO-001 review 2)', () => {
  type Answer = 'ok' | 'expired';
  function provider(restores: ('signed_in' | 'signed_out' | 'unavailable')[]) {
    const calls = { restore: 0 };
    const value: SignInProvider = {
      name: 'scripted',
      methods: ['email_code'],
      oauthProviders: [],
      contentSecurityOrigins: { connect: [], frame: [], script: [] },
      restore: () => {
        calls.restore += 1;
        return Promise.resolve(restores.shift() ?? 'signed_out');
      },
      signIn: () => Promise.resolve({ kind: 'signed_in' }),
      // the same named person throughout: these tests are about the renewal mechanics
      subject: () => 'user-a',
      credential: () => Promise.resolve('c'),
      signOut: () => Promise.resolve(),
    };
    return { value, calls };
  }
  const expired = (answer: Answer) => answer === 'expired';

  async function signedIn(restores: ('signed_in' | 'signed_out' | 'unavailable')[]) {
    const { value, calls } = provider(['signed_in', ...restores]);
    const controller = createSessionController({ provider: value });
    await controller.restore();
    calls.restore = 0;
    return { controller, calls };
  }

  it('renews once and resends once: a renewed session never reaches the expired state', async () => {
    const { controller, calls } = await signedIn(['signed_in']);
    const answers: Answer[] = ['expired', 'ok'];
    let sent = 0;
    const result = await controller.withRenewal(() => {
      sent += 1;
      return Promise.resolve(answers.shift() ?? 'expired');
    }, expired);
    expect(result).toBe('ok');
    expect(sent).toBe(2);
    expect(calls.restore).toBe(1);
    expect(controller.getState().status).toBe('signed_in');
  });

  it('marks the session expired when the provider cannot renew it, without resending', async () => {
    const { controller, calls } = await signedIn(['signed_out']);
    let sent = 0;
    const result = await controller.withRenewal(() => {
      sent += 1;
      return Promise.resolve<Answer>('expired');
    }, expired);
    expect(result).toBe('expired');
    expect(sent).toBe(1);
    expect(calls.restore).toBe(1);
    expect(controller.getState().status).toBe('session_expired');
  });

  it('never loops: still expired after the renewal and the one resend marks it expired', async () => {
    const { controller, calls } = await signedIn(['signed_in', 'signed_in', 'signed_in']);
    let sent = 0;
    await controller.withRenewal(() => {
      sent += 1;
      return Promise.resolve<Answer>('expired');
    }, expired);
    expect(sent).toBe(2);
    expect(calls.restore).toBe(1);
    expect(controller.getState().status).toBe('session_expired');
  });

  describe('a step that needs a recent sign-in (ADR-0014 decision 2)', () => {
    const tooOld = (answer: Answer) => (answer === 'expired' ? 'recent_sign_in' : false);
    const refused = () => Promise.resolve<Answer>('expired');

    it('asks for a sign-in again and says that the person is still signed in', async () => {
      const { controller } = await signedIn(['signed_in']);
      await controller.withRenewal(refused, tooOld);
      expect(controller.getState()).toEqual({ status: 'session_expired', confirmOnly: true });
    });

    it('a provider that says the session is gone makes it an ended session; an outage does not', async () => {
      const gone = await signedIn(['signed_out']);
      await gone.controller.withRenewal(refused, tooOld);
      expect(gone.controller.getState()).toEqual({ status: 'session_expired' });
      const outage = await signedIn(['unavailable']);
      await outage.controller.withRenewal(refused, tooOld);
      expect(outage.controller.getState().confirmOnly).toBe(true);
    });

    it('a sign-out in another tab meanwhile ends it, and a new sign-in clears it', async () => {
      const { controller } = await signedIn([]);
      const seen: (boolean | undefined)[] = [];
      controller.subscribe((state) => seen.push(state.confirmOnly));
      controller.markExpired('recent_sign_in');
      controller.endedElsewhere();
      expect(controller.getState()).toEqual({ status: 'session_expired' });
      expect(seen).toEqual([true, undefined]);
      await controller.restore();
      expect(controller.getState().confirmOnly).toBeUndefined();
    });
  });

  it('leaves a call that was not refused alone, and shares one renewal between concurrent calls', async () => {
    const { controller, calls } = await signedIn(['signed_in']);
    expect(await controller.withRenewal(() => Promise.resolve<Answer>('ok'), expired)).toBe('ok');
    expect(calls.restore).toBe(0);
    const first = new Map<number, Answer>();
    const run = (id: number) =>
      controller.withRenewal(() => {
        const seen = first.get(id);
        first.set(id, 'ok');
        return Promise.resolve<Answer>(seen === undefined ? 'expired' : 'ok');
      }, expired);
    expect(await Promise.all([run(1), run(2)])).toEqual(['ok', 'ok']);
    expect(calls.restore).toBe(1);
  });
});

describe('a different person signing in over an expired session (FIX-HO-001 review 16)', () => {
  function withPeople(people: (string | undefined)[]) {
    let current: string | undefined;
    const value: SignInProvider = {
      name: 'scripted',
      methods: ['email_code'],
      oauthProviders: [],
      contentSecurityOrigins: { connect: [], frame: [], script: [] },
      restore: () => {
        current = people.shift();
        return Promise.resolve('signed_in');
      },
      signIn: () => {
        current = people.shift();
        return Promise.resolve({ kind: 'signed_in' });
      },
      subject: () => current,
      credential: () => Promise.resolve('c'),
      signOut: () => Promise.resolve(),
    };
    return value;
  }
  const request = { method: 'email_code', step: 'confirm', code: '1' } as const;

  it('runs the sign-out cleanups, drops the deep link and bumps the epoch', async () => {
    const storage = memoryStorage();
    const destinations = createDestinationStore(storage);
    const controller = createSessionController({
      provider: withPeople(['user-a', 'user-b']),
      destinations,
    });
    await controller.restore();
    let cleaned = 0;
    controller.onSignOut(() => {
      cleaned += 1;
    });
    destinations.remember('/households/a');
    controller.markExpired();
    await controller.signIn(request);
    expect(cleaned).toBe(1);
    expect(destinations.take()).toBeUndefined();
    expect(controller.getState()).toEqual({ status: 'signed_in', epoch: 1 });
  });

  it('keeps the screen only when the provider names the same person on both sides (fail closed, FIX-AUTH-CLIENT-RENEWAL-SUBJECT)', async () => {
    const cases: [(string | undefined)[], boolean][] = [
      [['user-a', 'user-a'], false],
      [['user-a', 'user-b'], true],
      [[undefined, 'user-b'], true],
      [['user-a', undefined], true],
      [[undefined, undefined], true],
    ];
    for (const [people, changed] of cases) {
      const storage = memoryStorage();
      const destinations = createDestinationStore(storage);
      const controller = createSessionController({ provider: withPeople(people), destinations });
      await controller.restore();
      let cleaned = 0;
      controller.onSignOut(() => {
        cleaned += 1;
      });
      destinations.remember('/households/a');
      controller.markExpired();
      await controller.signIn(request);
      expect(cleaned, String(people)).toBe(changed ? 1 : 0);
      expect(destinations.take() === undefined, String(people)).toBe(changed);
      expect(controller.getState(), String(people)).toEqual(
        changed ? { status: 'signed_in', epoch: 1 } : { status: 'signed_in' },
      );
    }
  });
});

describe('one comparison for every way into signed_in (FIX-AUTH-CLIENT-RENEWAL-SUBJECT)', () => {
  type Answer = 'ok' | 'expired';
  const expired = (answer: Answer) => answer === 'expired';
  const request = { method: 'email_code', step: 'confirm', code: '1' } as const;

  /**
   * A provider whose subject is set by each restore and sign-in from `people` in order; a restore
   * answers `signed_in` unless `restores` says otherwise. `gate` holds a restore until released.
   */
  function scripted(people: (string | undefined)[]) {
    let current: string | undefined;
    const calls = { restore: 0 };
    let hold: Promise<void> | undefined;
    const value: SignInProvider = {
      name: 'scripted',
      methods: ['email_code'],
      oauthProviders: [],
      contentSecurityOrigins: { connect: [], frame: [], script: [] },
      restore: async () => {
        calls.restore += 1;
        if (hold !== undefined) await hold;
        current = people.shift();
        return 'signed_in';
      },
      signIn: () => {
        current = people.shift();
        return Promise.resolve({ kind: 'signed_in' });
      },
      subject: () => current,
      credential: () => Promise.resolve('c'),
      signOut: () => Promise.resolve(),
    };
    return {
      value,
      calls,
      holdNext(): () => void {
        let release = (): void => undefined;
        hold = new Promise<void>((resolve) => {
          release = () => {
            hold = undefined;
            resolve();
          };
        });
        return release;
      },
    };
  }

  async function signedIn(people: (string | undefined)[]) {
    const provider = scripted(people);
    const storage = memoryStorage();
    const destinations = createDestinationStore(storage);
    const controller = createSessionController({ provider: provider.value, destinations });
    await controller.restore();
    provider.calls.restore = 0;
    const counts = { cleaned: 0 };
    controller.onSignOut(() => {
      counts.cleaned += 1;
    });
    return { controller, destinations, counts, provider };
  }

  function sender(answers: Answer[]) {
    const sent = { count: 0 };
    const call = () => {
      sent.count += 1;
      return Promise.resolve<Answer>(answers.shift() ?? 'expired');
    };
    return { sent, call };
  }

  it('a renewal that signs in another person: ONE send, the first answer, still signed in, cleanups once, the deep link gone, a new epoch', async () => {
    const { controller, destinations, counts } = await signedIn(['user-a', 'user-b']);
    destinations.remember('/jobs/1');
    const { sent, call } = sender(['expired', 'ok']);
    expect(await controller.withRenewal(call, expired)).toBe('expired');
    expect(sent.count).toBe(1);
    expect(counts.cleaned).toBe(1);
    expect(destinations.take()).toBeUndefined();
    expect(controller.getState()).toEqual({ status: 'signed_in', epoch: 1 });
  });

  it('a renewal that cannot name the person on either side fails closed the same way', async () => {
    for (const people of [
      ['user-a', undefined],
      [undefined, 'user-b'],
      [undefined, undefined],
    ]) {
      const { controller, counts } = await signedIn(people);
      const { sent, call } = sender(['expired', 'ok']);
      expect(await controller.withRenewal(call, expired), String(people)).toBe('expired');
      expect(sent.count, String(people)).toBe(1);
      expect(counts.cleaned, String(people)).toBe(1);
      expect(controller.getState(), String(people)).toEqual({ status: 'signed_in', epoch: 1 });
    }
  });

  it('a renewal of the same named person resends once and keeps the screen', async () => {
    const { controller, counts } = await signedIn(['user-a', 'user-a']);
    const { sent, call } = sender(['expired', 'ok']);
    expect(await controller.withRenewal(call, expired)).toBe('ok');
    expect(sent.count).toBe(2);
    expect(counts.cleaned).toBe(0);
    expect(controller.getState()).toEqual({ status: 'signed_in' });
  });

  it('concurrent calls share one renewal to another person: one restore, one cleanup, one epoch, no resend', async () => {
    const { controller, counts, provider } = await signedIn(['user-a', 'user-b']);
    const first = sender(['expired', 'ok']);
    const second = sender(['expired', 'ok']);
    const answers = await Promise.all([
      controller.withRenewal(first.call, expired),
      controller.withRenewal(second.call, expired),
    ]);
    expect(answers).toEqual(['expired', 'expired']);
    expect(first.sent.count + second.sent.count).toBe(2);
    expect(provider.calls.restore).toBe(1);
    expect(counts.cleaned).toBe(1);
    expect(controller.getState()).toEqual({ status: 'signed_in', epoch: 1 });
  });

  it('a sign-out while the renewal is answered wins: no resend, no new epoch, signed out', async () => {
    const { controller, counts, provider } = await signedIn(['user-a', 'user-b']);
    const release = provider.holdNext();
    const { sent, call } = sender(['expired', 'ok']);
    const pending = controller.withRenewal(call, expired);
    await Promise.resolve();
    await controller.signOut();
    release();
    expect(await pending).toBe('expired');
    expect(sent.count).toBe(1);
    expect(counts.cleaned).toBe(1); // the sign-out's own run
    expect(controller.getState()).toEqual({ status: 'signed_out', signedOutByUser: true });
  });

  it('a restore while someone is held compares too; the first restore of a page load never does', async () => {
    for (const [people, changed] of [
      [['user-a', 'user-b'], true],
      [['user-a', undefined], true],
      [['user-a', 'user-a'], false],
    ] as const) {
      const { controller, counts } = await signedIn([...people]);
      await controller.restore();
      expect(counts.cleaned, String(people)).toBe(changed ? 1 : 0);
      expect(controller.getState(), String(people)).toEqual(
        changed ? { status: 'signed_in', epoch: 1 } : { status: 'signed_in' },
      );
    }
    const boot = createSessionController({ provider: scripted([undefined]).value });
    let cleaned = 0;
    boot.onSignOut(() => {
      cleaned += 1;
    });
    expect(await boot.restore()).toEqual({ status: 'signed_in' });
    expect(cleaned).toBe(0);
  });

  it('a sign-in on a held, signed-in session (attach, step-up) compares too (lead ruling Q1)', async () => {
    const changed = await signedIn(['user-a', 'user-b']);
    await changed.controller.signIn(request);
    expect(changed.counts.cleaned).toBe(1);
    expect(changed.controller.getState()).toEqual({ status: 'signed_in', epoch: 1 });
    const same = await signedIn(['user-a', 'user-a']);
    await same.controller.signIn(request);
    expect(same.counts.cleaned).toBe(0);
    expect(same.controller.getState()).toEqual({ status: 'signed_in' });
  });

  it('after a change to an unnamed person the next arrival fails closed again, until a named person is seen twice', async () => {
    const { controller, counts } = await signedIn(['user-a', undefined, 'user-b', 'user-b']);
    const run = () => controller.withRenewal(sender(['expired', 'ok']).call, expired);
    await run(); // a to unknown
    await run(); // unknown to b
    expect(counts.cleaned).toBe(2);
    expect(controller.getState()).toEqual({ status: 'signed_in', epoch: 2 });
    expect(await run()).toBe('ok'); // b to b
    expect(counts.cleaned).toBe(2);
  });

  it('after a sign-out the next person is the first again: no extra cleanup, no new epoch', async () => {
    const { controller, counts } = await signedIn(['user-a', 'user-b']);
    await controller.signOut();
    expect(counts.cleaned).toBe(1);
    await controller.signIn(request);
    expect(counts.cleaned).toBe(1);
    expect(controller.getState()).toEqual({ status: 'signed_in' });
  });

  // review MAJOR 1: the resend is bound to the person the call was SENT as, not the current one
  it('a late "expired" answer after another call already renewed to B is never resent as B', async () => {
    const { controller, counts, provider } = await signedIn(['user-a', 'user-b', 'user-b']);
    let releaseY = (): void => undefined;
    const yHeld = new Promise<void>((resolve) => {
      releaseY = resolve;
    });
    let ySent = 0;
    const y = controller.withRenewal(async (): Promise<Answer> => {
      ySent += 1;
      if (ySent === 1) await yHeld; // in flight as A until after X's renewal settled
      return 'expired';
    }, expired);
    const x = sender(['expired', 'ok']);
    expect(await controller.withRenewal(x.call, expired)).toBe('expired'); // R1 found B
    expect(controller.getState()).toEqual({ status: 'signed_in', epoch: 1 });
    releaseY();
    expect(await y).toBe('expired');
    expect(ySent).toBe(1); // A's body never went out under B's session
    expect(x.sent.count).toBe(1);
    expect(provider.calls.restore).toBe(1); // no second renewal for the late answer
    expect(counts.cleaned).toBe(1);
    expect(controller.getState()).toEqual({ status: 'signed_in', epoch: 1 }); // not marked expired
  });

  it("A signs out and B signs in while the renewal is pending: A's call is not resent, B is not asked to sign in", async () => {
    // boot names A; B's sign-in names B; the pending renewal's restore then also names B
    const { controller, counts, provider } = await signedIn(['user-a', 'user-b', 'user-b']);
    const release = provider.holdNext();
    const { sent, call } = sender(['expired', 'ok']);
    const pending = controller.withRenewal(call, expired);
    await Promise.resolve();
    expect(provider.calls.restore).toBe(1); // the renewal is pending at the provider
    await controller.signOut();
    await controller.signIn(request); // B, the first arrival after the sign-out
    release();
    expect(await pending).toBe('expired');
    expect(sent.count).toBe(1);
    expect(counts.cleaned).toBe(1); // the sign-out's own run
    expect(controller.getState()).toEqual({ status: 'signed_in' });
  });

  it('a person-changing sign-in on the held session while the renewal is pending: no resend, one cleanup, one epoch', async () => {
    const { controller, counts, provider } = await signedIn(['user-a', 'user-b', 'user-b']);
    const release = provider.holdNext();
    const { sent, call } = sender(['expired', 'ok']);
    const pending = controller.withRenewal(call, expired);
    await Promise.resolve();
    expect(provider.calls.restore).toBe(1); // the renewal is pending at the provider
    await controller.signIn(request); // B on A's held session: changed
    release();
    expect(await pending).toBe('expired');
    expect(sent.count).toBe(1);
    expect(counts.cleaned).toBe(1);
    expect(controller.getState()).toEqual({ status: 'signed_in', epoch: 1 });
  });

  it('second review m1: a call sent AFTER a person change that joins the renewal started before it gets one fresh renewal and its resend', async () => {
    // boot names A; B's sign-in on the held session; the pending renewal R1; the fresh renewal R2
    const { controller, counts, provider } = await signedIn([
      'user-a',
      'user-b',
      'user-b',
      'user-b',
    ]);
    const release = provider.holdNext();
    const x = sender(['expired', 'ok']);
    const pendingX = controller.withRenewal(x.call, expired); // sent as A; starts R1
    await Promise.resolve();
    expect(provider.calls.restore).toBe(1);
    await controller.signIn(request); // B on A's held session: changed, the generation moves
    const z = sender(['expired', 'ok']);
    const pendingZ = controller.withRenewal(z.call, expired); // sent as B; joins R1
    await Promise.resolve();
    release();
    expect(await pendingX).toBe('expired');
    expect(x.sent.count).toBe(1); // A's call never resent
    expect(await pendingZ).toBe('ok');
    expect(z.sent.count).toBe(2); // B's own call renewed afresh and resent once
    expect(provider.calls.restore).toBe(2);
    expect(counts.cleaned).toBe(1);
    expect(controller.getState()).toEqual({ status: 'signed_in', epoch: 1 });
  });
});

describe('bind(): a run of calls bound to the person signed in when it started (G-CMD-RETRY-PERSON-1)', () => {
  type Answer = 'ok' | 'expired';
  const expired = (answer: Answer) => answer === 'expired';
  const request = { method: 'email_code', step: 'confirm', code: '1' } as const;

  function people(list: (string | undefined)[]) {
    let current: string | undefined;
    const value: SignInProvider = {
      name: 'scripted',
      methods: ['email_code'],
      oauthProviders: [],
      contentSecurityOrigins: { connect: [], frame: [], script: [] },
      restore: () => {
        current = list.shift();
        return Promise.resolve('signed_in');
      },
      signIn: () => {
        current = list.shift();
        return Promise.resolve({ kind: 'signed_in' });
      },
      subject: () => current,
      credential: () => Promise.resolve('c'),
      signOut: () => Promise.resolve(),
    };
    return value;
  }
  const once = (answers: Answer[]) => {
    const sent = { count: 0 };
    return {
      sent,
      call: () => {
        sent.count += 1;
        return Promise.resolve<Answer>(answers.shift() ?? 'expired');
      },
    };
  };

  it('stays current through a same-person renewal, and its calls resend once as usual', async () => {
    const controller = createSessionController({ provider: people(['user-a', 'user-a']) });
    await controller.restore();
    const bound = controller.bind();
    const c = once(['expired', 'ok']);
    expect(await bound.withRenewal(c.call, expired)).toBe('ok');
    expect(c.sent.count).toBe(2);
    expect(bound.current()).toBe(true);
  });

  it("is no longer current after another call's renewal found another person: its next call is refused without a request", async () => {
    const controller = createSessionController({ provider: people(['user-a', 'user-b']) });
    await controller.restore();
    const bound = controller.bind();
    await controller.withRenewal(once(['expired']).call, expired); // another call: A to B
    expect(bound.current()).toBe(false);
    const c = once(['ok']);
    await expect(bound.withRenewal(c.call, expired)).rejects.toBeInstanceOf(SessionChangedError);
    expect(c.sent.count).toBe(0);
  });

  it('is no longer current after a sign-out, even when the same person signs in again', async () => {
    const controller = createSessionController({ provider: people(['user-a', 'user-a']) });
    await controller.restore();
    const bound = controller.bind();
    await controller.signOut();
    await controller.signIn(request);
    expect(bound.current()).toBe(false);
  });

  it('a person-changing sign-in on the held session ends it too; a later bind is current again', async () => {
    const controller = createSessionController({ provider: people(['user-a', 'user-b']) });
    await controller.restore();
    const bound = controller.bind();
    await controller.signIn(request);
    expect(bound.current()).toBe(false);
    expect(controller.bind().current()).toBe(true);
  });

  it('a session ended elsewhere ends it, also when the same person signs in again', async () => {
    const controller = createSessionController({ provider: people(['user-a', 'user-a']) });
    await controller.restore();
    const bound = controller.bind();
    controller.endedElsewhere();
    expect(controller.getState().status).toBe('session_expired');
    expect(bound.current()).toBe(false);
    await controller.signIn(request);
    expect(bound.current()).toBe(false);
    expect(controller.bind().current()).toBe(true);
  });

  it('a call waiting for its renewal is not sent again after the session ended elsewhere', async () => {
    const base = people(['user-a', 'user-a']);
    let release: (value: 'signed_in') => void = () => undefined;
    let waits = false;
    const controller = createSessionController({
      provider: {
        ...base,
        restore: () =>
          waits
            ? new Promise<'signed_in'>((resolve) => {
                release = resolve;
              })
            : base.restore(),
      },
    });
    await controller.restore();
    waits = true;
    const call = vi.fn(() => Promise.resolve('expired'));
    const answer = controller.bind().withRenewal(call, (value) => value === 'expired');
    await vi.waitFor(() => {
      expect(call).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    controller.endedElsewhere();
    // the same person signs in again before the provider answers the renewal
    await controller.signIn(request);
    release('signed_in');
    expect(await answer).toBe('expired');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('an expiry and the same person signing in again in place keeps it current', async () => {
    const controller = createSessionController({ provider: people(['user-a', 'user-a']) });
    await controller.restore();
    const bound = controller.bind();
    controller.markExpired();
    await controller.signIn(request);
    expect(bound.current()).toBe(true);
  });
});

describe('the fixture adapter names its person by the minted uuid (FIX-AUTH-CLIENT-RENEWAL-SUBJECT)', () => {
  const UUID = '0b6f7c2e-4d1a-4c3b-9e8f-1a2b3c4d5e6f';
  type Answer = 'ok' | 'expired';

  it('is the uuid of a minted or renewed token, the same for both, and nobody for any other shape', () => {
    expect(fixtureSubject(`fixture-${UUID}`)).toBe(UUID);
    expect(fixtureSubject(`fixture-${UUID}-a1b2c3d4`)).toBe(UUID);
    expect(fixtureSubject(TOKEN)).toBeUndefined();
    expect(fixtureSubject(`fixture-${UUID}-a1b2c3d4-ffffffff`)).toBeUndefined();
    expect(fixtureSubject(undefined)).toBeUndefined();
  });

  it('the same person signing in again in place keeps the screen; another minted person does not', async () => {
    for (const [next, changed] of [
      [`fixture-${UUID}-a1b2c3d4`, false],
      ['fixture-11111111-2222-4333-8444-555555555555', true],
    ] as const) {
      const storage = memoryStorage();
      const controller = createSessionController({
        provider: createFixtureSignInProvider(storage),
      });
      await controller.restore();
      await controller.signIn({ method: 'fixture', token: `fixture-${UUID}` });
      let cleaned = 0;
      controller.onSignOut(() => {
        cleaned += 1;
      });
      controller.markExpired();
      await controller.signIn({ method: 'fixture', token: next });
      expect(cleaned, next).toBe(changed ? 1 : 0);
      expect(controller.getState(), next).toEqual(
        changed ? { status: 'signed_in', epoch: 1 } : { status: 'signed_in' },
      );
    }
  });

  it('a fixture renewal is the same person (the tab keeps the token): it resends once', async () => {
    const storage = memoryStorage();
    const controller = createSessionController({ provider: createFixtureSignInProvider(storage) });
    await controller.restore();
    await controller.signIn({ method: 'fixture', token: `fixture-${UUID}` });
    const answers: Answer[] = ['expired', 'ok'];
    let sent = 0;
    const answer = await controller.withRenewal(
      () => {
        sent += 1;
        return Promise.resolve<Answer>(answers.shift() ?? 'expired');
      },
      (a) => a === 'expired',
    );
    expect(answer).toBe('ok');
    expect(sent).toBe(2);
    expect(controller.getState()).toEqual({ status: 'signed_in' });
  });
});
