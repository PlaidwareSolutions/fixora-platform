import { describe, expect, it } from 'vitest';

import { createStytchSignInProvider } from './stytch.js';

/**
 * FIX-SEC-004 Part 3 (AC-08, AC-10): the authenticator-app factor and the login-only email send of
 * the provider's browser adapter, against a stand-in of the SDK's documented headless surface
 * (`totps.create`, `totps.authenticate`, `user.get`, `otps.email.send`). Unverified against a live
 * project until the owner's Part 2 setting exists (AC-14).
 */
const TOKEN = 'public-token-test-0123456789abcdef';
const STARTED = Date.parse('2026-11-07T10:00:00Z');
const QR = 'data:image/png;base64,iVBORw0KGgo=';
const SECRET = 'JBSWY3DPEHPK3PXP';

const fail = (status: number, type?: string) =>
  Object.assign(new Error('provider refusal'), {
    status_code: status,
    ...(type === undefined ? {} : { error_type: type }),
  });

interface Script {
  enrolled?: boolean;
  /** An enrolment that was started but never confirmed (`verified: false`). */
  pending?: boolean;
  createFails?: Error;
  createAnswer?: Record<string, unknown>;
  sendFails?: Error;
  userFails?: boolean;
}

function fakeSdk(script: Script = {}) {
  const calls: string[] = [];
  let tokens: { session_token: string; session_jwt: string } | null = {
    session_token: 'st',
    session_jwt: 'a.b.c',
  };
  const sdk = {
    session: {
      getTokens: () => tokens,
      getSync: () =>
        tokens === null ? null : { started_at: new Date(STARTED).toISOString(), user_id: 'u-1' },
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
          return Promise.resolve({ method_id: 'm-create' });
        },
        send: (_email: string, options: { expiration_minutes: number }) => {
          calls.push(`send:${String(options.expiration_minutes)}`);
          return script.sendFails === undefined
            ? Promise.resolve({ method_id: 'm-send' })
            : Promise.reject(script.sendFails);
        },
      },
      authenticate: (code: string, methodId: string) => {
        calls.push(`otp:${methodId}`);
        return code === '123456'
          ? Promise.resolve({})
          : Promise.reject(fail(401, 'otp_code_not_found'));
      },
    },
    totps: {
      create: (options: { expiration_minutes: number }) => {
        calls.push(`totp.create:${String(options.expiration_minutes)}`);
        if (script.createFails !== undefined) return Promise.reject(script.createFails);
        return Promise.resolve(
          script.createAnswer ?? {
            totp_id: 'totp-1',
            secret: SECRET,
            qr_code: QR,
            recovery_codes: ['aaaa-bbbb-cccc', 'dddd-eeee-ffff'],
          },
        );
      },
      authenticate: (options: { totp_code: string; session_duration_minutes: number }) => {
        calls.push(`totp.authenticate:${String(options.session_duration_minutes)}`);
        if (options.totp_code === '111111') return Promise.reject(fail(429));
        if (options.totp_code === '222222') return Promise.reject(fail(400, 'totp_code_expired'));
        return options.totp_code === '123456'
          ? Promise.resolve({})
          : Promise.reject(fail(401, 'otp_code_not_found'));
      },
    },
    user: {
      get: () => {
        calls.push('user.get');
        if (script.userFails === true) return Promise.reject(new Error('network'));
        return Promise.resolve({
          totps:
            script.enrolled === true
              ? [{ totp_id: 'totp-1', verified: true }]
              : script.pending === true
                ? [{ totp_id: 'totp-0', verified: false }]
                : [],
        });
      },
    },
  };
  return {
    calls,
    signOut: () => {
      tokens = null;
    },
    load: () => Promise.resolve({ createStytchHeadlessClient: () => sdk }),
  };
}

function staffProvider(fake: ReturnType<typeof fakeSdk>, now = STARTED + 60_000) {
  return createStytchSignInProvider({
    publicToken: TOKEN,
    sessionMinutes: 480,
    passkeyDomain: 'ops.test',
    createUsers: false,
    now: () => now,
    load: fake.load,
  });
}

