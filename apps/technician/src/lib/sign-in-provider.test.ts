import { describe, expect, it } from 'vitest';

import { ROUTES } from './routes';
import { type ClientSettings, clientSettingsFrom } from './settings';
import {
  OFFERED_SCREENS,
  TECHNICIAN_OFFERED,
  TECHNICIAN_SESSION_MINUTES,
  createSignInProvider,
  providerOrigins,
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

describe('the technician session length (FIX-TECH-001 D8, OD-HO-001-04)', () => {
  it('is 12 hours, and that is what the provider is asked for', async () => {
    expect(TECHNICIAN_SESSION_MINUTES).toBe(720);
    const asked: number[] = [];
    const sdk = {
      session: { getTokens: () => null },
      otps: {
        email: { loginOrCreate: () => Promise.resolve({ method_id: 'm-1' }) },
        authenticate: (_code: string, _id: string, o: { session_duration_minutes: number }) => {
          asked.push(o.session_duration_minutes);
          return Promise.resolve({});
        },
      },
    };
    const provider = createSignInProvider(stytchSettings(), undefined, {
      load: () => Promise.resolve({ createStytchHeadlessClient: () => sdk }),
    });
    await provider.signIn({ method: 'email_code', step: 'send', email: 'a@example.test' });
    await provider.signIn({ method: 'email_code', step: 'confirm', code: '123456' });
    expect(asked).toEqual([720]);
  });
});

describe('the methods the technician app offers (FIX-TECH-001 M6)', () => {
  it('composes without touching window and offers the email code only', () => {
    expect(typeof window).toBe('undefined');
    const provider = createSignInProvider(stytchSettings(), undefined);
    expect(provider.name).toBe('stytch');
    expect(provider.methods).toEqual(['email_code']);
    expect(provider.oauthProviders).toEqual([]);
  });

  it('fails when a method is offered that no screen makes usable', () => {
    const known = new Set<string>(Object.values(ROUTES));
    for (const method of TECHNICIAN_OFFERED) {
      expect(OFFERED_SCREENS[method].length, `${method} has a screen`).toBeGreaterThan(0);
      for (const screen of OFFERED_SCREENS[method]) expect(known.has(screen), screen).toBe(true);
    }
    expect(TECHNICIAN_OFFERED).not.toContain('password');
    expect(TECHNICIAN_OFFERED).not.toContain('passkey');
    expect(TECHNICIAN_OFFERED).not.toContain('oauth');
  });

  it('offers nothing when sign-in is not configured, and the fixture only in development', () => {
    const base = {
      PUBLIC_API_BASE_URL: 'https://api.example.com',
      SERVICE_VERSION: '1.0.0',
    };
    const none = clientSettingsFrom({
      ...base,
      PUBLIC_APP_ENV: 'staging',
      PUBLIC_AUTH_PROVIDER: 'none',
    });
    expect(createSignInProvider(none, undefined).methods).toEqual([]);
    const fixture = clientSettingsFrom({
      PUBLIC_APP_ENV: 'development',
      PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
      PUBLIC_AUTH_PROVIDER: 'fixture',
      SERVICE_VERSION: '1.0.0',
    });
    expect(createSignInProvider(fixture, undefined).methods).toEqual(['fixture']);
    expect(() =>
      clientSettingsFrom({ ...base, PUBLIC_APP_ENV: 'staging', PUBLIC_AUTH_PROVIDER: 'fixture' }),
    ).toThrow(/fixture/);
  });

  it('adds the vendor origins to the policy only for the identity provider', () => {
    expect(providerOrigins('none').connect).toEqual([]);
    expect(providerOrigins('stytch').connect.length).toBeGreaterThan(0);
  });
});

describe('the settings the browser receives', () => {
  it('names this client and refuses a non-https API origin outside development', () => {
    expect(stytchSettings().client.app).toBe('technician-web');
    expect(() =>
      clientSettingsFrom({
        PUBLIC_APP_ENV: 'production',
        PUBLIC_API_BASE_URL: 'http://api.example.com',
        PUBLIC_AUTH_PROVIDER: 'none',
        SERVICE_VERSION: '1',
      }),
    ).toThrow(/https/);
  });
});
