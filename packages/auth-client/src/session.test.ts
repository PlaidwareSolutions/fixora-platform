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
