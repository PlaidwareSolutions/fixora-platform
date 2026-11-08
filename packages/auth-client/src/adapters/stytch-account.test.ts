import { describe, expect, it } from 'vitest';

import { createStytchSignInProvider } from './stytch.js';

/**
 * FIX-HO-021: password sign-up, verification, reset and passkey management in the adapter, against
 * an in-memory stand-in for the vendor's SDK (structural; unverified against a live project).
 */
const TOKEN = 'public-token-test-0123456789abcdef';
const STARTED = Date.parse('2026-11-01T00:00:00Z');
const PASSWORD = 'correct horse battery staple 99';

const error = (status: number, type?: string, message?: string) =>
  Object.assign(new Error('x'), {
    status_code: status,
    ...(type === undefined ? {} : { error_type: type }),
    ...(message === undefined ? {} : { error_message: message }),
  });

interface Script {
  /** Addresses that already have an account. */
  known?: string[];
  createError?: Error;
  otpError?: Error;
  resetStartError?: Error;
  resetError?: Error;
  signedIn?: boolean;
  signedInEmail?: string;
  registrations?: { webauthn_registration_id: string; name?: string; verified?: boolean }[];
}

function standIn(script: Script = {}) {
  const calls: string[] = [];
  let tokens: { session_token: string; session_jwt: string } | null =
    script.signedIn === true ? { session_token: 'st', session_jwt: 'a.b.c' } : null;
  const known = new Set(script.known ?? []);
  const sdk = {
    session: {
      getTokens: () => tokens,
      getSync: () =>
        tokens === null ? null : { started_at: new Date(STARTED).toISOString(), user_id: 'user-1' },
      authenticate: () => Promise.resolve({}),
      revoke: (o?: { forceClear?: boolean }) => {
        calls.push(`revoke:${String(o?.forceClear)}`);
        tokens = null;
        return Promise.resolve({});
      },
    },
    otps: {
      email: {
        loginOrCreate: (email: string) => {
          calls.push(`loginOrCreate:${email}`);
          return script.otpError === undefined
            ? Promise.resolve({ method_id: 'm-1' })
            : Promise.reject(script.otpError);
        },
        send: (email: string) => {
          calls.push(`send:${email}`);
          return Promise.resolve({ method_id: 'm-2' });
        },
      },
      authenticate: (code: string, methodId: string) => {
        calls.push(`confirm:${methodId}`);
        if (code !== '123456') return Promise.reject(error(401, 'otp_code_not_found'));
        tokens = { session_token: 'st', session_jwt: 'a.b.c' };
        return Promise.resolve({});
      },
    },
    passwords: {
      strengthCheck: (o: { email: string; password: string }) => {
        calls.push(`strength:${o.email}`);
        // the provider's policy, for every address alike
        return Promise.resolve(
          o.password.length < 12
            ? { valid_password: false, feedback: { warning: 'Add another word or two.' } }
            : { valid_password: true },
        );
      },
      resetBySession: () => {
        calls.push('setPassword');
        if (script.createError !== undefined) return Promise.reject(script.createError);
        if (tokens === null) return Promise.reject(error(401, 'session_not_found'));
        return Promise.resolve({});
      },
      authenticate: (o: { email: string; password: string }) => {
        calls.push(`authenticate:${o.email}`);
        // a wrong password and an unknown address are one answer
        return known.has(o.email) && o.password === PASSWORD
          ? Promise.resolve({})
          : Promise.reject(error(401, 'unauthorized_credentials'));
      },
      resetByEmailStart: (o: { email: string; reset_password_redirect_url: string }) => {
        calls.push(`resetStart:${o.reset_password_redirect_url}`);
        if (script.resetStartError !== undefined) return Promise.reject(script.resetStartError);
        return known.has(o.email)
          ? Promise.resolve({})
          : Promise.reject(error(404, 'email_not_found'));
      },
      resetByEmail: (o: { token: string }) => {
        calls.push('resetComplete');
        if (script.resetError !== undefined) return Promise.reject(script.resetError);
        if (o.token !== 'good-token') return Promise.reject(error(401, 'unauthorized_credentials'));
        tokens = { session_token: 'st', session_jwt: 'a.b.c' };
        return Promise.resolve({});
      },
    },
    user: {
      getSync: () =>
        tokens === null
          ? null
          : { emails: [{ email: script.signedInEmail ?? 'cached@example.test', verified: false }] },
      get: () =>
        Promise.resolve({
          emails: [],
          webauthn_registrations: script.registrations ?? [],
        }),
      deleteWebauthnRegistration: (id: string) => {
        calls.push(`delete:${id}`);
        return Promise.resolve({});
      },
    },
    oauth: {},
    webauthn: {},
  };
  return { calls, load: () => Promise.resolve({ createStytchHeadlessClient: () => sdk }) };
}