describe('the second factor (TOTP) of the provider adapter', () => {
  it('reads whether the person has an enrolled authenticator', async () => {
    const enrolled = staffProvider(fakeSdk({ enrolled: true }));
    expect(await enrolled.secondFactor?.status()).toBe('enrolled');
    expect(await staffProvider(fakeSdk()).secondFactor?.status()).toBe('not_enrolled');
    // a started but unconfirmed enrolment is not an authenticator
    expect(await staffProvider(fakeSdk({ pending: true })).secondFactor?.status()).toBe(
      'not_enrolled',
    );
    expect(await staffProvider(fakeSdk({ userFails: true })).secondFactor?.status()).toBe(
      'unknown',
    );
  });

  it('enrols end to end: the secret, the QR image and the recovery codes, then the first code', async () => {
    const fake = fakeSdk();
    const factor = staffProvider(fake).secondFactor;
    const started = await factor?.startEnrolment();
    expect(started).toEqual({
      kind: 'started',
      enrolment: {
        secret: SECRET,
        qrImage: QR,
        recoveryCodes: ['aaaa-bbbb-cccc', 'dddd-eeee-ffff'],
      },
    });
    expect(await factor?.confirmEnrolment('123456')).toEqual({ kind: 'verified' });
    // the enrolment expires after the implementation bound; the session length is the staff 8 hours
    expect(fake.calls).toEqual(['user.get', 'totp.create:10', 'totp.authenticate:480']);
  });

  it('refuses to start an enrolment for a person who already has an authenticator (trust on first use, m-1)', async () => {
    const fake = fakeSdk({ enrolled: true });
    expect(await staffProvider(fake).secondFactor?.startEnrolment()).toEqual({
      kind: 'failed',
      reason: 'not_supported',
    });
    expect(fake.calls).toEqual(['user.get']); // never totps.create
  });

  it('a bare base64 QR is made a data URL, anything else is dropped, and a missing secret fails', async () => {
    const bare = staffProvider(
      fakeSdk({ createAnswer: { secret: SECRET, qr_code: 'iVBORw0KGgo=', recovery_codes: [] } }),
    );
    expect(await bare.secondFactor?.startEnrolment()).toMatchObject({
      enrolment: { qrImage: QR },
    });
    const odd = staffProvider(
      fakeSdk({
        createAnswer: { secret: SECRET, qr_code: 'javascript:alert(1)', recovery_codes: [7] },
      }),
    );
    expect(await odd.secondFactor?.startEnrolment()).toEqual({
      kind: 'started',
      enrolment: { secret: SECRET, recoveryCodes: [] },
    });
    const none = staffProvider(fakeSdk({ createAnswer: { qr_code: QR } }));
    expect(await none.secondFactor?.startEnrolment()).toEqual({
      kind: 'failed',
      reason: 'unavailable',
    });
  });

  it('challenges with a code: a wrong, expired or rate-limited code is a stable reason with no detail', async () => {
    const fake = fakeSdk({ enrolled: true });
    const factor = staffProvider(fake).secondFactor;
    expect(await factor?.challenge('654321')).toEqual({ kind: 'failed', reason: 'invalid' });
    expect(await factor?.challenge('222222')).toEqual({ kind: 'failed', reason: 'expired' });
    expect(await factor?.challenge('111111')).toEqual({ kind: 'failed', reason: 'rate_limited' });
    expect(await factor?.challenge('123456')).toEqual({ kind: 'verified' });
  });

  it('refuses a code that is not six digits without asking the provider', async () => {
    const fake = fakeSdk({ enrolled: true });
    const factor = staffProvider(fake).secondFactor;
    for (const code of ['', '12345', '1234567', 'abcdef', '123 456']) {
      expect(await factor?.challenge(code)).toEqual({ kind: 'failed', reason: 'invalid' });
      expect(await factor?.confirmEnrolment(code)).toEqual({ kind: 'failed', reason: 'invalid' });
    }
    expect(fake.calls).toEqual([]);
  });

  it('fails closed with not_supported when the project does not offer the factor (Part 2 not done)', async () => {
    for (const refusal of [
      fail(400, 'totp_not_enabled'),
      fail(403, 'no_match_for_sdk'),
      fail(404),
    ]) {
      const factor = staffProvider(fakeSdk({ createFails: refusal })).secondFactor;
      expect(await factor?.startEnrolment()).toEqual({ kind: 'failed', reason: 'not_supported' });
    }
    const limited = staffProvider(fakeSdk({ createFails: fail(429) })).secondFactor;
    expect(await limited?.startEnrolment()).toEqual({ kind: 'failed', reason: 'rate_limited' });
    const ended = staffProvider(
      fakeSdk({ createFails: fail(401, 'session_not_found') }),
    ).secondFactor;
    expect(await ended?.startEnrolment()).toEqual({ kind: 'failed', reason: 'expired' });
    const down = staffProvider(fakeSdk({ createFails: new Error('network') })).secondFactor;
    expect(await down?.startEnrolment()).toEqual({ kind: 'failed', reason: 'unavailable' });
  });

  it('never starts a session: without one, or past the 8-hour cap, every call is refused', async () => {
    const fake = fakeSdk();
    fake.signOut();
    const factor = staffProvider(fake).secondFactor;
    expect(await factor?.status()).toBe('unknown');
    expect(await factor?.startEnrolment()).toEqual({ kind: 'failed', reason: 'expired' });
    expect(await factor?.challenge('123456')).toEqual({ kind: 'failed', reason: 'expired' });
    const old = fakeSdk({ enrolled: true });
    const late = staffProvider(old, STARTED + 8 * 3_600_000 + 1).secondFactor;
    expect(await late?.challenge('123456')).toEqual({ kind: 'failed', reason: 'expired' });
    expect(fake.calls.concat(old.calls)).toEqual([]);
  });
});

