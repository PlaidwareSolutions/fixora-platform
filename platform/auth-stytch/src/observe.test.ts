import { BearerCredential } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import { createLogger, createMemorySink, createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { describe, expect, test } from 'vitest';

import type { StytchConfig } from './config.js';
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

type Answer = { readonly status: number; readonly body: unknown } | 'no-answer' | 'hangs';

function observed(answer: Answer) {
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development' as const,
  };
  const sink = createMemorySink();
  const exporter = createMemoryExporter();
  const options = {
    config: CONFIG,
    timeoutMs: 20,
    logger: createLogger({ identity, sink, level: 'debug' }),
    telemetry: createTelemetry({ identity, exporter }),
    fetch: ((_url: string, init: RequestInit) => {
      if (answer === 'no-answer') return Promise.reject(new Error(PROVIDER_TEXT));
      if (answer === 'hangs')
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new Error(PROVIDER_TEXT));
          });
        });
      const text =
        typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body ?? {});
      return Promise.resolve(new Response(text, { status: answer.status }));
    }) as unknown as typeof fetch,
  };
  return {
    options,
    counts: () =>
      exporter.records.map((record) =>
        record.kind === 'metric' ? [record.name, record.value, record.labels] : [record.kind],
      ),
    lines: () => sink.records,
    everything: () => JSON.stringify([exporter.records, sink.records]),
  };
}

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

const OPERATIONAL: readonly (readonly [string, Answer, string, string, number | undefined])[] = [
  ['no answer', 'no-answer', 'unreachable', 'warn', undefined],
  ['no answer in time', 'hangs', 'timeout', 'warn', undefined],
  ['429', refusal(429, 'too_many_requests'), 'throttled', 'warn', 429],
  ['503', refusal(503), 'provider_error', 'warn', 503],
  ['a 200 that is not JSON', { status: 200, body: PROVIDER_TEXT }, 'unreadable', 'warn', 200],
  ['a 200 without a session', { status: 200, body: {} }, 'unreadable', 'warn', 200],
  ['an unnamed 403', refusal(403), 'unreadable', 'warn', 403],
  [
    'our own credentials refused',
    refusal(401, 'unauthorized_credentials'),
    'credentials_rejected',
    'error',
    401,
  ],
];

const CALLS = [
  [
    'session_check',
    async (options: ReturnType<typeof observed>['options']) => {
      await createStytchAuthenticationProvider(options)
        .verify(new BearerCredential(TOKEN))
        .catch(() => undefined);
    },
  ],
  [
    'email_code_confirm',
    async (options: ReturnType<typeof observed>['options']) => {
      await createStytchServerSignInProvider(options).confirmEmailCode(
        new BearerCredential('attempt'),
        CODE,
      );
    },
  ],
] as const;

describe.each(CALLS)('the provider signal of %s (G-PROD-006-4)', (operation, call) => {
  test.each(OPERATIONAL)(
    '%s: one count, one log line, nothing private',
    async (_name, answer, outcome, level, status) => {
      const run = observed(answer);
      await call(run.options);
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

  test.each([
    ['a refused session or code', refusal(401, 'session_not_found'), 'refused'],
    ['an ended session', refusal(401, 'session_expired'), 'refused'],
    ['a success', { status: 200, body: session }, 'ok'],
  ] as const)('%s is counted and not logged', async (_name, answer, outcome) => {
    const run = observed(answer);
    await call(run.options);
    expect(run.counts()).toEqual(counted(operation, outcome));
    expect(run.lines()).toEqual([]);
    for (const value of PRIVATE) expect(run.everything()).not.toContain(value);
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

  test('an enrolment without a secret is unreadable', async () => {
    const run = observed({ status: 200, body: { totps: [] } });
    const started = await createStytchServerSignInProvider(run.options).startEnrolment(USER);
    expect(started).toEqual({ kind: 'failed', reason: 'unavailable' });
    expect(run.counts()).toEqual([
      ...counted('authenticator_read', 'ok'),
      ...counted('authenticator_enrol', 'unreadable'),
    ]);
  });
});
