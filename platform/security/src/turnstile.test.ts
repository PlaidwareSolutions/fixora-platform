import { inspect } from 'node:util';

import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  TURNSTILE_MAX_TOKEN_LENGTH,
  TURNSTILE_SITEVERIFY_URL,
  createTurnstileVerifier,
} from './turnstile.js';

const SECRET = 'fixture-turnstile-secret-0000';
const TOKEN = 'fixture.token-value_0123';
const CONTEXT = { correlationId: 'corr-1', cancellation: NEVER_CANCELLED };
const PASS = {
  success: true,
  challenge_ts: '2026-11-01T10:00:00.000Z',
  hostname: 'app.example.test',
  action: 'signup',
  'error-codes': [],
};

type Answer = { status?: number; body?: string } | Error;

/** A fetch stand-in: records each request and answers as scripted. */
function scriptedFetch(answer: Answer) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init: init ?? {} });
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(new Response(answer.body ?? '', { status: answer.status ?? 200 }));
  };
  return { fetch: fetcher as unknown as typeof fetch, calls };
}

function verifierFor(answer: Answer) {
  const http = scriptedFetch(answer);
  const verifier = createTurnstileVerifier({
    secret: new SecretValue(SECRET),
    expectedHostnames: ['app.example.test', 'localhost'],
    fetch: http.fetch,
  });
  return { verifier, calls: http.calls };
}

const json = (value: unknown): Answer => ({ body: JSON.stringify(value) });

/** Neither the secret nor the token may appear anywhere an error can be rendered or logged. */
function expectNoLeak(error: unknown) {
  const rendered = [String(error), JSON.stringify(error), inspect(error, { depth: 10 })].join('\n');
  expect(rendered).not.toContain(SECRET);
  expect(rendered).not.toContain(TOKEN);
}

async function failureOf(answer: Answer, input = { token: TOKEN, action: 'signup' }) {
  const { verifier } = verifierFor(answer);
  const error: unknown = await verifier.verify(input, CONTEXT).then(
    () => {
      throw new Error('expected a failure, got a verdict');
    },
    (e: unknown) => e,
  );
  expect(isProviderFailure(error)).toBe(true);
  expectNoLeak(error);
  return error as { code: string; details: unknown };
}