const make = (load: () => Promise<{ createStytchHeadlessClient: () => unknown }>, reset = true) =>
  createStytchSignInProvider({
    publicToken: TOKEN,
    sessionMinutes: 43_200,
    passkeyDomain: 'app.test',
    ...(reset ? { resetPasswordUrl: 'https://app.test/reset-password' } : {}),
    load,
    now: () => STARTED + 1000,
  });

const signUp = (email: string) => ({ method: 'password', step: 'sign_up', email }) as const;
const setPassword = (password = PASSWORD) =>
  ({ method: 'password', step: 'set_password', password }) as const;

describe('password sign-up, email first (AC-01, no enumeration on screen)', () => {
  it('sends only a code, creates no password, and leaves nobody signed in', async () => {
    const { calls, load } = standIn();
    const provider = make(load);
    expect(await provider.signIn(signUp('new@example.test'))).toEqual({ kind: 'code_sent' });
    expect(calls).toEqual(['loginOrCreate:new@example.test']);
    expect(await provider.credential()).toBeUndefined();
  });

  it('puts the code before the password: no password can be set until the code is confirmed', async () => {
    const { calls, load } = standIn();
    const provider = make(load);
    await provider.signIn(signUp('new@example.test'));
    // before the code: refused, nothing sent to the provider
    expect(await provider.signIn(setPassword())).toEqual({ kind: 'failed', reason: 'expired' });
    expect(calls).not.toContain('setPassword');
    expect(
      await provider.signIn({ method: 'email_code', step: 'confirm', code: '123456' }),
    ).toEqual({ kind: 'signed_in' });
    expect(await provider.signIn(setPassword())).toEqual({ kind: 'signed_in' });
    const order = calls.filter((c) => c.startsWith('confirm') || c === 'setPassword');
    expect(order).toEqual(['confirm:m-1', 'setPassword']);
  });

  it('answers a known and a new address with the same outcome and the same call pattern', async () => {
    const fresh = standIn();
    const known = standIn({ known: ['old@example.test'] });
    const a = await make(fresh.load).signIn(signUp('new@example.test'));
    const b = await make(known.load).signIn(signUp('old@example.test'));
    expect(b).toEqual(a);
    expect(known.calls.map((c) => c.split(':')[0])).toEqual(
      fresh.calls.map((c) => c.split(':')[0]),
    );
  });

  it('checks the strength first, for every address, so a weak password always answers weak_password', async () => {
    for (const known of [true, false]) {
      const { calls, load } = standIn({
        signedIn: true,
        signedInEmail: 'a@example.test',
        known: known ? ['a@example.test'] : [],
      });
      const outcome = await make(load).signIn(setPassword('abc'));
      expect(outcome).toEqual({
        kind: 'failed',
        reason: 'weak_password',
        detail: 'Add another word or two.',
      });
      expect(calls).toEqual(['strength:a@example.test']); // never reached the set
    }
  });

  it('never repeats the password in the provider reason', async () => {
    const { load } = standIn({ signedIn: true, signedInEmail: 'a@example.test' });
    const outcome = await make(load).signIn(setPassword('Add'));
    expect(JSON.stringify(outcome)).not.toContain('"detail":"Add another');
    expect(outcome).toEqual({ kind: 'failed', reason: 'weak_password' });
  });

  it('fails closed on a setting that is off and as expired when the fresh-email window has lapsed', async () => {
    const refused = standIn({
      signedIn: true,
      signedInEmail: 'a@example.test',
      createError: error(403, 'user_data_management_off'),
    });
    expect(await make(refused.load).signIn(setPassword())).toEqual({
      kind: 'failed',
      reason: 'unavailable',
    });
    const lapsed = standIn({
      signedIn: true,
      signedInEmail: 'a@example.test',
      createError: error(401, 'session_not_found'),
    });
    expect(await make(lapsed.load).signIn(setPassword())).toEqual({
      kind: 'failed',
      reason: 'expired',
    });
  });

  it('shows the wait state on a rate limit, and a retryable state when the code cannot be sent', async () => {
    const limited = standIn({ otpError: error(429) });
    expect(await make(limited.load).signIn(signUp('a@example.test'))).toEqual({
      kind: 'failed',
      reason: 'rate_limited',
    });
    const down = standIn({ otpError: error(503) });
    expect(await make(down.load).signIn(signUp('b@example.test'))).toEqual({
      kind: 'failed',
      reason: 'unavailable',
    });
  });

  it('does not offer a stale address: the provider session wins, and a new request clears the old one', async () => {
    const { load } = standIn({ signedIn: true, signedInEmail: 'session@example.test' });
    const provider = make(load);
    await provider.restore();
    await provider.signIn({ method: 'email_code', step: 'send', email: 'typed@example.test' });
    // the session's own address is what a code would verify
    expect(provider.accountEmail?.()).toBe('session@example.test');
    const bare = standIn();
    const other = make(bare.load);
    await other.signIn({ method: 'email_code', step: 'send', email: 'first@example.test' });
    await other.signIn({ method: 'password', step: 'reset_start', email: 'second@example.test' });
    expect(other.accountEmail?.()).toBeUndefined();
  });
});

