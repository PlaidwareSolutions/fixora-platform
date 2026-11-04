import { describe, expect, it } from 'vitest';

import { createFixtureSignInProvider } from './adapters/fixture.js';
import { DESTINATION_KEY, createDestinationStore, isSafePath } from './destination.js';
import type { SignInProvider } from './port.js';
import { createSessionController } from './session.js';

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
  function provider(restores: Array<'signed_in' | 'signed_out' | 'unavailable'>) {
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
      credential: () => Promise.resolve('c'),
      signOut: () => Promise.resolve(),
    };
    return { value, calls };
  }
  const expired = (answer: Answer) => answer === 'expired';

  async function signedIn(restores: Array<'signed_in' | 'signed_out' | 'unavailable'>) {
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
  function withPeople(people: Array<string | undefined>) {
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

  it('keeps the screen when the same person signs in again, or the provider cannot tell', async () => {
    for (const people of [
      ['user-a', 'user-a'],
      [undefined, 'user-b'],
      ['user-a', undefined],
    ]) {
      const controller = createSessionController({ provider: withPeople(people) });
      await controller.restore();
      let cleaned = 0;
      controller.onSignOut(() => {
        cleaned += 1;
      });
      controller.markExpired();
      await controller.signIn(request);
      expect(cleaned).toBe(0);
      expect(controller.getState()).toEqual({ status: 'signed_in' });
    }
  });
});
