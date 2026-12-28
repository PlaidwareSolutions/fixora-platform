import { inspect } from 'node:util';

import { isProviderFailure } from '@fixora/platform-adapters';
import { BearerCredential } from '@fixora/platform-auth';
import { ConfigError, SecretValue } from '@fixora/platform-config';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { type StytchConfig, stytchSettingsFrom } from './config.js';
import {
  STYTCH_DEFAULT_TIMEOUT_MS,
  STYTCH_SESSIONS_AUTHENTICATE_URLS,
  createStytchAuthenticationProvider,
} from './provider.js';

const PROJECT_ID = 'fixture-project-0000';
const SECRET = 'fixture-stytch-secret-0000';
const SESSION_TOKEN = 'fixture-session-token_0123';
const SESSION_JWT = 'fixturehead.fixturebody.fixturesig';
const USER_ID = 'user-test-00000000-0000-4000-8000-000000000000';

const CONFIG: StytchConfig = Object.freeze({
  AUTH_PROVIDER: 'stytch',
  STYTCH_PROJECT_ID: PROJECT_ID,
  STYTCH_SECRET: new SecretValue(SECRET),
  STYTCH_ENV: 'test',
});

type Answer = { status?: number; body?: string } | Error;
interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

/** A fetch stand-in: records each request and answers as scripted. */
function scriptedFetch(answer: Answer) {
  const calls: Call[] = [];
  const fetcher = (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init: init ?? {} });
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(new Response(answer.body ?? '', { status: answer.status ?? 200 }));
  };
  return { fetch: fetcher as unknown as typeof fetch, calls };
}

function providerFor(answer: Answer, config: StytchConfig = CONFIG) {
  const http = scriptedFetch(answer);
  const provider = createStytchAuthenticationProvider({ config, fetch: http.fetch });
  return { provider, calls: http.calls };
}

const json = (value: unknown, status = 200): Answer => ({ status, body: JSON.stringify(value) });
const authenticated = json({ status_code: 200, session: { user_id: USER_ID } });

/** Neither the secret, the credential nor the answer may appear where an error can be rendered. */
function expectNoLeak(error: unknown, ...also: string[]) {
  const rendered = [String(error), JSON.stringify(error), inspect(error, { depth: 10 })].join('\n');
  for (const value of [SECRET, SESSION_TOKEN, SESSION_JWT, PROJECT_ID, ...also]) {
    expect(rendered).not.toContain(value);
  }
}

