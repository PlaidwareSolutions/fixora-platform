import { BearerCredential } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import {
  type Logger,
  NOOP_TELEMETRY,
  type Telemetry,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { inspect } from 'node:util';

import { describe, expect, test, vi } from 'vitest';

import type { StytchConfig } from './config.js';
import type { AuthProviderObservers } from './observe.js';
import { createStytchAuthenticationProvider } from './provider.js';
import { createStytchServerSignInProvider } from './sign-in.js';

// G-PROD-006-4: a failing identity provider is counted and logged, and nothing personal goes with it.
const PROJECT = 'fixture-project-0000';
const SECRET = 'fixture-stytch-secret-0000';
const TOKEN = 'fixture-session-token_0123';
const JWT = 'fixturehead.fixturebody.fixturesig';
const USER = 'user-test-00000000-0000-4000-8000-000000000000';
const EMAIL = 'staff@example.test';
const CODE = '246810';
const PROVIDER_TEXT = 'provider words about a person';
const PRIVATE = [PROJECT, SECRET, TOKEN, JWT, USER, EMAIL, CODE, PROVIDER_TEXT, 'http', '/v1/'];

const CONFIG: StytchConfig = Object.freeze({
  AUTH_PROVIDER: 'stytch',
  STYTCH_PROJECT_ID: PROJECT,
  STYTCH_SECRET: new SecretValue(SECRET),
  STYTCH_ENV: 'test',
});

/** `stalls`: the headers arrive and the body never does. */
const STALLS = Symbol('stalls');
/** `drops`: the connection ends before the body does. */
const DROPS = Symbol('drops');
type Answer = { readonly status: number; readonly body: unknown } | 'no-answer' | 'hangs';

/** The enrolment first reads the person's authenticators: that read always succeeds, with none. */
const NO_AUTHENTICATOR: Answer = { status: 200, body: { totps: [] } };

function observed(answer: Answer, operation?: string) {
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development' as const,
  };
  const sink = createMemorySink();
  const exporter = createMemoryExporter();
  const respond = (given: Answer, signal: AbortSignal | null | undefined): Promise<Response> => {
    const onAbort = (stop: (error: Error) => void): void => {
      signal?.addEventListener('abort', () => {
        stop(new Error(PROVIDER_TEXT));
      });
    };
    if (given === 'no-answer') return Promise.reject(new Error(PROVIDER_TEXT));
    if (given === 'hangs')
      return new Promise((_resolve, reject) => {
        onAbort(reject);
      });
    const body =
      given.body === STALLS
        ? new ReadableStream({
            start: (stream) => {
              onAbort((error) => {
                stream.error(error);
              });
            },
          })
        : given.body === DROPS
          ? new ReadableStream({
              start: (stream) => {
                stream.error(new Error(PROVIDER_TEXT));
              },
            })
          : typeof given.body === 'string'
            ? given.body
            : JSON.stringify(given.body ?? {});
    return Promise.resolve(new Response(body, { status: given.status }));
  };
  const options = {
    config: CONFIG,
    timeoutMs: 20,
    logger: createLogger({ identity, sink, level: 'debug' }),
    telemetry: createTelemetry({ identity, exporter }),
    fetch: ((url: string, init: RequestInit) =>
      respond(
        operation === 'authenticator_enrol' && url.includes('/v1/users/')
          ? NO_AUTHENTICATOR
          : answer,
        init.signal,
      )) as unknown as typeof fetch,
  };
  return {
    options,
    counts: () =>
      exporter.records
        .map((record) =>
          record.kind === 'metric' ? [record.name, record.value, record.labels] : [record.kind],
        )
        .filter(
          ([, , labels]) =>
            operation !== 'authenticator_enrol' ||
            (labels as { operation?: string }).operation !== 'authenticator_read',
        ),
    lines: () => sink.records,
    everything: () => JSON.stringify([exporter.records, sink.records]),
  };
}
type Options = Pick<ReturnType<typeof observed>['options'], 'config' | 'timeoutMs' | 'fetch'> &
  AuthProviderObservers;

