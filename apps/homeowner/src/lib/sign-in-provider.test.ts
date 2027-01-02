import { describe, expect, it } from 'vitest';

import { createNoticeStore } from './notices';
import { type ClientSettings, clientSettingsFrom } from './settings';
import { ROUTES } from './routes';
import {
  HOMEOWNER_OFFERED,
  OFFERED_SCREENS,
  TEST_SDK_GLOBAL,
  createSignInProvider,
} from './sign-in-provider';

const TOKEN = 'public-token-test-00000000-0000-0000-0000-000000000000';

function stytchSettings(): ClientSettings {
  return clientSettingsFrom({
    PUBLIC_APP_ENV: 'staging',
    PUBLIC_API_BASE_URL: 'https://api.example.com',
    PUBLIC_AUTH_PROVIDER: 'stytch',
    PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: TOKEN,
    SERVICE_VERSION: '1.0.0',
  });
}

describe('createSignInProvider in a server render (node: no window, no document)', () => {
  it('composes the identity provider without touching window (review 1)', () => {
    expect(typeof window).toBe('undefined');
    const provider = createSignInProvider(stytchSettings(), undefined);
    expect(provider.name).toBe('stytch');
  });

  it('reads the passkey domain only when a passkey is used', async () => {
    const sdk = {
      session: { getTokens: () => null },
      webauthn: {
        authenticate: (o: { domain: string }) => {
          domains.push(o.domain);
          return Promise.resolve({});
        },
      },
    };
    const domains: string[] = [];
    const provider = createSignInProvider(stytchSettings(), undefined, {
      load: () => Promise.resolve({ createStytchHeadlessClient: () => sdk }),
    });
    // no window here: the lazily read domain makes this a refused step, not a crash at composition
    const outcome = await provider.signIn({ method: 'passkey' });
    expect(outcome).toEqual({ kind: 'failed', reason: 'unavailable' });
    expect(domains).toEqual([]);
  });
});

describe('the methods the homeowner app offers (review 3, FIX-HO-021 AC-07, AC-09)', () => {
  it('offers email code, password and passkey, and no OAuth button (founder decision 2026-11-07)', () => {
    const provider = createSignInProvider(stytchSettings(), undefined);
    expect(provider.methods).toEqual(['email_code', 'password', 'passkey']);
    expect(provider.oauthProviders).toEqual([]);
    expect(HOMEOWNER_OFFERED.methods).toEqual(['email_code', 'password', 'passkey']);
    expect(HOMEOWNER_OFFERED.oauthProviders).toEqual([]);
  });

  it('fails when a method is offered that no screen makes usable', () => {
    for (const method of HOMEOWNER_OFFERED.methods) {
      expect(OFFERED_SCREENS[method].length, `${method} has a screen`).toBeGreaterThan(0);
    }
    // every named screen is a page of this app
    const known = new Set<string>(
      Object.values(ROUTES).filter((v) => typeof v === 'string') as string[],
    );
    for (const method of HOMEOWNER_OFFERED.methods) {
      for (const screen of OFFERED_SCREENS[method]) expect(known.has(screen), screen).toBe(true);
    }
    // the OAuth method has no screen, so it may not be offered (AC-09)
    expect(OFFERED_SCREENS.oauth).toEqual([]);
    expect(HOMEOWNER_OFFERED.methods).not.toContain('oauth');
  });

  it('brings a method back with the one configuration change, and keeps the adapter whole', () => {
    const provider = createSignInProvider(stytchSettings(), undefined, {
      offered: { methods: ['email_code', 'password', 'passkey'], oauthProviders: ['google'] },
    });
    expect(provider.methods).toEqual(['email_code', 'password', 'passkey']);
    expect(provider.oauthProviders).toEqual(['google']);
  });

  it('accepts only what it offers: another method never reaches the identity provider', async () => {
    const reached: string[] = [];
    const sdk = {
      session: { getTokens: () => null, getSync: () => null },
      oauth: {
        google: {
          start: () => {
            reached.push('start');
            return Promise.resolve();
          },
        },
        authenticate: () => {
          reached.push('complete');
          return Promise.resolve({});
        },
      },
      webauthn: {
        authenticate: () => {
          reached.push('passkey');
          return Promise.resolve({});
        },
      },
    };
    const load = () => Promise.resolve({ createStytchHeadlessClient: () => sdk });
    const start = {
      method: 'oauth',
      step: 'start',
      provider: 'google',
      callbackUrl: 'https://app.example.com/auth/callback',
    } as const;
    const complete = { method: 'oauth', step: 'complete', search: '?token=t' } as const;
    const refused = { kind: 'failed', reason: 'not_supported' };

    const shipped = createSignInProvider(stytchSettings(), undefined, { load });
    expect(await shipped.signIn(start)).toEqual(refused);
    expect(await shipped.signIn(complete)).toEqual(refused);
    const codeOnly = createSignInProvider(stytchSettings(), undefined, {
      load,
      offered: { methods: ['email_code'], oauthProviders: [] },
    });
    expect(await codeOnly.signIn({ method: 'passkey' })).toEqual(refused);
    expect(reached).toEqual([]);

    // offered again with the one configuration change
    const google = createSignInProvider(stytchSettings(), undefined, {
      load,
      offered: { methods: ['email_code'], oauthProviders: ['google'] },
    });
    expect(await google.signIn(start)).toEqual({ kind: 'redirecting' });
    expect(await google.signIn(complete)).toEqual({ kind: 'signed_in' });
    expect(await google.signIn({ ...start, provider: 'apple' })).toEqual(refused);
    expect(reached).toEqual(['start', 'complete']);
  });

  it('offers nothing when sign-in is not configured', () => {
    const settings = clientSettingsFrom({
      PUBLIC_APP_ENV: 'staging',
      PUBLIC_API_BASE_URL: 'https://api.example.com',
      PUBLIC_AUTH_PROVIDER: 'none',
      SERVICE_VERSION: '1.0.0',
    });
    expect(createSignInProvider(settings, undefined).methods).toEqual([]);
  });
});

