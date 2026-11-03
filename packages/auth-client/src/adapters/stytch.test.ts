import { describe, expect, it } from 'vitest';

import { createStytchSignInProvider } from './stytch.js';

const TOKEN = 'public-token-test-0123456789abcdef';

function fakeSdk(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  let tokens: { session_token: string; session_jwt: string } | null = null;
  const sdk = {
    session: {
      getTokens: () => tokens,
      getSync: () => (tokens === null ? null : { started_at: '2026-11-01T00:00:00Z' }),
      authenticate: () => Promise.resolve({}),
      revoke: (options?: { forceClear?: boolean }) => {
        calls.push(`revoke:${String(options?.forceClear)}`);
        tokens = null;
        return Promise.resolve({});
      },
    },
    otps: {
      email: {
        loginOrCreate: (_email: string, options: { expiration_minutes: number }) => {
          calls.push(`send:${String(options.expiration_minutes)}`);
          return Promise.resolve({ method_id: 'm-1' });
        },
      },
      authenticate: (
        code: string,
        methodId: string,
        options: { session_duration_minutes: number },
      ) => {
        calls.push(`confirm:${methodId}:${String(options.session_duration_minutes)}`);
        if (code !== '123456')
          return Promise.reject(
            Object.assign(new Error('x'), { status_code: 401, error_type: 'otp_code_not_found' }),
          );
        tokens = { session_token: 'st', session_jwt: 'a.b.c' };
        return Promise.resolve({});
      },
    },
    passwords: {
      authenticate: () => Promise.reject(Object.assign(new Error('x'), { status_code: 429 })),
    },
    oauth: {
      google: {
        start: (o: { login_redirect_url: string }) => (
          calls.push(`google:${o.login_redirect_url}`),
          Promise.resolve()
        ),
      },
      apple: { start: () => Promise.resolve() },
      authenticate: () =>
        Promise.reject(
          Object.assign(new Error('x'), { status_code: 400, error_type: 'oauth_token_expired' }),
        ),
    },
    webauthn: { authenticate: () => Promise.reject(new Error('network')) },
    ...overrides,
  };
  return { calls, load: () => Promise.resolve({ createStytchHeadlessClient: () => sdk }) };
}

describe('the provider browser adapter (structural, unverified against a live project)', () => {
  it('refuses a value that is not a public token', () => {
    expect(() =>
      createStytchSignInProvider({
        publicToken: 'secret-live-x',
        sessionMinutes: 1,
        passkeyDomain: 'h',
      }),
    ).toThrow(/public token/);
  });

  it('runs the email code flow, asks for the configured session length and hands out the session JWT', async () => {
    const { calls, load } = fakeSdk();
    const provider = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 43_200,
      passkeyDomain: 'app.test',
      load,
    });
    expect(await provider.restore()).toBe('signed_out');
    expect(
      await provider.signIn({ method: 'email_code', step: 'send', email: 'person@example.test' }),
    ).toEqual({ kind: 'code_sent' });
    expect(
      await provider.signIn({ method: 'email_code', step: 'confirm', code: '000000' }),
    ).toEqual({ kind: 'failed', reason: 'invalid' });
    expect(
      await provider.signIn({ method: 'email_code', step: 'confirm', code: '123456' }),
    ).toEqual({ kind: 'signed_in' });
    expect(await provider.credential()).toBe('a.b.c');
    await provider.signOut();
    expect(await provider.credential()).toBeUndefined();
    expect(calls).toEqual(['send:10', 'confirm:m-1:43200', 'confirm:m-1:43200', 'revoke:true']);
  });

  it('maps rate limits, expiry and outages to stable reasons and starts OAuth with the callback URL', async () => {
    const { calls, load } = fakeSdk();
    const provider = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 1,
      passkeyDomain: 'app.test',
      load,
    });
    expect(await provider.signIn({ method: 'password', email: 'e', password: 'p' })).toEqual({
      kind: 'failed',
      reason: 'rate_limited',
    });
    expect(
      await provider.signIn({ method: 'oauth', step: 'complete', search: '?token=t' }),
    ).toEqual({ kind: 'failed', reason: 'expired' });
    expect(await provider.signIn({ method: 'oauth', step: 'complete', search: '' })).toEqual({
      kind: 'failed',
      reason: 'invalid',
    });
    expect(await provider.signIn({ method: 'passkey' })).toEqual({
      kind: 'failed',
      reason: 'unavailable',
    });
    expect(await provider.signIn({ method: 'fixture', token: 'x' })).toEqual({
      kind: 'failed',
      reason: 'not_supported',
    });
    expect(
      await provider.signIn({
        method: 'oauth',
        step: 'start',
        provider: 'google',
        callbackUrl: 'https://app.test/auth/callback',
      }),
    ).toEqual({ kind: 'redirecting' });
    expect(calls).toContain('google:https://app.test/auth/callback');
  });

  const DAY = 86_400_000;
  const STARTED = Date.parse('2026-11-01T00:00:00Z');

  function signedInSdk(revokeFails = false) {
    const calls: string[] = [];
    let tokens: { session_token: string; session_jwt: string } | null = {
      session_token: 'st',
      session_jwt: 'a.b.c',
    };
    const sdk = {
      session: {
        getTokens: () => tokens,
        getSync: () => (tokens === null ? null : { started_at: new Date(STARTED).toISOString() }),
        authenticate: (options?: { session_duration_minutes: number }) => {
          calls.push(
            `authenticate:${options === undefined ? 'no-duration' : String(options.session_duration_minutes)}`,
          );
          return Promise.resolve({});
        },
        revoke: (options?: { forceClear?: boolean }) => {
          calls.push(`revoke:${String(options?.forceClear)}`);
          if (options?.forceClear === true) tokens = null; // the SDK drops the local session when forced
          return revokeFails ? Promise.reject(new Error('network')) : Promise.resolve({});
        },
      },
    };
    return { calls, load: () => Promise.resolve({ createStytchHeadlessClient: () => sdk }) };
  }

  it('restores without extending the session: no duration is sent (review finding B)', async () => {
    const { calls, load } = signedInSdk();
    const provider = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 43_200,
      passkeyDomain: 'h',
      load,
      now: () => STARTED + DAY,
    });
    expect(await provider.restore()).toBe('signed_in');
    expect(calls).toEqual(['authenticate:no-duration']);
  });

  it('ends a session older than the cap counted from its start, on restore and on the next request', async () => {
    const restoreCase = signedInSdk();
    const old = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 43_200,
      passkeyDomain: 'h',
      load: restoreCase.load,
      now: () => STARTED + 31 * DAY,
    });
    expect(await old.restore()).toBe('signed_out');
    expect(restoreCase.calls).toEqual(['revoke:true']);

    const tabCase = signedInSdk();
    let clock = STARTED + DAY;
    const open = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 43_200,
      passkeyDomain: 'h',
      load: tabCase.load,
      now: () => clock,
    });
    expect(await open.credential()).toBe('a.b.c');
    clock = STARTED + 30 * DAY + 1;
    expect(await open.credential()).toBeUndefined();
  });

  it('force-clears the local session and reports when the provider revoke fails (review finding H)', async () => {
    const { calls, load } = signedInSdk(true);
    let reported = 0;
    const provider = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 43_200,
      passkeyDomain: 'h',
      load,
      now: () => STARTED + DAY,
      onRevokeFailed: () => {
        reported += 1;
      },
    });
    await provider.signOut();
    expect(calls).toEqual(['revoke:true']);
    expect(reported).toBe(1);
    expect(await provider.credential()).toBeUndefined();
    expect(await provider.restore()).toBe('signed_out');
  });
});