const refusal = (status: number, type?: string): Answer => ({
  status,
  body: {
    ...(type === undefined ? {} : { error_type: type }),
    error_message: `${PROVIDER_TEXT} ${EMAIL}`,
  },
});
const session = {
  user_id: USER,
  session_token: TOKEN,
  session_jwt: JWT,
  session: { user_id: USER, started_at: '2026-11-28T08:00:00.000Z' },
};
const counted = (operation: string, outcome: string) => [
  ['auth.provider.calls', 1, { operation, outcome }],
];

const render = (value: unknown): string => inspect(value, { depth: 6 });
const signIn = (options: Options) => createStytchServerSignInProvider(options);
const held = new BearerCredential(TOKEN);
const unavailable = { kind: 'failed', reason: 'unavailable' };
const failed = (reason: string) => ({ kind: 'failed', reason });

/** Each operation: the call, and the provider's names for a refusal of what the person presented. */
const SESSION_REFUSALS = [
  'session_not_found',
  'invalid_session_token',
  'invalid_session_jwt',
  'invalid_token',
  'jwt_invalid',
  'unable_to_auth_session',
  'session_expired',
  'jwt_expired',
  'session_jwt_expired',
];
const CODE_REFUSALS = [
  'otp_code_not_found',
  'otp_expired',
  'totp_code_not_found',
  'totp_code_expired',
  'unable_to_auth_totp_code',
];

interface Operation {
  readonly operation: string;
  /** What the caller is given: the verdict, the outcome, or the code of the thrown error. */
  readonly run: (options: Options) => Promise<unknown>;
  /** What the caller is given when the provider cannot serve the call. */
  readonly down: unknown;
  /** What the caller is given for a `4xx` this adapter does not know, by name and without one. */
  readonly unknown: unknown;
  readonly bare404: unknown;
  readonly refusals: readonly string[];
  /** An answer of `200` that lacks what the call needs is unreadable; two calls need nothing. */
  readonly needsBody: boolean;
}

const OPERATIONS: readonly Operation[] = [
  {
    operation: 'session_check',
    run: (options) =>
      createStytchAuthenticationProvider(options)
        .verify(held)
        .then(
          (verdict) => verdict.kind,
          (error: unknown) => (error as { code: string }).code,
        ),
    down: expect.stringMatching(/^PROVIDER_/),
    unknown: 'PROVIDER_INVALID_RESPONSE',
    bare404: 'PROVIDER_INVALID_RESPONSE',
    refusals: SESSION_REFUSALS,
    needsBody: true,
  },
  {
    operation: 'session_refresh',
    run: (options) => signIn(options).refresh(held),
    down: unavailable,
    unknown: unavailable,
    bare404: unavailable,
    refusals: SESSION_REFUSALS,
    needsBody: true,
  },
  {
    operation: 'session_revoke',
    run: (options) => signIn(options).revoke(held),
    down: false,
    unknown: false,
    bare404: false,
    refusals: SESSION_REFUSALS,
    needsBody: false,
  },
  {
    operation: 'email_code_send',
    run: (options) => signIn(options).sendEmailCode(EMAIL),
    down: unavailable,
    unknown: failed('invalid'),
    bare404: { kind: 'sent' },
    refusals: ['email_not_found', 'user_not_found'],
    needsBody: true,
  },
  {
    operation: 'email_code_confirm',
    run: (options) => signIn(options).confirmEmailCode(new BearerCredential('attempt'), CODE),
    down: unavailable,
    unknown: failed('invalid'),
    bare404: failed('invalid'),
    refusals: CODE_REFUSALS,
    needsBody: true,
  },
  {
    operation: 'authenticator_read',
    run: (options) => signIn(options).secondFactorStatus(USER),
    down: 'unknown',
    unknown: 'unknown',
    bare404: 'unknown',
    refusals: [],
    needsBody: false,
  },
  {
    operation: 'authenticator_enrol',
    run: (options) => signIn(options).startEnrolment(USER),
    down: unavailable,
    unknown: failed('not_supported'),
    bare404: failed('not_supported'),
    refusals: [],
    needsBody: true,
  },
  {
    operation: 'authenticator_confirm',
    run: (options) => signIn(options).authenticateTotp(USER, held, CODE),
    down: unavailable,
    unknown: failed('invalid'),
    bare404: failed('invalid'),
    refusals: [...CODE_REFUSALS, ...SESSION_REFUSALS],
    needsBody: true,
  },
];