describe('a code belongs to the request that asked for it', () => {
  it('cannot be confirmed after another request has started', async () => {
    const { load } = standIn();
    const provider = make(load);
    await provider.signIn({ method: 'email_code', step: 'send', email: 'a@example.test' });
    await provider.signIn({ method: 'password', step: 'reset_start', email: 'b@example.test' });
    expect(
      await provider.signIn({ method: 'email_code', step: 'confirm', code: '123456' }),
    ).toEqual({ kind: 'failed', reason: 'expired' });
  });
});

describe('password sign-in (AC-04)', () => {
  it('answers a wrong password and an unknown address with the same outcome', async () => {
    const { load } = standIn({ known: ['a@example.test'] });
    const provider = make(load);
    const wrong = await provider.signIn({
      method: 'password',
      email: 'a@example.test',
      password: 'nope',
    });
    const unknown = await provider.signIn({
      method: 'password',
      email: 'z@example.test',
      password: 'nope',
    });
    expect(wrong).toEqual({ kind: 'failed', reason: 'invalid' });
    expect(unknown).toEqual(wrong);
    expect(
      await provider.signIn({ method: 'password', email: 'a@example.test', password: PASSWORD }),
    ).toEqual({ kind: 'signed_in' });
  });
});

describe('password reset (AC-05)', () => {
  it('answers a known and an unknown address alike, and names the reset page as the link target', async () => {
    const { calls, load } = standIn({ known: ['a@example.test'] });
    const provider = make(load);
    const known = await provider.signIn({
      method: 'password',
      step: 'reset_start',
      email: 'a@example.test',
    });
    const unknown = await provider.signIn({
      method: 'password',
      step: 'reset_start',
      email: 'z@example.test',
    });
    expect(known).toEqual({ kind: 'reset_sent' });
    expect(unknown).toEqual(known);
    expect(calls).toEqual([
      'resetStart:https://app.test/reset-password',
      'resetStart:https://app.test/reset-password',
    ]);
  });

  it('shows only a limit or an outage, and has no reset without a page to link to', async () => {
    const limited = standIn({ resetStartError: error(429) });
    expect(
      await make(limited.load).signIn({
        method: 'password',
        step: 'reset_start',
        email: 'a@example.test',
      }),
    ).toEqual({ kind: 'failed', reason: 'rate_limited' });
    const down = standIn({ resetStartError: new TypeError('network') });
    expect(
      await make(down.load).signIn({
        method: 'password',
        step: 'reset_start',
        email: 'a@example.test',
      }),
    ).toEqual({ kind: 'failed', reason: 'unavailable' });
    expect(
      await make(standIn().load, false).signIn({
        method: 'password',
        step: 'reset_start',
        email: 'a@example.test',
      }),
    ).toEqual({ kind: 'failed', reason: 'not_supported' });
  });

  it('completes with a good token and starts the session; a spent or expired token is one stable state', async () => {
    const ok = standIn();
    const provider = make(ok.load);
    expect(
      await provider.signIn({
        method: 'password',
        step: 'reset_complete',
        token: 'good-token',
        password: PASSWORD,
      }),
    ).toEqual({ kind: 'signed_in' });
    expect(await provider.credential()).toBe('a.b.c');
    const spent = make(standIn().load);
    expect(
      await spent.signIn({
        method: 'password',
        step: 'reset_complete',
        token: 'used-token',
        password: PASSWORD,
      }),
    ).toEqual({ kind: 'failed', reason: 'expired' });
    const expired = make(standIn({ resetError: error(401, 'reset_password_token_expired') }).load);
    expect(
      await expired.signIn({
        method: 'password',
        step: 'reset_complete',
        token: 'good-token',
        password: PASSWORD,
      }),
    ).toEqual({ kind: 'failed', reason: 'expired' });
  });

  it('puts the provider reason for a weak new password on the outcome, without the token or password', async () => {
    const weak = standIn({ resetError: error(400, 'weak_password', 'Too common.') });
    const outcome = await make(weak.load).signIn({
      method: 'password',
      step: 'reset_complete',
      token: 'secret-reset-token',
      password: 'abc',
    });
    expect(outcome).toEqual({ kind: 'failed', reason: 'weak_password', detail: 'Too common.' });
    expect(JSON.stringify(outcome)).not.toContain('secret-reset-token');
  });
});

