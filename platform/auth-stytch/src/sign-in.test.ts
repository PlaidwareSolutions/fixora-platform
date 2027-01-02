import { inspect } from 'node:util';

import { BearerCredential } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import type { StytchConfig } from './config.js';
import { STYTCH_API_ORIGINS, createStytchServerSignInProvider } from './sign-in.js';

const PROJECT_ID = 'fixture-project-0000';
const SECRET = 'fixture-stytch-secret-0000';
const SESSION_TOKEN = 'fixture-session-token_0123';
const SESSION_JWT = 'fixturehead.fixturebody.fixturesig';
const USER_ID = 'user-test-00000000-0000-4000-8000-000000000000';
const EMAIL = 'staff@example.test';
const STARTED = '2026-11-28T08:00:00.000Z';

const CONFIG: StytchConfig = Object.freeze({
  AUTH_PROVIDER: 'unselected',
  STYTCH_PROJECT_ID: PROJECT_ID,
  STYTCH_SECRET: new SecretValue(SECRET),
  STYTCH_ENV: 'test',
});

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly redirect: RequestInit['redirect'];
}

type Script = Record<string, { status: number; body: unknown } | Error>;

function harness(
  script: Script,
  extra: Partial<Parameters<typeof createStytchServerSignInProvider>[0]> = {},
) {
  const calls: Call[] = [];
  const fetcher = (url: string, init?: RequestInit): Promise<Response> => {
    const path = new URL(url).pathname;
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      redirect: init?.redirect,
    });
    const answer = script[path] ?? { status: 404, body: { error_type: 'not_scripted' } };
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
  };
  const provider = createStytchServerSignInProvider({
    config: CONFIG,
    fetch: fetcher as unknown as typeof fetch,
    ...extra,
  });
  return { provider, calls };
}

const sessionAnswer = (extra: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    status_code: 200,
    user_id: USER_ID,
    session_token: SESSION_TOKEN,
    session_jwt: SESSION_JWT,
    session: {
      session_id: 'session-test-1',
      user_id: USER_ID,
      started_at: STARTED,
      authentication_factors: [{ type: 'otp', delivery_method: 'email' }],
    },
    ...extra,
  },
});

const refused = (status: number, type?: string) => ({
  status,
  body: type === undefined ? {} : { error_type: type, error_message: 'x' },
});