describe('createTurnstileVerifier (FIX-SEC-002, decision D15)', () => {
  test('passes a success for the expected action on an expected host; sends only the secret and the token', async () => {
    const { verifier, calls } = verifierFor(json({ ...PASS, hostname: 'App.Example.Test' }));
    const result = await verifier.verify({ token: TOKEN, action: 'signup' }, CONTEXT);
    expect(result).toEqual({
      kind: 'passed',
      action: 'signup',
      hostname: 'app.example.test',
      challengedAt: new Date('2026-11-01T10:00:00.000Z'),
    });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(TURNSTILE_SITEVERIFY_URL);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.redirect).toBe('error');
    const body = call?.init.body;
    if (typeof body !== 'string') throw new Error('the body must be a form-encoded string');
    const sent = new URLSearchParams(body);
    expect([...sent.keys()].sort()).toEqual(['response', 'secret']); // no remoteip, no correlation id
    expect(sent.get('secret')).toBe(SECRET);
    expect(sent.get('response')).toBe(TOKEN);
  });

  test('refuses success:false, another action and another host', async () => {
    const refusedFor = async (answer: unknown) =>
      verifierFor(json(answer)).verifier.verify({ token: TOKEN, action: 'signup' }, CONTEXT);
    expect(await refusedFor({ success: false, 'error-codes': ['timeout-or-duplicate'] })).toEqual({
      kind: 'refused',
      reason: 'token-invalid',
    });
    expect(await refusedFor({ success: false })).toEqual({
      kind: 'refused',
      reason: 'token-invalid',
    });
    expect(await refusedFor({ ...PASS, action: 'login' })).toEqual({
      kind: 'refused',
      reason: 'action-mismatch',
    });
    expect(await refusedFor({ ...PASS, hostname: 'evil.example.test' })).toEqual({
      kind: 'refused',
      reason: 'hostname-mismatch',
    });
  });

  test('refuses a missing, over-length or control-character token without any call', async () => {
    const { verifier, calls } = verifierFor(json(PASS));
    const verify = (token: unknown) =>
      verifier.verify({ token: token as string, action: 'signup' }, CONTEXT);
    expect(await verify('')).toEqual({ kind: 'refused', reason: 'token-missing' });
    expect(await verify('   ')).toEqual({ kind: 'refused', reason: 'token-missing' });
    expect(await verify(undefined)).toEqual({ kind: 'refused', reason: 'token-missing' });
    expect(await verify('x'.repeat(TURNSTILE_MAX_TOKEN_LENGTH + 1))).toEqual({
      kind: 'refused',
      reason: 'token-malformed',
    });
    expect(await verify('abc\ndef')).toEqual({ kind: 'refused', reason: 'token-malformed' });
    expect(await verify(' abc')).toEqual({ kind: 'refused', reason: 'token-malformed' }); // never sent padded
    expect(calls).toEqual([]);
    expect((await verify('x'.repeat(TURNSTILE_MAX_TOKEN_LENGTH))).kind).toBe('passed'); // at the bound: sent
    expect(calls).toHaveLength(1);
  });

  test('only what happened before the vendor acted is PROVIDER_UNAVAILABLE; after dispatch the outcome is unknown; never a pass', async () => {
    // siteverify spends the token when it checks it: after dispatch it may have (FIX-PLAT-008)
    expect((await failureOf(new TypeError('fetch failed'))).code).toBe('PROVIDER_OUTCOME_UNKNOWN');
    expect((await failureOf({ status: 503, body: JSON.stringify(PASS) })).code).toBe(
      'PROVIDER_OUTCOME_UNKNOWN',
    );
    expect((await failureOf({ status: 500 })).code).toBe('PROVIDER_OUTCOME_UNKNOWN');
    expect((await failureOf({ status: 429 })).code).toBe('PROVIDER_UNAVAILABLE');
    expect(
      (await failureOf(json({ success: false, 'error-codes': ['internal-error'] }))).code,
    ).toBe('PROVIDER_OUTCOME_UNKNOWN');
    const aborted = verifierFor(json(PASS));
    await expect(
      aborted.verifier.verify(
        { token: TOKEN, action: 'signup' },
        { correlationId: 'c', cancellation: { aborted: true } },
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE', details: { outcome: 'not-applied' } });
    expect(aborted.calls).toEqual([]); // cancelled before the call: nothing sent
    const controller = new AbortController();
    const during = verifierFor(new DOMException('aborted', 'AbortError'));
    await expect(
      during.verifier.verify(
        { token: TOKEN, action: 'signup' },
        { correlationId: 'c', cancellation: controller.signal },
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_OUTCOME_UNKNOWN' });
    expect(during.calls[0]?.init.signal).toBe(controller.signal);
  });

  test('an unreadable answer is PROVIDER_INVALID_RESPONSE; a refused configuration is PROVIDER_REJECTED', async () => {
    for (const answer of [
      { body: 'not json' },
      { body: '' },
      json([PASS]),
      json({ ...PASS, success: 'true' }),
      json({ ...PASS, hostname: undefined }),
      json({ ...PASS, action: undefined }),
      json({ ...PASS, challenge_ts: 'yesterday' }),
      { status: 400, body: JSON.stringify(PASS) },
      { status: 302 },
    ]) {
      expect((await failureOf(answer)).code, JSON.stringify(answer)).toBe(
        'PROVIDER_INVALID_RESPONSE',
      );
    }
    for (const code of ['invalid-input-secret', 'missing-input-secret', 'bad-request']) {
      expect((await failureOf(json({ success: false, 'error-codes': [code] }))).code).toBe(
        'PROVIDER_REJECTED',
      );
    }
    const details = (await failureOf({ body: 'not json' })).details;
    expect(details).toEqual({
      provider: 'turnstile',
      operation: 'siteverify',
      outcome: 'unknown',
    });
  });

  test('refuses misconfiguration and malformed calls with a TypeError that repeats no value', async () => {
    const make = (options: unknown) => () => createTurnstileVerifier(options as never);
    const hostnames = ['app.example.test'];
    expect(make(undefined)).toThrow(TypeError);
    expect(make({ secret: SECRET, expectedHostnames: hostnames })).toThrow(TypeError);
    expect(make({ secret: new SecretValue(''), expectedHostnames: hostnames })).toThrow(TypeError);
    for (const bad of [
      [],
      ['App.Example.Test'],
      ['a.test', 'a.test'],
      ['https://a.test'],
      'a.test',
    ]) {
      expect(make({ secret: new SecretValue(SECRET), expectedHostnames: bad })).toThrow(TypeError);
    }
    expect(
      make({ secret: new SecretValue(SECRET), expectedHostnames: hostnames, fetch: 'x' }),
    ).toThrow(TypeError);
    try {
      make({ secret: SECRET, expectedHostnames: hostnames })();
    } catch (error) {
      expectNoLeak(error);
    }
    const { verifier, calls } = verifierFor(json(PASS));
    await expect(verifier.verify({ token: TOKEN, action: 'sign up' }, CONTEXT)).rejects.toThrow(
      TypeError,
    );
    await expect(verifier.verify({ token: TOKEN, action: 'signup' }, {} as never)).rejects.toThrow(
      TypeError,
    );
    expect(calls).toEqual([]);
  });
});