async function failureOf(answer: Answer, token = SESSION_TOKEN) {
  const { provider } = providerFor(answer);
  const error: unknown = await provider.verify(new BearerCredential(token)).then(
    () => {
      throw new Error('expected a failure, got a verdict');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(Error);
  expect(isProviderFailure(error)).toBe(true);
  expectNoLeak(error, token);
  return error as { code: string; details: unknown };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createStytchAuthenticationProvider (FIX-HO-001, decision D5)', () => {
  test('is named stytch and authenticates a 200 answer as the Stytch user id', async () => {
    const { provider, calls } = providerFor(authenticated);
    expect(provider.name).toBe('stytch');
    const verdict = await provider.verify(new BearerCredential(SESSION_TOKEN));
    expect(verdict).toEqual({ kind: 'authenticated', subject: USER_ID });
    expect(Object.isFrozen(verdict)).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test('posts to the test host with basic authentication, revealing the secret only in that header', async () => {
    const { provider, calls } = providerFor(authenticated);
    await provider.verify(new BearerCredential(SESSION_TOKEN));
    const [call] = calls;
    expect(call?.url).toBe('https://test.stytch.com/v1/sessions/authenticate');
    expect(call?.init.method).toBe('POST');
    expect(call?.init.redirect).toBe('error');
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    const headers = call?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(
      `Basic ${Buffer.from(`${PROJECT_ID}:${SECRET}`).toString('base64')}`,
    );
    expect(headers['content-type']).toBe('application/json');
    expect(call?.init.body).not.toContain(SECRET);
  });

  test('uses the live host for a live project', async () => {
    const { provider, calls } = providerFor(authenticated, { ...CONFIG, STYTCH_ENV: 'live' });
    await provider.verify(new BearerCredential(SESSION_TOKEN));
    expect(calls[0]?.url).toBe('https://api.stytch.com/v1/sessions/authenticate');
    expect(STYTCH_SESSIONS_AUTHENTICATE_URLS.live).toBe(calls[0]?.url);
  });

  test('sends three dot-separated segments as session_jwt and anything else as session_token', async () => {
    const { provider, calls } = providerFor(authenticated);
    await provider.verify(new BearerCredential(SESSION_JWT));
    await provider.verify(new BearerCredential(SESSION_TOKEN));
    await provider.verify(new BearerCredential('two.segments'));
    await provider.verify(new BearerCredential('four.dotted.token.parts'));
    expect(calls.map((call) => JSON.parse(call.init.body as string) as unknown)).toEqual([
      { session_jwt: SESSION_JWT },
      { session_token: SESSION_TOKEN },
      { session_token: 'two.segments' },
      { session_token: 'four.dotted.token.parts' },
    ]);
  });

  test.each([
    ['401 session not found', 401, 'session_not_found'],
    ['404 session not found', 404, 'session_not_found'],
    ['401 invalid session token', 401, 'invalid_session_token'],
    ['400 invalid session JWT', 400, 'invalid_session_jwt'],
  ])('%s is invalid', async (_label, status, errorType) => {
    const { provider } = providerFor(json({ error_type: errorType }, status));
    expect(await provider.verify(new BearerCredential(SESSION_TOKEN))).toEqual({
      kind: 'invalid',
    });
  });

  test.each([
    ['401', 401, 'session_expired'],
    ['404', 404, 'jwt_expired'],
  ])('a %s with a documented expiry type is expired', async (_label, status, errorType) => {
    const { provider } = providerFor(json({ error_type: errorType }, status));
    expect(await provider.verify(new BearerCredential(SESSION_JWT))).toEqual({ kind: 'expired' });
  });

  // review finding D: these read as a bad credential before, signing a valid person out
  test.each([
    ['408 request timeout', 408, { status_code: 408 }],
    ['403 from an intermediary without a vendor type', 403, { status_code: 403 }],
    ['409 with an unreadable body', 409, 'not json'],
    ['418 with an array body', 418, []],
    ['400 with an undocumented type', 400, { error_type: 'invalid_token_format' }],
    ['400 with an undocumented expiry-like type', 400, { error_type: 'Token_Expired' }],
  ])('%s is an operational failure, never a verdict', async (_label, status, body) => {
    const answer = typeof body === 'string' ? { status, body } : json(body, status);
    const error = await failureOf(answer);
    expect(error.code).toBe('PROVIDER_INVALID_RESPONSE');
  });

  test('a refusal of the project credentials themselves is a failure, never invalid', async () => {
    const error = await failureOf(json({ error_type: 'unauthorized_credentials' }, 401));
    expect(error.code).toBe('PROVIDER_REJECTED');
  });

  test.each([
    [429, 'PROVIDER_UNAVAILABLE'],
    [500, 'PROVIDER_UNAVAILABLE'],
    [502, 'PROVIDER_UNAVAILABLE'],
    [503, 'PROVIDER_UNAVAILABLE'],
    [201, 'PROVIDER_INVALID_RESPONSE'],
    [302, 'PROVIDER_INVALID_RESPONSE'],
  ])('status %i throws %s', async (status, code) => {
    const error = await failureOf({ status, body: JSON.stringify({ secret_echo: SECRET }) });
    expect(error.code).toBe(code);
  });

  test('a network failure throws an outcome-unknown provider failure without the cause', async () => {
    const error = await failureOf(new TypeError(`fetch failed for ${SESSION_TOKEN}`));
    expect(error.code).toBe('PROVIDER_OUTCOME_UNKNOWN');
    expect((error as { cause?: unknown }).cause).toBeUndefined();
  });

  test.each([
    ['not JSON', 'oops <html>'],
    ['an empty body', ''],
    ['no session', JSON.stringify({ status_code: 200 })],
    ['a session without user_id', JSON.stringify({ session: {} })],
    ['an empty user_id', JSON.stringify({ session: { user_id: '' } })],
    ['a blank user_id', JSON.stringify({ session: { user_id: '   ' } })],
    ['a numeric user_id', JSON.stringify({ session: { user_id: 7 } })],
    ['a user_id over the subject bound', JSON.stringify({ session: { user_id: 'u'.repeat(257) } })],
    ['a user_id with a control character', JSON.stringify({ session: { user_id: 'user\n1' } })],
    ['a JSON array', JSON.stringify([{ session: { user_id: USER_ID } }])],
  ])('a 200 with %s throws PROVIDER_INVALID_RESPONSE', async (_label, body) => {
    const error = await failureOf({ status: 200, body });
    expect(error.code).toBe('PROVIDER_INVALID_RESPONSE');
    expectNoLeak(error, body === '' ? SECRET : body);
  });

  test('a 200 whose body cannot be read throws', async () => {
    const broken = new ReadableStream({
      start(controller) {
        controller.error(new Error(`stream broke with ${SECRET}`));
      },
    });
    const fetcher = () => Promise.resolve(new Response(broken, { status: 200 }));
    const provider = createStytchAuthenticationProvider({
      config: CONFIG,
      fetch: fetcher,
    });
    const error: unknown = await provider
      .verify(new BearerCredential(SESSION_TOKEN))
      .catch((e: unknown) => e);
    expect(isProviderFailure(error)).toBe(true);
    expectNoLeak(error);
  });

  test('a call that outlasts the timeout is aborted and throws', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetcher = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        signal = init?.signal ?? undefined;
        signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    const provider = createStytchAuthenticationProvider({
      config: CONFIG,
      fetch: fetcher as unknown as typeof fetch,
      timeoutMs: 250,
    });
    const pending = provider.verify(new BearerCredential(SESSION_TOKEN)).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(249);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await pending;
    expect(signal?.aborted).toBe(true);
    expect(isProviderFailure(error)).toBe(true);
    expect((error as { code: string }).code).toBe('PROVIDER_OUTCOME_UNKNOWN');
    expectNoLeak(error);
  });

  test('the default timeout is 5000 ms and an out-of-range timeout is refused at creation', () => {
    expect(STYTCH_DEFAULT_TIMEOUT_MS).toBe(5000);
    for (const timeoutMs of [0, -1, 1.5, 60_001, Number.NaN]) {
      expect(() => createStytchAuthenticationProvider({ config: CONFIG, timeoutMs })).toThrow(
        TypeError,
      );
    }
  });

  test('refuses to be created without the stytch selection or its keys, naming keys only', () => {
    expect(() =>
      createStytchAuthenticationProvider({ config: { ...CONFIG, AUTH_PROVIDER: 'unselected' } }),
    ).toThrow(TypeError);
    const error: unknown = (() => {
      try {
        createStytchAuthenticationProvider({
          config: { ...CONFIG, STYTCH_SECRET: undefined, STYTCH_ENV: undefined },
        });
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings.map((finding) => finding.key)).toEqual([
      'STYTCH_SECRET',
      'STYTCH_ENV',
    ]);
    expectNoLeak(error);
    expect(() =>
      createStytchAuthenticationProvider({ config: CONFIG, fetch: 'x' as unknown as typeof fetch }),
    ).toThrow(TypeError);
  });

  test('the verdict carries nothing of the vendor answer', async () => {
    const { provider } = providerFor(
      json({ session: { user_id: USER_ID, attributes: { ip_address: '1' } }, user: { x: 1 } }),
    );
    const verdict = await provider.verify(new BearerCredential(SESSION_TOKEN));
    expect(Object.keys(verdict).sort()).toEqual(['kind', 'subject']);
  });
});

describe('stytchSettingsFrom', () => {
  test('is undefined while no provider is selected, keys present or not', () => {
    expect(
      stytchSettingsFrom({
        AUTH_PROVIDER: 'unselected',
        STYTCH_PROJECT_ID: undefined,
        STYTCH_SECRET: undefined,
        STYTCH_ENV: undefined,
      }),
    ).toBeUndefined();
    expect(stytchSettingsFrom({ ...CONFIG, AUTH_PROVIDER: 'unselected' })).toBeUndefined();
  });

  test('returns the three settings with stytch selected', () => {
    const settings = stytchSettingsFrom(CONFIG);
    expect(settings?.projectId).toBe(PROJECT_ID);
    expect(settings?.environment).toBe('test');
    expect(settings?.secret.reveal()).toBe(SECRET);
    expect(JSON.stringify(settings)).not.toContain(SECRET);
  });

  test('refuses the test environment in production, and allows it elsewhere (review 21)', () => {
    let error: unknown;
    try {
      stytchSettingsFrom(CONFIG, 'production');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).findings).toEqual([
      expect.objectContaining({ code: 'CONFIG_INVALID', key: 'STYTCH_ENV' }),
    ]);
    expect((error as ConfigError).message).not.toContain(SECRET);
    expect(stytchSettingsFrom(CONFIG, 'staging')?.environment).toBe('test');
    expect(stytchSettingsFrom({ ...CONFIG, STYTCH_ENV: 'live' }, 'production')?.environment).toBe(
      'live',
    );
  });

  test('throws one CONFIG_MISSING finding per missing key with stytch selected', () => {
    let error: unknown;
    try {
      stytchSettingsFrom({
        AUTH_PROVIDER: 'stytch',
        STYTCH_PROJECT_ID: undefined,
        STYTCH_SECRET: undefined,
        STYTCH_ENV: undefined,
      });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    const findings = (error as ConfigError).findings;
    expect(findings.map((finding) => [finding.code, finding.section, finding.key])).toEqual([
      ['CONFIG_MISSING', 'stytch', 'STYTCH_PROJECT_ID'],
      ['CONFIG_MISSING', 'stytch', 'STYTCH_SECRET'],
      ['CONFIG_MISSING', 'stytch', 'STYTCH_ENV'],
    ]);
  });
});

describe('authentication facts (ADR-0014 decision 1; vendor field names unverified live)', () => {
  const verifyWith = async (answer: Answer) => {
    const { provider } = providerFor(answer);
    return provider.verify(new BearerCredential(SESSION_TOKEN));
  };
  const session = (factors: unknown[]) => ({ user_id: USER_ID, authentication_factors: factors });

  test('maps the latest factor time, the closed factor kinds and the verified email', async () => {
    const verdict = await verifyWith(
      json({
        session: session([
          { type: 'otp', delivery_method: 'email', last_authenticated_at: '2026-11-03T10:00:00Z' },
          {
            type: 'webauthn',
            delivery_method: 'webauthn_registration',
            last_authenticated_at: '2026-11-03T10:05:00Z',
          },
          { type: 'otp', delivery_method: 'sms', last_authenticated_at: '2026-11-03T09:00:00Z' },
          {
            type: 'oauth',
            delivery_method: 'oauth_google',
            last_authenticated_at: '2026-11-03T08:00:00Z',
          },
          {
            type: 'password',
            delivery_method: 'knowledge',
            last_authenticated_at: '2026-11-03T08:00:00Z',
          },
          {
            type: 'sso',
            delivery_method: 'sso_saml',
            last_authenticated_at: '2026-11-03T08:00:00Z',
          },
        ]),
        user: { emails: [{ email: 'a@example.test', verified: true }] },
      }),
    );
    expect(verdict).toEqual({
      kind: 'authenticated',
      subject: USER_ID,
      authentication: {
        authenticatedAt: '2026-11-03T10:05:00.000Z',
        factors: ['email_code', 'passkey', 'other', 'oauth', 'password'],
        emailVerified: true,
        verifiedEmail: 'a@example.test',
      },
    });
  });

  test('names the verified address only when the answer marks exactly one, as it is spelled (ADR-0014 amendment of 2026-11-27)', async () => {
    const factsFor = async (user: unknown) => {
      const verdict = await verifyWith(
        json({
          session: session([
            {
              type: 'otp',
              delivery_method: 'email',
              last_authenticated_at: '2026-11-03T10:00:00Z',
            },
          ]),
          user,
        }),
      );
      return (verdict as { authentication?: { emailVerified: boolean; verifiedEmail?: string } })
        .authentication;
    };
    const mine = { email_id: 'email-1', email: 'Person@Example.test', verified: true };
    const pending = { email_id: 'email-2', email: 'other@example.test', verified: false };
    expect((await factsFor({ emails: [pending, mine] }))?.verifiedEmail).toBe(
      'Person@Example.test',
    );
    // verified, but nobody can say which address, or it is not where the vendor documents it
    for (const user of [
      { emails: [mine, { ...pending, verified: true }] },
      { emails: [mine, mine] },
      { emails: [{ email_address: 'person@example.test', verified: true }] },
      { emails: [{ email: { value: 'person@example.test' }, verified: true }] },
      { emails: [{ email: 'no address', verified: true }] },
    ]) {
      const facts = await factsFor(user);
      expect(facts).toMatchObject({ emailVerified: true });
      expect(facts).not.toHaveProperty('verifiedEmail');
    }
    // not verified in the vendor's own terms
    for (const user of [
      undefined,
      {},
      { emails: mine },
      { emails: [pending] },
      { emails: [{ ...mine, verified: 'true' }] },
      { emails: [{ email: mine.email }] },
    ]) {
      const facts = await factsFor(user);
      expect(facts).toMatchObject({ emailVerified: false });
      expect(facts).not.toHaveProperty('verifiedEmail');
    }
  });

  test('an unverified email is not verified, and a missing user object is not verified', async () => {
    const factors = [
      {
        type: 'magic_link',
        delivery_method: 'email',
        last_authenticated_at: '2026-11-03T10:00:00Z',
      },
    ];
    const unverified = await verifyWith(
      json({ session: session(factors), user: { emails: [{ verified: false }] } }),
    );
    const noUser = await verifyWith(json({ session: session(factors) }));
    for (const verdict of [unverified, noUser]) {
      expect(verdict).toMatchObject({ authentication: { emailVerified: false } });
    }
  });

  test('maps the session start (ADR-0014 amendment of 2026-11-07) and a TOTP factor', async () => {
    const verdict = await verifyWith(
      json({
        session: {
          user_id: USER_ID,
          started_at: '2026-11-07T04:00:00Z',
          authentication_factors: [
            {
              type: 'otp',
              delivery_method: 'email',
              last_authenticated_at: '2026-11-07T04:00:00Z',
            },
            {
              type: 'totp',
              delivery_method: 'authenticator_app',
              last_authenticated_at: '2026-11-07T11:00:00Z',
            },
          ],
        },
      }),
    );
    expect(verdict).toEqual({
      kind: 'authenticated',
      subject: USER_ID,
      authentication: {
        authenticatedAt: '2026-11-07T11:00:00.000Z',
        factors: ['email_code', 'totp'],
        emailVerified: false,
        sessionStartedAt: '2026-11-07T04:00:00.000Z',
      },
    });
  });

  test('a missing or unreadable session start leaves it off the facts (refused on staff routes)', async () => {
    const factors = [
      { type: 'otp', delivery_method: 'email', last_authenticated_at: '2026-11-07T04:00:00Z' },
    ];
    for (const started_at of [
      undefined,
      'not a time',
      1_762_000_000,
      null,
      // parseable by Date but not strict ISO 8601 UTC (HIGH review m-2)
      '2026-11-07',
      '2026-11-07T04:00:00+02:00',
      'Sat, 07 Nov 2026 04:00:00 GMT',
    ]) {
      const verdict = await verifyWith(
        json({ session: { user_id: USER_ID, started_at, authentication_factors: factors } }),
      );
      expect(verdict).toEqual({
        kind: 'authenticated',
        subject: USER_ID,
        authentication: {
          authenticatedAt: '2026-11-07T04:00:00.000Z',
          factors: ['email_code'],
          emailVerified: false,
        },
      });
    }
  });

  test('no readable factor time means no facts at all (not recent)', async () => {
    for (const factors of [undefined, [], [{ type: 'password', delivery_method: 'knowledge' }]]) {
      const verdict = await verifyWith(
        json({ session: { user_id: USER_ID, authentication_factors: factors } }),
      );
      expect(verdict).toEqual({ kind: 'authenticated', subject: USER_ID });
    }
  });
});
