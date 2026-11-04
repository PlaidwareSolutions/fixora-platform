import { describe, expect, it } from 'vitest';

import { createNoticeStore } from './notices';
import { type ClientSettings, clientSettingsFrom } from './settings';
import { HOMEOWNER_OFFERED, createSignInProvider } from './sign-in-provider';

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

describe('the methods the homeowner app offers (review 3)', () => {
  it('offers the email code only, and no OAuth button, until a screen and credentials exist', () => {
    const provider = createSignInProvider(stytchSettings(), undefined);
    expect(provider.methods).toEqual(['email_code']);
    expect(provider.oauthProviders).toEqual([]);
    expect(HOMEOWNER_OFFERED.methods).toEqual(['email_code']);
  });

  it('brings a method back with the one configuration change, and keeps the adapter whole', () => {
    const provider = createSignInProvider(stytchSettings(), undefined, {
      offered: { methods: ['email_code', 'password', 'passkey'], oauthProviders: ['google'] },
    });
    expect(provider.methods).toEqual(['email_code', 'password', 'passkey']);
    expect(provider.oauthProviders).toEqual(['google']);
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