describe('the login-only email send of the staff console (M-1, D14)', () => {
  it('sends to an existing user only and never creates one', async () => {
    const fake = fakeSdk();
    const provider = staffProvider(fake);
    expect(
      await provider.signIn({ method: 'email_code', step: 'send', email: 'staff@example.test' }),
    ).toEqual({ kind: 'code_sent' });
    expect(
      await provider.signIn({ method: 'email_code', step: 'confirm', code: '123456' }),
    ).toEqual({ kind: 'signed_in' });
    expect(fake.calls).toEqual(['send:10', 'otp:m-send']);
  });

  it('answers an unknown address exactly as a known one, then refuses its code as invalid', async () => {
    for (const refusal of [fail(404, 'email_not_found'), fail(400, 'user_not_found')]) {
      const fake = fakeSdk({ sendFails: refusal });
      const provider = staffProvider(fake);
      expect(
        await provider.signIn({ method: 'email_code', step: 'send', email: 'nobody@example.test' }),
      ).toEqual({ kind: 'code_sent' });
      expect(
        await provider.signIn({ method: 'email_code', step: 'confirm', code: '123456' }),
      ).toEqual({ kind: 'failed', reason: 'invalid' });
      expect(fake.calls).toEqual(['send:10']); // no code was checked, nobody was created
    }
  });

  it('other send failures keep their meaning', async () => {
    const provider = staffProvider(fakeSdk({ sendFails: fail(429) }));
    expect(
      await provider.signIn({ method: 'email_code', step: 'send', email: 'staff@example.test' }),
    ).toEqual({ kind: 'failed', reason: 'rate_limited' });
  });

  it('the homeowner default still creates on first sign-in', async () => {
    const fake = fakeSdk();
    const provider = createStytchSignInProvider({
      publicToken: TOKEN,
      sessionMinutes: 43_200,
      passkeyDomain: 'app.test',
      now: () => STARTED,
      load: fake.load,
    });
    await provider.signIn({ method: 'email_code', step: 'send', email: 'home@example.test' });
    expect(fake.calls).toEqual(['loginOrCreate']);
  });
});
