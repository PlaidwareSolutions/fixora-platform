import { describe, expect, it } from 'vitest';

import type { ClientSettings } from './settings';
import {
  STAFF_OFFERED_METHODS,
  STAFF_SESSION_MINUTES,
  createSignInProvider,
  providerOrigins,
} from './sign-in-provider';

const TOKEN = 'public-token-test-0123456789abcdef';
const CLIENT = { app: 'management-web', version: 't', buildId: 't' };

function settings(overrides: Partial<ClientSettings>): ClientSettings {
  return {
    appEnv: 'staging',
    configured: true,
    apiBaseUrl: 'https://api.example.test',
    authProvider: 'stytch',
    providerPublicToken: TOKEN,
    client: CLIENT,
    ...overrides,
  };
}

function fakeSdk() {
  const calls: string[] = [];
  let tokens: { session_token: string; session_jwt: string } | null = null;
  const sdk = {
    session: {
      getTokens: () => tokens,
      getSync: () => (tokens === null ? null : { started_at: new Date().toISOString() }),
      authenticate: () => Promise.resolve({}),
      revoke: () => {
        tokens = null;
        return Promise.resolve({});
      },
    },
    otps: {
      email: {
        loginOrCreate: () => {
          calls.push('loginOrCreate');
          return Promise.resolve({ method_id: 'm-1' });
        },
        send: () => {
          calls.push('send');
          return Promise.resolve({ method_id: 'm-1' });
        },
      },
      authenticate: (_code: string, _id: string, options: { session_duration_minutes: number }) => {
        calls.push(`confirm:${String(options.session_duration_minutes)}`);
        tokens = { session_token: 'st', session_jwt: 'a.b.c' };
        return Promise.resolve({});
      },
    },
  };
  return { calls, load: () => Promise.resolve({ createStytchHeadlessClient: () => sdk }) as never };
}

describe('createSignInProvider (AC-09)', () => {
  it('offers the email code only, and no OAuth, whatever the adapter can do', () => {
    const provider = createSignInProvider(settings({}), undefined, { load: fakeSdk().load });
    expect(STAFF_OFFERED_METHODS).toEqual(['email_code']);
    expect(provider.methods).toEqual(['email_code']);
    expect(provider.oauthProviders).toEqual([]);
  });

  it('asks the provider for an 8-hour staff session at sign-in, with the login-only send (FIX-SEC-004 D14)', async () => {
    const { calls, load } = fakeSdk();
    const provider = createSignInProvider(settings({}), undefined, { load });
    expect(STAFF_SESSION_MINUTES).toBe(480);
    await provider.signIn({ method: 'email_code', step: 'send', email: 'staff@example.test' });
    expect(
      await provider.signIn({ method: 'email_code', step: 'confirm', code: '123456' }),
    ).toEqual({
      kind: 'signed_in',
    });
    // the staff form never creates a provider user (FIX-OPSW-001 M-1)
    expect(calls).toEqual(['send', 'confirm:480']);
    expect(await provider.credential()).toBe('a.b.c');
    // the second factor of the adapter survives the composition's method filter
    expect(provider.secondFactor).toBeDefined();
  });

  it('offers nothing and is always signed out when sign-in is not configured', async () => {
    const provider = createSignInProvider(
      settings({ authProvider: 'none', configured: false }),
      undefined,
    );
    expect(provider.methods).toEqual([]);
    expect(await provider.restore()).toBe('signed_out');
    expect(await provider.credential()).toBeUndefined();
    expect(await provider.signIn({ method: 'fixture', token: 'x' })).toEqual({
      kind: 'failed',
      reason: 'not_supported',
    });
  });

  it('never composes the test provider outside development', () => {
    for (const appEnv of ['staging', 'production'] as const) {
      const provider = createSignInProvider(
        settings({ appEnv, authProvider: 'fixture' }),
        undefined,
      );
      expect(provider.name).toBe('none');
      expect(provider.methods).toEqual([]);
    }
    const dev = createSignInProvider(
      settings({ appEnv: 'development', authProvider: 'fixture' }),
      undefined,
    );
    expect(dev.methods).toContain('fixture');
  });

  it('adds the provider origins to the CSP only for the identity provider', () => {
    expect(providerOrigins('none').connect).toEqual([]);
    expect(providerOrigins('fixture').connect).toEqual([]);
    expect(providerOrigins('stytch').connect.length).toBeGreaterThan(0);
  });
});
