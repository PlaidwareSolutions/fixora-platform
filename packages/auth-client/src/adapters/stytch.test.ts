import { describe, expect, it } from 'vitest';

import { createSessionController } from '../session.js';
import { createStytchSignInProvider } from './stytch.js';

const TOKEN = 'public-token-test-0123456789abcdef';

function fakeSdk(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  let tokens: { session_token: string; session_jwt: string } | null = null;
  const sdk = {
    session: {
      getTokens: () => tokens,
      // started a minute ago by the real clock: a fixed date here ages past the session cap of the
      // tests that pass no `now` (the 30-day case went red on 2026-12-01)
      getSync: () =>
        tokens === null ? null : { started_at: new Date(Date.now() - 60_000).toISOString() },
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

  describe('password creation and passkey registration (structural, unverified against a live project)', () => {
    function creationSdk(signedIn: boolean) {
      const calls: string[] = [];
      let tokens: { session_token: string; session_jwt: string } | null = signedIn
        ? { session_token: 'st', session_jwt: 'a.b.c' }
        : null;
      const sdk = {
        session: {
          getTokens: () => tokens,
          getSync: () => (tokens === null ? null : { started_at: new Date(STARTED).toISOString() }),
          authenticate: () => Promise.resolve({}),
          revoke: () => Promise.resolve({}),
        },
        passwords: {
          create: (o: { email: string; password: string; session_duration_minutes: number }) => {
            calls.push(`create:${o.email}:${String(o.session_duration_minutes)}`);
            if (o.password === 'weak')
              return Promise.reject(
                Object.assign(new Error('x'), { status_code: 400, error_type: 'weak_password' }),
              );
            tokens = { session_token: 'st', session_jwt: 'a.b.c' };
            return Promise.resolve({});
          },
          authenticate: () => {
            calls.push('authenticate');
            return Promise.resolve({});
          },
        },
        webauthn: {
          register: (o: { domain: string; is_passkey: boolean }) => {
            calls.push(`register:${o.domain}:${String(o.is_passkey)}`);
            return Promise.resolve({});
          },
        },
      };
      return { calls, load: () => Promise.resolve({ createStytchHeadlessClient: () => sdk }) };
    }
    const make = (load: () => Promise<{ createStytchHeadlessClient: () => unknown }>) =>
      createStytchSignInProvider({
        publicToken: TOKEN,
        sessionMinutes: 43_200,
        passkeyDomain: 'app.test',
        load,
        now: () => STARTED + DAY,
      });

    it('signs in with a password and the 30-day duration; a create flag no longer exists', async () => {
      const { calls, load } = creationSdk(false);
      const provider = make(load);
      await provider.signIn({ method: 'password', email: 'a@example.test', password: 'good' });
      expect(calls).toEqual(['authenticate']);
    });

    it('registers a passkey only for a live session, never starting one', async () => {
      const signedIn = creationSdk(true);
      expect(await make(signedIn.load).registerPasskey?.()).toEqual({ kind: 'registered' });
      expect(signedIn.calls).toEqual(['register:app.test:true']);
      const signedOut = creationSdk(false);
      expect(await make(signedOut.load).registerPasskey?.()).toEqual({
        kind: 'failed',
        reason: 'invalid',
      });
      expect(signedOut.calls).toEqual([]);
    });
  });
});

describe('the passkey domain (FIX-HO-001 review 1)', () => {
  it('is read when a passkey is used, never when the provider is composed', async () => {
    let reads = 0;
    const passkeyDomain = () => {
      reads += 1;
      return 'app.test';
    };
    const used: string[] = [];
    const { load } = fakeSdk({
      webauthn: {
        authenticate: (o: { domain: string }) => (used.push(o.domain), Promise.resolve({})),
      },
    });
    const provider = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 1,
      passkeyDomain,
      load,
    });
    expect(reads).toBe(0);
    expect(await provider.signIn({ method: 'passkey' })).toEqual({ kind: 'signed_in' });
    expect(used).toEqual(['app.test']);
    expect(reads).toBe(1);
  });
});

describe('the provider user id (FIX-HO-001 review 16)', () => {
  it('is the local session user id once the SDK is loaded, never a credential', async () => {
    const { load } = fakeSdk();
    const provider = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 1,
      passkeyDomain: 'h',
      load,
    });
    expect(provider.subject?.()).toBeUndefined();
    await provider.restore();
    expect(provider.subject?.()).toBeUndefined(); // no local session in this fake

    const withUser = fakeSdk({
      session: {
        getTokens: () => ({ session_token: 's', session_jwt: 'a.b.c' }),
        getSync: () => ({ started_at: '2026-11-01T00:00:00Z', user_id: 'user-test-1' }),
        authenticate: () => Promise.resolve({}),
        revoke: () => Promise.resolve({}),
      },
    });
    const live = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 60 * 24 * 365,
      passkeyDomain: 'h',
      load: withUser.load,
      now: () => Date.parse('2026-11-02T00:00:00Z'),
    });
    await live.restore();
    expect(live.subject?.()).toBe('user-test-1');
  });
});