describe('verification resend and the address in play', () => {
  it('attaches the code to the live session only when asked, and signs in by email otherwise', async () => {
    const { calls, load } = standIn({ signedIn: true });
    const provider = make(load);
    await provider.signIn({
      method: 'email_code',
      step: 'send',
      email: 'a@example.test',
      attach: true,
    });
    await provider.signIn({ method: 'email_code', step: 'send', email: 'a@example.test' });
    expect(calls).toEqual(['send:a@example.test', 'loginOrCreate:a@example.test']);
  });

  it('knows the address from the provider session after a reload, or from the page before one, and forgets it at sign-out', async () => {
    const { load } = standIn({ signedIn: true });
    const provider = make(load);
    await provider.restore();
    expect(provider.accountEmail?.()).toBe('cached@example.test');
    const typed = make(standIn().load);
    await typed.signIn({ method: 'password', email: 'typed@example.test', password: 'x' });
    expect(typed.accountEmail?.()).toBe('typed@example.test');
    await typed.signOut();
    expect(typed.accountEmail?.()).toBeUndefined();
  });
});

describe('passkey list and removal', () => {
  const registrations = [
    { webauthn_registration_id: 'wr-1', name: 'Laptop' },
    { webauthn_registration_id: 'wr-2' },
    { webauthn_registration_id: 'wr-3', verified: false },
  ];

  it('lists verified passkeys by id and label only', async () => {
    const { load } = standIn({ signedIn: true, registrations });
    expect(await make(load).listPasskeys?.()).toEqual({
      kind: 'listed',
      passkeys: [
        { id: 'wr-1', label: 'Laptop' },
        { id: 'wr-2', label: 'Passkey 2' },
      ],
    });
  });

  it('lists and removes only for a live session', async () => {
    const out = standIn({ signedIn: false, registrations });
    expect(await make(out.load).listPasskeys?.()).toEqual({ kind: 'failed', reason: 'invalid' });
    expect(await make(out.load).removePasskey?.('wr-1')).toEqual({
      kind: 'failed',
      reason: 'invalid',
    });
    expect(out.calls).toEqual([]);
    const live = standIn({ signedIn: true, registrations });
    expect(await make(live.load).removePasskey?.('wr-1')).toEqual({ kind: 'registered' });
    expect(live.calls).toEqual(['delete:wr-1']);
  });
});