describe('the Stytch server sign-in adapter (FIX-SEC-005 D10)', () => {
  test('uses the vendor host of the environment with basic authentication, and no SDK', async () => {
    const { provider, calls } = harness({
      '/v1/otps/email/send': { status: 200, body: { email_id: 'email-test-1', user_id: USER_ID } },
    });
    await provider.sendEmailCode(EMAIL);
    expect(calls[0]?.url).toBe(`${STYTCH_API_ORIGINS.test}/v1/otps/email/send`);
    expect(calls[0]?.headers.authorization).toBe(
      `Basic ${Buffer.from(`${PROJECT_ID}:${SECRET}`).toString('base64')}`,
    );
  });

  test('every call that carries the project secret refuses to follow a redirect (MINOR-2)', async () => {
    const { provider, calls } = harness({
      '/v1/otps/email/send': { status: 200, body: { email_id: 'e' } },
      '/v1/otps/authenticate': sessionAnswer(),
      '/v1/sessions/authenticate': sessionAnswer(),
      '/v1/sessions/revoke': { status: 200, body: {} },
      [`/v1/users/${USER_ID}`]: { status: 200, body: { totps: [] } },
      '/v1/totps': { status: 200, body: { secret: 'S' } },
      '/v1/totps/authenticate': sessionAnswer(),
    });
    const token = new BearerCredential(SESSION_TOKEN);
    await provider.sendEmailCode(EMAIL);
    await provider.confirmEmailCode(new BearerCredential('e'), '123456');
    await provider.refresh(token);
    await provider.startEnrolment(USER_ID);
    await provider.authenticateTotp(USER_ID, token, '246810');
    await provider.revoke(token);
    expect(calls).toHaveLength(7);
    for (const call of calls) {
      expect(call.redirect, call.url).toBe('error');
      expect(call.headers.authorization).toMatch(/^Basic /);
    }
  });

  test('the email code is the login-only send, never login-or-create', async () => {
    const { provider, calls } = harness({
      '/v1/otps/email/send': { status: 200, body: { email_id: 'email-test-1' } },
    });
    const sent = await provider.sendEmailCode(EMAIL);
    expect(sent.kind).toBe('sent');
    expect(sent.kind === 'sent' ? sent.attempt?.reveal() : undefined).toBe('email-test-1');
    expect(calls.map((c) => c.url)).toEqual([`${STYTCH_API_ORIGINS.test}/v1/otps/email/send`]);
    expect(calls[0]?.body).toEqual({ email: EMAIL, expiration_minutes: 10 });
  });

  test('an unknown address answers sent with no attempt (no enumeration)', async () => {
    for (const answer of [refused(404, 'email_not_found'), refused(400, 'user_not_found')]) {
      const { provider } = harness({ '/v1/otps/email/send': answer });
      expect(await provider.sendEmailCode(EMAIL)).toEqual({ kind: 'sent' });
    }
  });

  test('a send the vendor rate-limits, or cannot serve, is a failure with a stable reason', async () => {
    expect(
      await harness({ '/v1/otps/email/send': refused(429) }).provider.sendEmailCode(EMAIL),
    ).toEqual({
      kind: 'failed',
      reason: 'rate_limited',
    });
    expect(
      await harness({ '/v1/otps/email/send': refused(500) }).provider.sendEmailCode(EMAIL),
    ).toEqual({ kind: 'failed', reason: 'unavailable' });
    expect(
      await harness({ '/v1/otps/email/send': new Error('down') }).provider.sendEmailCode(EMAIL),
    ).toEqual({ kind: 'failed', reason: 'unavailable' });
    expect(
      await harness({
        '/v1/otps/email/send': refused(401, 'unauthorized_credentials'),
      }).provider.sendEmailCode(EMAIL),
    ).toEqual({ kind: 'failed', reason: 'unavailable' });
  });

  test('the code starts an eight-hour session and maps it, start time included', async () => {
    const { provider, calls } = harness({ '/v1/otps/authenticate': sessionAnswer() });
    const outcome = await provider.confirmEmailCode(new BearerCredential('email-test-1'), '123456');
    expect(calls[0]?.body).toEqual({
      method_id: 'email-test-1',
      code: '123456',
      session_duration_minutes: 480,
    });
    expect(outcome.kind).toBe('signed_in');
    if (outcome.kind !== 'signed_in') return;
    expect(outcome.session.subject).toBe(USER_ID);
    expect(outcome.session.id).toBe('session-test-1');
    expect(outcome.session.startedAt).toBe(Date.parse(STARTED));
    expect(outcome.session.bearer.reveal()).toBe(SESSION_JWT);
    expect(outcome.session.sessionToken.reveal()).toBe(SESSION_TOKEN);
  });

  test('an answer without a start time, a JWT or a user is not trusted (fails closed)', async () => {
    const broken = [
      sessionAnswer({ session: { user_id: USER_ID } }),
      sessionAnswer({ session: { user_id: USER_ID, started_at: '2026-11-28 08:00:00' } }),
      sessionAnswer({ session_jwt: 'not-a-jwt' }),
      sessionAnswer({ session_token: 'has space' }),
      sessionAnswer({ user_id: undefined, session: { started_at: STARTED } }),
    ];
    for (const answer of broken) {
      const { provider } = harness({ '/v1/otps/authenticate': answer });
      expect(await provider.confirmEmailCode(new BearerCredential('m'), '123456')).toEqual({
        kind: 'failed',
        reason: 'unavailable',
      });
    }
  });

  test('a wrong, expired or malformed code is refused with a stable reason', async () => {
    expect(
      await harness({
        '/v1/otps/authenticate': refused(401, 'otp_code_not_found'),
      }).provider.confirmEmailCode(new BearerCredential('m'), '123456'),
    ).toEqual({ kind: 'failed', reason: 'invalid' });
    expect(
      await harness({
        '/v1/otps/authenticate': refused(400, 'otp_expired'),
      }).provider.confirmEmailCode(new BearerCredential('m'), '123456'),
    ).toEqual({ kind: 'failed', reason: 'expired' });
    const { provider, calls } = harness({});
    expect(await provider.confirmEmailCode(new BearerCredential('m'), '12345')).toEqual({
      kind: 'failed',
      reason: 'invalid',
    });
    expect(calls).toEqual([]);
  });

  test('the session check sends no duration, so it never extends the session', async () => {
    const { provider, calls } = harness({ '/v1/sessions/authenticate': sessionAnswer() });
    const outcome = await provider.refresh(new BearerCredential(SESSION_TOKEN));
    expect(calls[0]?.body).toEqual({ session_token: SESSION_TOKEN });
    expect(outcome.kind).toBe('active');
  });

  test('a session the vendor no longer knows has ended; another failure is unavailable', async () => {
    for (const type of ['session_not_found', 'session_expired', 'invalid_session_token']) {
      expect(
        await harness({ '/v1/sessions/authenticate': refused(404, type) }).provider.refresh(
          new BearerCredential(SESSION_TOKEN),
        ),
        type,
      ).toEqual({ kind: 'ended' });
    }
    for (const answer of [
      refused(500),
      refused(400),
      refused(401, 'unauthorized_credentials'),
      new Error('x'),
    ]) {
      expect(
        await harness({ '/v1/sessions/authenticate': answer }).provider.refresh(
          new BearerCredential(SESSION_TOKEN),
        ),
      ).toEqual({ kind: 'failed', reason: 'unavailable' });
    }
  });

  test('the authenticator: status from the verified entries, an enrolment, the code on the session', async () => {
    const { provider, calls } = harness({
      [`/v1/users/${USER_ID}`]: {
        status: 200,
        body: { totps: [{ totp_id: 't', verified: false }] },
      },
      '/v1/totps': {
        status: 200,
        body: {
          secret: 'SECRETFIXTURE',
          qr_code: 'iVBORw0KGgo=',
          recovery_codes: ['r-1', 'r-2', ''],
        },
      },
      '/v1/totps/authenticate': sessionAnswer(),
    });
    expect(await provider.secondFactorStatus(USER_ID)).toBe('not_enrolled');
    const started = await provider.startEnrolment(USER_ID);
    expect(started).toEqual({
      kind: 'started',
      enrolment: {
        secret: 'SECRETFIXTURE',
        qrImage: 'data:image/png;base64,iVBORw0KGgo=',
        recoveryCodes: ['r-1', 'r-2'],
      },
    });
    expect(calls.find((c) => c.url.endsWith('/v1/totps'))?.body).toEqual({
      user_id: USER_ID,
      expiration_minutes: 10,
    });
    const verified = await provider.authenticateTotp(
      USER_ID,
      new BearerCredential(SESSION_TOKEN),
      '246810',
    );
    expect(verified.kind).toBe('signed_in');
    expect(calls.at(-1)?.body).toEqual({
      user_id: USER_ID,
      totp_code: '246810',
      session_token: SESSION_TOKEN,
    });
  });

  test('a person with a verified authenticator cannot enrol another (FIX-SEC-004 D13a)', async () => {
    const { provider, calls } = harness({
      [`/v1/users/${USER_ID}`]: {
        status: 200,
        body: { totps: [{ totp_id: 't', verified: true }] },
      },
    });
    expect(await provider.secondFactorStatus(USER_ID)).toBe('enrolled');
    expect(await provider.startEnrolment(USER_ID)).toEqual({
      kind: 'failed',
      reason: 'not_supported',
    });
    expect(calls.some((c) => c.url.endsWith('/v1/totps'))).toBe(false);
  });

  test('a project without the authenticator setting fails closed as not supported', async () => {
    const { provider } = harness({
      [`/v1/users/${USER_ID}`]: { status: 200, body: { totps: [] } },
      '/v1/totps': refused(400, 'totp_not_enabled'),
    });
    expect(await provider.startEnrolment(USER_ID)).toEqual({
      kind: 'failed',
      reason: 'not_supported',
    });
  });

  test('revocation answers whether the session is ended', async () => {
    expect(
      await harness({ '/v1/sessions/revoke': { status: 200, body: {} } }).provider.revoke(
        new BearerCredential('t'),
      ),
    ).toBe(true);
    expect(
      await harness({ '/v1/sessions/revoke': refused(404, 'session_not_found') }).provider.revoke(
        new BearerCredential('t'),
      ),
    ).toBe(true);
    expect(
      await harness({ '/v1/sessions/revoke': refused(500) }).provider.revoke(
        new BearerCredential('t'),
      ),
    ).toBe(false);
  });

  test('only a loopback http origin may replace the vendor host', async () => {
    const { provider, calls } = harness(
      { '/v1/otps/email/send': { status: 200, body: { email_id: 'e' } } },
      { apiOrigin: 'http://127.0.0.1:5602' },
    );
    await provider.sendEmailCode(EMAIL);
    expect(calls[0]?.url).toBe('http://127.0.0.1:5602/v1/otps/email/send');
    for (const bad of [
      'https://evil.example',
      'http://evil.example:80',
      'http://127.0.0.1.evil:1',
      'http://127.0.0.1:5602/',
    ]) {
      expect(() => harness({}, { apiOrigin: bad }), bad).toThrow(TypeError);
    }
  });

  test('a production process refuses the vendor test environment', () => {
    expect(() => harness({}, { appEnv: 'production' })).toThrow();
  });

  test('no failure carries the secret, a token, a code or an address', async () => {
    const { provider } = harness({
      '/v1/otps/email/send': new Error(`boom ${EMAIL}`),
      '/v1/otps/authenticate': refused(400, 'otp_code_not_found'),
    });
    const outcomes = [
      await provider.sendEmailCode(EMAIL),
      await provider.confirmEmailCode(new BearerCredential('method-x'), '123456'),
      await provider.refresh(new BearerCredential(SESSION_TOKEN)),
    ];
    const rendered = outcomes
      .map((o) => `${JSON.stringify(o)} ${inspect(o, { depth: 5 })}`)
      .join('\n');
    for (const value of [SECRET, PROJECT_ID, SESSION_TOKEN, EMAIL, '123456', 'method-x']) {
      expect(rendered).not.toContain(value);
    }
  });
});