describe('a refusal that is the deployment, not the person (FIX-HO-001 review 18)', () => {
  const rejecting = (status: number, type?: string) =>
    fakeSdk({
      passwords: {
        authenticate: () =>
          Promise.reject(
            Object.assign(new Error('x'), {
              status_code: status,
              ...(type === undefined ? {} : { error_type: type }),
            }),
          ),
      },
    });
  const reasonFor = async (status: number, type?: string) => {
    const provider = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 1,
      passkeyDomain: 'h',
      load: rejecting(status, type).load,
    });
    return provider.signIn({ method: 'password', email: 'e', password: 'p' });
  };

  it.each([
    [401, 'unauthorized_domain'],
    [401, 'redirect_url_not_allowed'],
    [403, 'invalid_public_token'],
    [401, undefined],
  ] as const)('%i %s is reported as the service being unavailable', async (status, type) => {
    expect(await reasonFor(status, type)).toEqual({ kind: 'failed', reason: 'unavailable' });
  });

  it('still reads a wrong password or code as invalid', async () => {
    expect(await reasonFor(401, 'unauthorized_credentials')).toEqual({
      kind: 'failed',
      reason: 'invalid',
    });
    expect(await reasonFor(400, 'otp_code_not_found')).toEqual({
      kind: 'failed',
      reason: 'invalid',
    });
  });
});

describe('the provider user id through a renewal (FIX-AUTH-CLIENT-RENEWAL-SUBJECT; structural, not the live SDK)', () => {
  /** A vendor stand-in holding one live session whose user id the test sets (`undefined`: absent). */
  function liveSdk(userId: () => string | undefined) {
    return {
      ...fakeSdk({
        session: {
          getTokens: () => ({ session_token: 's', session_jwt: 'a.b.c' }),
          getSync: () => {
            const id = userId();
            return id === undefined
              ? { started_at: '2026-11-01T00:00:00Z' }
              : { started_at: '2026-11-01T00:00:00Z', user_id: id };
          },
          authenticate: () => Promise.resolve({}),
          revoke: () => Promise.resolve({}),
        },
      }),
    };
  }
  const adapter = (load: ReturnType<typeof fakeSdk>['load']) =>
    createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 60 * 24 * 365,
      passkeyDomain: 'h',
      load,
      now: () => Date.parse('2026-11-02T00:00:00Z'),
    });
  type Answer = 'ok' | 'expired';
  const expired = (answer: Answer) => answer === 'expired';

  it('is known and equal before and after a restore that answers signed_in: the renewal resends once, the screen stays', async () => {
    const vendor = liveSdk(() => 'user-test-1');
    const provider = adapter(vendor.load);
    expect(await provider.restore()).toBe('signed_in');
    const before = provider.subject?.();
    expect(await provider.restore()).toBe('signed_in');
    expect(before).toBe('user-test-1');
    expect(provider.subject?.()).toBe(before);

    const controller = createSessionController({
      provider: adapter(liveSdk(() => 'user-test-1').load),
    });
    await controller.restore();
    const answers: Answer[] = ['expired', 'ok'];
    let sent = 0;
    const result = await controller.withRenewal(() => {
      sent += 1;
      return Promise.resolve<Answer>(answers.shift() ?? 'expired');
    }, expired);
    expect(result).toBe('ok');
    expect(sent).toBe(2);
    expect(controller.getState()).toEqual({ status: 'signed_in' });
  });

  it('a vendor session without a user id names nobody: the renewal fails closed (the screen restarts, nothing resent), never a pass', async () => {
    const vendor = liveSdk(() => undefined);
    const provider = adapter(vendor.load);
    expect(await provider.restore()).toBe('signed_in');
    expect(provider.subject?.()).toBeUndefined();

    const controller = createSessionController({ provider });
    await controller.restore();
    let cleaned = 0;
    controller.onSignOut(() => {
      cleaned += 1;
    });
    let sent = 0;
    const result = await controller.withRenewal(() => {
      sent += 1;
      return Promise.resolve<Answer>(sent === 1 ? 'expired' : 'ok');
    }, expired);
    expect(result).toBe('expired');
    expect(sent).toBe(1);
    expect(cleaned).toBe(1);
    expect(controller.getState()).toEqual({ status: 'signed_in', epoch: 1 });
  });

  it('another user id after the restore is another person: the renewal fails closed', async () => {
    let id = 'user-test-1';
    const controller = createSessionController({ provider: adapter(liveSdk(() => id).load) });
    await controller.restore();
    id = 'user-test-2';
    let sent = 0;
    await controller.withRenewal(() => {
      sent += 1;
      return Promise.resolve<Answer>(sent === 1 ? 'expired' : 'ok');
    }, expired);
    expect(sent).toBe(1);
    expect(controller.getState()).toEqual({ status: 'signed_in', epoch: 1 });
  });
});
