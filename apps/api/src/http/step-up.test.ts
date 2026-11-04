import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterEach, describe, expect, test } from 'vitest';

import {
  TEST_ROUTE_ACCESS,
  TEST_ROUTE_AUTHORIZER,
  createStubActorResolver,
} from '../test-support/access.js';
import type { ResolvedActor } from './actor.js';
import { type AccountVerifier } from './pipeline.js';
import { createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';

/**
 * ADR-0014 decisions 2 to 4 through the real pipeline (FIX-HO-001): a route that declares recent
 * sign-in or factor strength refuses a session that does not show it, before its handler; and a
 * pending account is verified only on the provider's own "email verified" report.
 */
const NOW = new Date('2026-11-03T12:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const facts = (
  authenticatedAt: string,
  factors: readonly ('email_code' | 'password' | 'totp')[] = ['email_code'],
  emailVerified = true,
) => ({ authenticatedAt, factors, emailVerified });

const TOKENS = {
  fresh: { subject: 'u-fresh', authentication: facts(ago(1)) },
  stale: { subject: 'u-stale', authentication: facts(ago(16)) },
  edge: { subject: 'u-edge', authentication: facts(ago(15)) },
  untimed: { subject: 'u-untimed' },
  'mfa-ok': { subject: 'u-mfa', authentication: facts(ago(1), ['email_code', 'totp']) },
  'mfa-one': { subject: 'u-one', authentication: facts(ago(1), ['password']) },
  pending: { subject: 'u-pending', authentication: facts(ago(1), ['email_code'], true) },
  'pending-unverified': {
    subject: 'u-unverified',
    authentication: facts(ago(1), ['email_code'], false),
  },
  'pending-untold': { subject: 'u-untold' },
} as const;

const PENDING: ResolvedActor = {
  kind: 'user',
  id: '11111111-1111-4111-8111-111111111111',
  status: 'PENDING_VERIFICATION',
};

const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

async function start(verifier?: AccountVerifier): Promise<{ base: string; calls: string[] }> {
  const calls: string[] = [];
  const handle = (name: string) => () => {
    calls.push(name);
    return Promise.resolve({ data: { ok: true } });
  };
  const server = createApiServer({
    router: createRouter([
      defineRoute({
        method: 'POST',
        path: '/api/v1/recent',
        operationId: 'recent',
        auth: 'authenticated',
        access: { ...TEST_ROUTE_ACCESS, recentAuthentication: true },
        handle: handle('recent'),
      }),
      defineRoute({
        method: 'POST',
        path: '/api/v1/staff',
        operationId: 'staff',
        auth: 'authenticated',
        access: { ...TEST_ROUTE_ACCESS, recentAuthentication: true, requiredFactors: 'multi' },
        handle: handle('staff'),
      }),
      defineRoute({
        method: 'GET',
        path: '/api/v1/plain',
        operationId: 'plain',
        auth: 'authenticated',
        access: TEST_ROUTE_ACCESS,
        handle: handle('plain'),
      }),
    ]),
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
      level: 'warn',
    }),
    provider: createFakeAuthenticationProvider({ credentials: TOKENS }),
    authorizer: TEST_ROUTE_AUTHORIZER,
    actorResolver: createStubActorResolver({
      actors: {
        'u-pending': PENDING,
        'u-unverified': PENDING,
        'u-untold': PENDING,
      },
    }),
    ...(verifier === undefined ? {} : { accountVerifier: verifier }),
    wallClock: () => NOW,
    settings: { bodyLimitBytes: 1024, requestTimeoutMs: 2000 },
  });
  const address = await server.listen(0);
  open.push(server);
  return { base: `http://127.0.0.1:${String(address.port)}`, calls };
}

const post = (base: string, path: string, token: string): Promise<Response> =>
  fetch(`${base}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });

describe('recent sign-in (ADR-0014 decision 2)', () => {
  test.each([
    ['fresh', 200],
    ['edge', 200],
    ['stale', 401],
    ['untimed', 401],
  ])('a session of %s is answered %i on a route that declares it', async (token, status) => {
    const { base, calls } = await start();
    const response = await post(base, '/api/v1/recent', token);
    expect(response.status).toBe(status);
    if (status === 401) {
      const body = (await response.json()) as { error: { code: string; retryable: boolean } };
      expect(body.error.code).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
      expect(body.error.retryable).toBe(false);
      expect(calls).toEqual([]); // the handler never ran
    } else {
      expect(calls).toEqual(['recent']);
    }
  });

  test('a route that does not declare it ignores the age of the session', async () => {
    const { base, calls } = await start();
    const response = await fetch(`${base}/api/v1/plain`, {
      headers: { authorization: 'Bearer stale' },
    });
    expect(response.status).toBe(200);
    expect(calls).toEqual(['plain']);
  });

  test('a client-sent claim of recency is never consulted', async () => {
    const { base } = await start();
    const response = await fetch(`${base}/api/v1/recent`, {
      method: 'POST',
      headers: { authorization: 'Bearer stale', 'x-fixora-recent-sign-in': 'true' },
    });
    expect(response.status).toBe(401);
  });
});

describe('required factors (ADR-0014 decision 3)', () => {
  test('two distinct factors pass, one factor is refused', async () => {
    const { base, calls } = await start();
    expect((await post(base, '/api/v1/staff', 'mfa-ok')).status).toBe(200);
    const refused = await post(base, '/api/v1/staff', 'mfa-one');
    expect(refused.status).toBe(401);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_MULTI_FACTOR_REQUIRED',
    );
    expect(calls).toEqual(['staff']);
  });
});

describe('email verification (ADR-0014 decision 4)', () => {
  function recordingVerifier(): AccountVerifier & { calls: number } {
    const verifier = {
      calls: 0,
      verify(input: Parameters<AccountVerifier['verify']>[0]): Promise<ResolvedActor> {
        verifier.calls += 1;
        return Promise.resolve(
          input.actor.kind === 'user' ? { ...input.actor, status: 'ACTIVE' } : input.actor,
        );
      },
    };
    return verifier;
  }

  test('runs only for a pending account whose provider reported the email verified', async () => {
    const verifier = recordingVerifier();
    const { base } = await start(verifier);
    await fetch(`${base}/api/v1/plain`, { headers: { authorization: 'Bearer pending' } });
    expect(verifier.calls).toBe(1);
    await fetch(`${base}/api/v1/plain`, {
      headers: { authorization: 'Bearer pending-unverified' },
    });
    await fetch(`${base}/api/v1/plain`, { headers: { authorization: 'Bearer pending-untold' } });
    await fetch(`${base}/api/v1/plain`, { headers: { authorization: 'Bearer fresh' } });
    expect(verifier.calls).toBe(1); // unverified, untold and an ACTIVE account never reach it
  });

  test('a verifier that fails never fails the request', async () => {
    const { base } = await start({
      verify: () => Promise.reject(new Error('database unavailable')),
    });
    const response = await fetch(`${base}/api/v1/plain`, {
      headers: { authorization: 'Bearer pending' },
    });
    expect(response.status).toBe(200);
  });
});