describe('a sign-out the provider could not confirm (review 19)', () => {
  it('raises the notice through the wired onRevokeFailed', async () => {
    const notices = createNoticeStore();
    const sdk = {
      session: {
        getTokens: () => null,
        getSync: () => null,
        revoke: () => Promise.reject(new Error('offline')),
      },
    };
    const provider = createSignInProvider(stytchSettings(), undefined, {
      onRevokeFailed: () => {
        notices.raise('provider_session_may_be_live');
      },
      load: () => Promise.resolve({ createStytchHeadlessClient: () => sdk }),
    });
    expect(notices.has('provider_session_may_be_live')).toBe(false);
    await provider.signOut();
    expect(notices.has('provider_session_may_be_live')).toBe(true);
    notices.dismiss('provider_session_may_be_live');
    expect(notices.has('provider_session_may_be_live')).toBe(false);
  });
});

describe('the SDK stand-in of the browser tests (FIX-HO-021 D10)', () => {
  const standIn = () => ({ session: { getTokens: () => null } });
  const withGlobal = async (run: () => Promise<void>) => {
    (globalThis as Record<string, unknown>)[TEST_SDK_GLOBAL] = standIn;
    try {
      await run();
    } finally {
      Reflect.deleteProperty(globalThis, TEST_SDK_GLOBAL);
    }
  };
  const settingsIn = (appEnv: 'development' | 'staging' | 'production') =>
    clientSettingsFrom({
      PUBLIC_APP_ENV: appEnv,
      PUBLIC_API_BASE_URL:
        appEnv === 'development' ? 'http://127.0.0.1:4310' : 'https://api.example.com',
      PUBLIC_AUTH_PROVIDER: 'stytch',
      PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: TOKEN,
      SERVICE_VERSION: '1.0.0',
    });

  it('is read in development', async () => {
    await withGlobal(async () => {
      const provider = createSignInProvider(settingsIn('development'), undefined);
      // the stand-in answers: no session, so the credential is undefined (and the real SDK never loads)
      expect(await provider.credential()).toBeUndefined();
    });
  });

  it.each(['staging', 'production'] as const)(
    'is never read in %s: the real SDK would load instead',
    async (env) => {
      let realLoaded = false;
      await withGlobal(async () => {
        const provider = createSignInProvider(settingsIn(env), undefined, {});
        // no `load` is wired, so the adapter would import the vendor module; the stand-in is not used
        await provider.credential().catch(() => {
          realLoaded = true;
        });
      });
      // the stand-in global answers `undefined` without throwing; the real import cannot run here
      expect(realLoaded).toBe(true);
    },
  );
});