/** The provider's failures: the answer, how it is reported, and which of the caller's answers it gives. */
const FAILURES: readonly (readonly [
  string,
  Answer,
  string,
  string,
  number | undefined,
  'down' | 'unknown' | 'bare404' | 'any',
])[] = [
  ['no answer', 'no-answer', 'unreachable', 'warn', undefined, 'down'],
  ['no answer in time', 'hangs', 'timeout', 'warn', undefined, 'down'],
  ['429', refusal(429, 'too_many_requests'), 'throttled', 'warn', 429, 'any'],
  ['503', refusal(503), 'provider_error', 'warn', 503, 'down'],
  [
    'a 200 that is not JSON',
    { status: 200, body: PROVIDER_TEXT },
    'unreadable',
    'warn',
    200,
    'down',
  ],
  ['an unnamed 403', refusal(403), 'unreadable', 'warn', 403, 'any'],
  ['403 project_disabled', refusal(403, 'project_disabled'), 'unreadable', 'warn', 403, 'unknown'],
  ['408 request_timeout', refusal(408, 'request_timeout'), 'unreadable', 'warn', 408, 'unknown'],
  ['an HTML 404', { status: 404, body: '<html></html>' }, 'unreadable', 'warn', 404, 'bare404'],
  [
    'our own credentials refused',
    refusal(401, 'unauthorized_credentials'),
    'credentials_rejected',
    'error',
    401,
    'down',
  ],
  // the body never arrives: the status that did is still reported, and the caller sees no answer
  ['a stalled 200', { status: 200, body: STALLS }, 'timeout', 'warn', 200, 'down'],
  ['a stalled 401', { status: 401, body: STALLS }, 'timeout', 'warn', 401, 'down'],
  ['a dropped 200', { status: 200, body: DROPS }, 'unreachable', 'warn', 200, 'down'],
  ['a dropped 401', { status: 401, body: DROPS }, 'unreachable', 'warn', 401, 'down'],
  ['a stalled 429', { status: 429, body: STALLS }, 'throttled', 'warn', 429, 'down'],
  ['a stalled 503', { status: 503, body: STALLS }, 'provider_error', 'warn', 503, 'down'],
];

