import { describe, expect, it, vi } from 'vitest';

import { createSessionController } from '../session.js';
import { createServerSessionSignInProvider } from './server-session.js';

interface Seen {
  readonly url: string;
  readonly init: RequestInit;
}

type Reply = { status: number; body: unknown } | Error;

function harness(replies: Record<string, Reply | Reply[]>) {
  const seen: Seen[] = [];
  const fetcher = vi.fn((url: string, init?: RequestInit) => {
    seen.push({ url, init: init ?? {} });
    const key = `${init?.method ?? 'GET'} ${url}`;
    const entry = replies[key];
    const reply = Array.isArray(entry) ? entry.shift() : entry;
    if (reply === undefined) return Promise.resolve(new Response('{}', { status: 404 }));
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve(new Response(JSON.stringify(reply.body), { status: reply.status }));
  });
  const onRevokeFailed = vi.fn();
  const provider = createServerSessionSignInProvider({
    fetch: fetcher as unknown as typeof fetch,
    onRevokeFailed,
  });
  return { provider, seen, onRevokeFailed };
}

const PERSON = 'p'.repeat(43);
const signedIn = { status: 200, body: { state: 'signed_in', person: PERSON } };

describe('the server-session adapter (FIX-SEC-005 D11)', () => {
  it('holds no credential, names no vendor and needs no CSP origin', async () => {
    const { provider } = harness({});
    expect(await provider.credential()).toBeUndefined();
    expect(provider.methods).toEqual(['email_code']);
    expect(provider.contentSecurityOrigins).toEqual({ connect: [], frame: [], script: [] });
    expect(provider.name).toBe('server-session');
  });

  it('calls only its own origin, same-origin credentials, no store, no redirects', async () => {
    const { provider, seen } = harness({ 'GET /session': signedIn });
    await provider.restore();
    expect(seen[0]?.url).toBe('/session');
    expect(seen[0]?.init).toMatchObject({
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
    });
  });

  it('restores from the server: signed in with an opaque person, signed out, or unavailable', async () => {
    const { provider } = harness({
      'GET /session': [
        signedIn,
        { status: 200, body: { state: 'signed_out' } },
        { status: 503, body: { state: 'unavailable' } },
        new Error('offline'),
      ],
    });
    expect(await provider.restore()).toBe('signed_in');
    expect(provider.subject?.()).toBe(PERSON);
    expect(await provider.restore()).toBe('signed_out');
    expect(provider.subject?.()).toBeUndefined();
    expect(await provider.restore()).toBe('unavailable');
    expect(await provider.restore()).toBe('unavailable');
  });

  it('signs in by email code through the two server steps, JSON bodies', async () => {
    const { provider, seen } = harness({
      'POST /session/email-code': { status: 200, body: { outcome: 'code_sent' } },
      'POST /session/email-code/confirm': { status: 200, body: { outcome: 'signed_in' } },
      'GET /session': signedIn,
    });
    expect(
      await provider.signIn({ method: 'email_code', step: 'send', email: 'a@b.test' }),
    ).toEqual({
      kind: 'code_sent',
    });
    expect(
      await provider.signIn({ method: 'email_code', step: 'confirm', code: '123456' }),
    ).toEqual({
      kind: 'signed_in',
    });
    expect(seen[0]?.init.body).toBe('{"email":"a@b.test"}');
    expect(seen[0]?.init.headers).toMatchObject({ 'content-type': 'application/json' });
    expect(seen[1]?.init.body).toBe('{"code":"123456"}');
  });

  it('a malformed code is refused without a request; the server reasons pass through', async () => {
    const { provider, seen } = harness({
      'POST /session/email-code/confirm': [
        { status: 200, body: { outcome: 'failed', reason: 'invalid' } },
        { status: 200, body: { outcome: 'failed', reason: 'made_up' } },
        { status: 403, body: { error: { code: 'API_CORS_ORIGIN_NOT_ALLOWED' } } },
      ],
    });
    expect(
      await provider.signIn({ method: 'email_code', step: 'confirm', code: '12a456' }),
    ).toEqual({
      kind: 'failed',
      reason: 'invalid',
    });
    expect(seen).toHaveLength(0);
    const confirm = { method: 'email_code', step: 'confirm', code: '123456' } as const;
    expect(await provider.signIn(confirm)).toEqual({ kind: 'failed', reason: 'invalid' });
    expect(await provider.signIn(confirm)).toEqual({ kind: 'failed', reason: 'unavailable' });
    expect(await provider.signIn(confirm)).toEqual({ kind: 'failed', reason: 'unavailable' });
  });

  it('offers no other method', async () => {
    const { provider, seen } = harness({});
    expect(await provider.signIn({ method: 'passkey' })).toEqual({
      kind: 'failed',
      reason: 'not_supported',
    });
    expect(
      await provider.signIn({
        method: 'email_code',
        step: 'send',
        email: 'a@b.test',
        attach: true,
      }),
    ).toEqual({ kind: 'failed', reason: 'not_supported' });
    expect(seen).toHaveLength(0);
  });

  it('the second factor: status, enrolment shown once, codes', async () => {
    const { provider } = harness({
      'GET /session/second-factor': { status: 200, body: { status: 'not_enrolled' } },
      'POST /session/second-factor/enrolment': {
        status: 200,
        body: {
          outcome: 'started',
          enrolment: {
            secret: 'SECRET',
            qr_image: 'data:image/png;base64,iVBORw0KGgo=',
            recovery_codes: ['r-1', 7],
          },
        },
      },
      'POST /session/second-factor/enrolment/confirm': {
        status: 200,
        body: { outcome: 'verified' },
      },
      'POST /session/second-factor/challenge': {
        status: 200,
        body: { outcome: 'failed', reason: 'rate_limited' },
      },
    });
    const port = provider.secondFactor;
    expect(await port?.status()).toBe('not_enrolled');
    expect(await port?.startEnrolment()).toEqual({
      kind: 'started',
      enrolment: {
        secret: 'SECRET',
        qrImage: 'data:image/png;base64,iVBORw0KGgo=',
        recoveryCodes: ['r-1'],
      },
    });
    expect(await port?.confirmEnrolment('246810')).toEqual({ kind: 'verified' });
    expect(await port?.challenge('246810')).toEqual({ kind: 'failed', reason: 'rate_limited' });
    expect(await port?.challenge('2468')).toEqual({ kind: 'failed', reason: 'invalid' });
  });

  it('sign-out asks the server and reports a revocation it could not confirm', async () => {
    const ok = harness({
      'POST /session/sign-out': { status: 200, body: { outcome: 'signed_out', revoked: true } },
    });
    await ok.provider.signOut();
    expect(ok.onRevokeFailed).not.toHaveBeenCalled();
    const notRevoked = harness({
      'POST /session/sign-out': { status: 200, body: { outcome: 'signed_out', revoked: false } },
    });
    await notRevoked.provider.signOut();
    expect(notRevoked.onRevokeFailed).toHaveBeenCalledOnce();
    const offline = harness({ 'POST /session/sign-out': new Error('offline') });
    await offline.provider.signOut();
    expect(offline.onRevokeFailed).toHaveBeenCalledOnce();
  });

  it('works under the session controller: the API client gets no credential while signed in', async () => {
    const { provider } = harness({ 'GET /session': signedIn });
    const session = createSessionController({ provider });
    expect((await session.restore()).status).toBe('signed_in');
    expect(await session.credential()).toBeUndefined();
    expect(session.offersSecondFactor).toBe(true);
  });

  it('refuses a base path that is not one segment', () => {
    expect(() => createServerSessionSignInProvider({ basePath: 'https://evil.example' })).toThrow(
      TypeError,
    );
    expect(() => createServerSessionSignInProvider({ basePath: '/a/b' })).toThrow(TypeError);
  });
});
