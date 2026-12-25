import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterEach, describe, expect, test } from 'vitest';

import {
  TEST_ROUTE_ACCESS,
  TEST_ROUTE_AUTHORIZER,
  createStubActorResolver,
} from '../test-support/access.js';
import type { ResolvedActor } from './actor.js';
import type { AccountVerifier } from './pipeline.js';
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
/** A staff session (FIX-SEC-004): began `startedMinutesAgo`, last factor `authenticatedMinutesAgo`. */
const session = (
  startedMinutesAgo: number,
  factors: readonly ('email_code' | 'password' | 'totp')[] = ['email_code', 'totp'],
  authenticatedMinutesAgo = 1,
) => ({
  ...facts(ago(authenticatedMinutesAgo), factors),
  sessionStartedAt: ago(startedMinutesAgo),
});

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
  'staff-young': { subject: 'u-young', authentication: session(60) },
  'staff-at-limit': { subject: 'u-limit', authentication: session(8 * 60) },
  'staff-old': { subject: 'u-old', authentication: session(8 * 60 + 1) },
  'staff-old-fresh-factor': { subject: 'u-old-fresh', authentication: session(9 * 60) },
  'staff-old-one-factor': { subject: 'u-old-one', authentication: session(9 * 60, ['email_code']) },
  'staff-young-one-factor': { subject: 'u-young-one', authentication: session(60, ['password']) },
  'staff-young-stale': { subject: 'u-young-stale', authentication: session(60, undefined, 16) },
  'tech-young': { subject: 'u-tech-young', authentication: session(60, ['email_code']) },
  'tech-nine-hours': { subject: 'u-tech-nine', authentication: session(9 * 60, ['email_code']) },
  'tech-at-limit': { subject: 'u-tech-limit', authentication: session(12 * 60, ['email_code']) },
  'tech-old': { subject: 'u-tech-old', authentication: session(12 * 60 + 1, ['email_code']) },
  'tech-old-fresh-factor': {
    subject: 'u-tech-old-fresh',
    authentication: session(13 * 60, ['email_code', 'totp']),
  },
  'homeowner-29-days': {
    subject: 'u-home',
    authentication: session(29 * 24 * 60, ['email_code'], 29 * 24 * 60),
  },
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
        path: '/api/v1/sometimes',
        operationId: 'sometimes',
        auth: 'authenticated',
        body: 'json',
        access: {
          ...TEST_ROUTE_ACCESS,
          resource: () => {
            calls.push('resource');
            return undefined;
          },
          recentAuthenticationWhen: (request) =>
            (request.body as { readonly grave?: boolean }).grave === true,
        },
        handle: handle('sometimes'),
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
        path: '/api/v1/staff-read',
        operationId: 'staffRead',
        auth: 'authenticated',
        access: { ...TEST_ROUTE_ACCESS, requiredFactors: 'multi', sessionAge: 'staff' },
        handle: handle('staff-read'),
      }),
      defineRoute({
        method: 'POST',
        path: '/api/v1/staff-power',
        operationId: 'staffPower',
        auth: 'authenticated',
        access: {
          ...TEST_ROUTE_ACCESS,
          requiredFactors: 'multi',
          sessionAge: 'staff',
          recentAuthentication: true,
        },
        handle: handle('staff-power'),
      }),
      defineRoute({
        method: 'GET',
        path: '/api/v1/technician-read',
        operationId: 'technicianRead',
        auth: 'authenticated',
        access: { ...TEST_ROUTE_ACCESS, sessionAge: 'technician' },
        handle: handle('technician-read'),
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
  const address = await server.listen(0, '127.0.0.1');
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

  test('a route where only some requests need it: refused before the resource is looked at, and only those', async () => {
    const { base, calls } = await start();
    const send = async (token: string, body: unknown) => {
      const response = await fetch(`${base}/api/v1/sometimes`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const answer = (await response.json()) as { error?: { code: string } };
      return [response.status, answer.error?.code];
    };
    for (const token of ['stale', 'untimed']) {
      expect(await send(token, { grave: true })).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    }
    expect(calls).toEqual([]);
    expect(await send('stale', { grave: false })).toEqual([200, undefined]);
    expect(await send('fresh', { grave: true })).toEqual([200, undefined]);
    expect(calls).toEqual(['resource', 'sometimes', 'resource', 'sometimes']);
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

describe('the staff session age (ADR-0014 amendment of 2026-11-07, FIX-SEC-004)', () => {
  const read = (base: string, token: string) =>
    fetch(`${base}/api/v1/staff-read`, { headers: { authorization: `Bearer ${token}` } });
  const codeOf = async (response: Response): Promise<string | undefined> =>
    response.status === 200
      ? undefined
      : ((await response.json()) as { error: { code: string } }).error.code;

  test.each([
    ['staff-young', undefined],
    ['staff-at-limit', undefined],
    ['staff-old', 'AUTH_SESSION_TOO_OLD'],
    // a re-authentication does not extend the session (AC-03)
    ['staff-old-fresh-factor', 'AUTH_SESSION_TOO_OLD'],
    // no session start reported: older than the limit (fail closed)
    ['mfa-ok', 'AUTH_SESSION_TOO_OLD'],
    ['untimed', 'AUTH_SESSION_TOO_OLD'],
    // age is checked before factors: a second factor would not cure an old session (D5)
    ['staff-old-one-factor', 'AUTH_SESSION_TOO_OLD'],
    ['homeowner-29-days', 'AUTH_SESSION_TOO_OLD'],
  ])('%s on a staff route: %s', async (token, expected) => {
    const { base, calls } = await start();
    const response = await read(base, token);
    expect(await codeOf(response)).toBe(expected);
    expect(calls).toEqual(expected === undefined ? ['staff-read'] : []);
    if (expected !== undefined) expect(response.status).toBe(401);
  });

  test('a young session with one factor is refused for the factor, not the age', async () => {
    const { base, calls } = await start();
    expect(await codeOf(await read(base, 'staff-young-one-factor'))).toBe(
      'AUTH_MULTI_FACTOR_REQUIRED',
    );
    expect(calls).toEqual([]);
  });

  test('a staff power action also needs a recent sign-in; age and factors come first', async () => {
    const { base, calls } = await start();
    const power = (token: string) => post(base, '/api/v1/staff-power', token);
    expect(await codeOf(await power('staff-young'))).toBeUndefined();
    expect(await codeOf(await power('staff-young-stale'))).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect(await codeOf(await power('staff-old'))).toBe('AUTH_SESSION_TOO_OLD');
    expect(calls).toEqual(['staff-power']);
  });

  test('a homeowner route ignores the session age and the factor count', async () => {
    const { base, calls } = await start();
    const response = await fetch(`${base}/api/v1/plain`, {
      headers: { authorization: 'Bearer homeowner-29-days' },
    });
    expect(response.status).toBe(200);
    expect(calls).toEqual(['plain']);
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

describe('the technician session age (ADR-0014 note of 2026-11-09, founder round 10 decision 3)', () => {
  const read = (base: string, token: string) =>
    fetch(`${base}/api/v1/technician-read`, { headers: { authorization: `Bearer ${token}` } });
  const codeOf = async (response: Response): Promise<string | undefined> =>
    response.status === 200
      ? undefined
      : ((await response.json()) as { error: { code: string } }).error.code;

  test.each([
    ['tech-young', undefined],
    // the staff limit (8 hours) is not the technician limit (12 hours)
    ['tech-nine-hours', undefined],
    ['tech-at-limit', undefined],
    ['tech-old', 'AUTH_SESSION_TOO_OLD'],
    // a re-authentication does not extend the session
    ['tech-old-fresh-factor', 'AUTH_SESSION_TOO_OLD'],
    // fail closed: no session start reported (an unreadable one is the unit suite's case; the
    // fake provider refuses to carry it)
    ['untimed', 'AUTH_SESSION_TOO_OLD'],
    ['mfa-ok', 'AUTH_SESSION_TOO_OLD'],
    // the 30-day token a homeowner session holds
    ['homeowner-29-days', 'AUTH_SESSION_TOO_OLD'],
  ])('%s on a technician route: %s', async (token, expected) => {
    const { base, calls } = await start();
    const response = await read(base, token);
    expect(await codeOf(response)).toBe(expected);
    expect(calls).toEqual(expected === undefined ? ['technician-read'] : []);
    if (expected !== undefined) expect(response.status).toBe(401);
  });

  test('a technician rule asks for one factor only: a one-factor young session passes', async () => {
    const { base } = await start();
    expect(await codeOf(await read(base, 'tech-young'))).toBeUndefined();
  });
});