describe.each(OPERATIONS)('the provider signal of $operation (G-PROD-006-4)', (subject) => {
  const { operation } = subject;

  test.each(FAILURES)(
    '%s: one count, one log line, nothing private, the same answer',
    async (_name, answer, outcome, level, status, given) => {
      const run = observed(answer, operation);
      const result = await subject.run(run.options);
      if (given !== 'any') expect(result).toEqual(subject[given]);
      expect(run.counts()).toEqual(counted(operation, outcome));
      expect(run.lines()).toHaveLength(1);
      const { duration_ms: duration, ...line } = run.lines()[0] as Record<string, unknown>;
      expect(line).toEqual({
        timestamp: expect.any(String) as string,
        level,
        message: 'authentication provider call failed',
        service_name: 'fixora-api',
        service_version: 'test',
        environment: 'development',
        provider: 'stytch',
        operation,
        outcome,
        ...(status === undefined ? {} : { http_status: status }),
      });
      expect(duration).toEqual(expect.any(Number));
      for (const value of PRIVATE)
        expect(run.everything().replaceAll('http_status', '')).not.toContain(value);
    },
  );

  test('a 200 without what the call needs is unreadable', async () => {
    const run = observed({ status: 200, body: {} }, operation);
    const result = await subject.run(run.options);
    if (subject.needsBody) expect(result).toEqual(subject.down);
    expect(run.counts()).toEqual(counted(operation, subject.needsBody ? 'unreadable' : 'ok'));
    expect(run.lines()).toHaveLength(subject.needsBody ? 1 : 0);
  });

  test('only its own listed refusals are "refused", and none of them reads as "unavailable"', async () => {
    const names = [
      ...SESSION_REFUSALS,
      ...CODE_REFUSALS,
      'email_not_found',
      'user_not_found',
      'project_not_found',
      'totp_not_enabled',
      'certificate_expired',
      undefined,
    ];
    for (const status of [400, 401, 403, 404, 408, 422]) {
      for (const name of names) {
        const run = observed(refusal(status, name), operation);
        const result = await subject.run(run.options);
        const listed = name !== undefined && subject.refusals.includes(name);
        const label = `${String(status)} ${String(name)}`;
        expect(run.counts(), label).toEqual(counted(operation, listed ? 'refused' : 'unreadable'));
        expect(run.lines(), label).toHaveLength(listed ? 0 : 1);
        if (listed) expect(result, label).not.toEqual(subject.down);
        for (const value of PRIVATE)
          expect(run.everything().replaceAll('http_status', '')).not.toContain(value);
      }
    }
  });

  test('a logger or a meter that throws changes no answer and is asked once', async () => {
    const throwing = () => {
      throw new Error('observer');
    };
    const listed = subject.refusals[0];
    for (const answer of [
      { status: 200, body: { ...session, email_id: 'attempt', secret: 'fixture', totps: [] } },
      refusal(403, 'project_disabled'),
      refusal(503),
      'no-answer',
      ...(listed === undefined ? [] : [refusal(401, listed)]),
    ] as const) {
      const { timeoutMs, fetch: plainFetch } = observed(answer, operation).options;
      const expected = await subject.run({ config: CONFIG, timeoutMs, fetch: plainFetch });

      const brokenLog = observed(answer, operation);
      const log = vi.fn(throwing);
      const logger = { ...brokenLog.options.logger, warn: log, error: log } as unknown as Logger;
      expect(render(await subject.run({ ...brokenLog.options, logger }))).toBe(render(expected));
      expect(brokenLog.counts()).toHaveLength(1);

      const brokenMeter = observed(answer, operation);
      const add = vi.fn(throwing);
      const telemetry = { ...NOOP_TELEMETRY, counter: () => ({ add }) } as unknown as Telemetry;
      expect(render(await subject.run({ ...brokenMeter.options, telemetry }))).toBe(
        render(expected),
      );
      expect(add).toHaveBeenCalledTimes(operation === 'authenticator_enrol' ? 2 : 1);
      expect(brokenMeter.lines()).toHaveLength(log.mock.calls.length);

      const noCounter = observed(answer, operation);
      const refusing = { ...NOOP_TELEMETRY, counter: throwing } as unknown as Telemetry;
      expect(render(await subject.run({ ...noCounter.options, telemetry: refusing }))).toBe(
        render(expected),
      );
    }
  });
});

describe('the staff sign-in operations (G-PROD-006-4)', () => {
  test('each is counted under its own fixed name, and a user id in a path never is', async () => {
    const run = observed(refusal(503));
    const provider = createStytchServerSignInProvider(run.options);
    const token = new BearerCredential(TOKEN);
    await provider.sendEmailCode(EMAIL);
    await provider.refresh(token);
    await provider.secondFactorStatus(USER);
    await provider.authenticateTotp(USER, token, CODE);
    await provider.revoke(token);
    expect(run.counts().map((count) => (count[2] as { operation: string }).operation)).toEqual([
      'email_code_send',
      'session_refresh',
      'authenticator_read',
      'authenticator_confirm',
      'session_revoke',
    ]);
    for (const value of PRIVATE)
      expect(run.everything().replaceAll('http_status', '')).not.toContain(value);
  });
});
