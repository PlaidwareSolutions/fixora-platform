import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BearerCredential } from '../credential.js';
import { STAFF_SESSION_MAX_AGE_MS } from '../recent.js';
import { BEARER_RENEW_MS, MAX_STREAMS_PER_SESSION, createStaffSessionLayer } from './layer.js';
import type { ProviderSession, ServerSignInProvider } from './port.js';
import { createSessionStore } from './store.js';

const ORIGIN = 'https://ops.example.test';
const API = 'https://api.example.test';
const COOKIE = '__Host-fixora-ops';
const EMAIL = 'staff@example.test';
const CODE = '123456';
const TOTP = '246810';
const SECRET = 'TOTPSECRETFIXTURE';
const RECOVERY = 'rcv-1111-2222';

let clock = 1_000_000_000_000;
let issued = 0;

function providerSession(startedAt = clock, replacement = false): ProviderSession {
  issued += 1;
  return {
    id: replacement ? 'session-id-2' : 'session-id-1',
    subject: 'user-test-1',
    sessionToken: new BearerCredential(
      replacement ? 'session-token-second' : 'session-token-fixture',
    ),
    bearer: new BearerCredential(`jwt-fixture-${String(issued)}`),
    startedAt,
  };
}

interface FakeProvider extends ServerSignInProvider {
  readonly calls: string[];
  send: 'known' | 'unknown' | 'failed';
  confirm: 'ok' | 'invalid' | 'expired';
  refreshAnswer: 'active' | 'ended' | 'failed';
  startedAt: number | undefined;
  /** The authenticator step answers with another session than the one it was asked for. */
  replaces: boolean;
  revokes: 'yes' | 'no' | 'throws';
}

function fakeProvider(): FakeProvider {
  const fake: FakeProvider = {
    name: 'fake',
    calls: [],
    send: 'known',
    confirm: 'ok',
    refreshAnswer: 'active',
    startedAt: undefined,
    replaces: false,
    revokes: 'yes',
    sendEmailCode(email) {
      fake.calls.push(`send ${email}`);
      if (fake.send === 'failed')
        return Promise.resolve({ kind: 'failed', reason: 'rate_limited' });
      return Promise.resolve(
        fake.send === 'unknown'
          ? { kind: 'sent' }
          : { kind: 'sent', attempt: new BearerCredential('method-fixture') },
      );
    },
    confirmEmailCode(attempt, code) {
      fake.calls.push(`confirm ${attempt.reveal()} ${code}`);
      if (fake.confirm !== 'ok') return Promise.resolve({ kind: 'failed', reason: fake.confirm });
      return Promise.resolve({
        kind: 'signed_in',
        session: providerSession(fake.startedAt ?? clock),
      });
    },
    refresh(token) {
      fake.calls.push(`refresh ${token.reveal()}`);
      if (fake.refreshAnswer === 'ended') return Promise.resolve({ kind: 'ended' });
      if (fake.refreshAnswer === 'failed')
        return Promise.resolve({ kind: 'failed', reason: 'unavailable' });
      return Promise.resolve({ kind: 'active', session: providerSession(fake.startedAt ?? clock) });
    },
    secondFactorStatus(subject) {
      fake.calls.push(`status ${subject}`);
      return Promise.resolve('not_enrolled');
    },
    startEnrolment(subject) {
      fake.calls.push(`enrol ${subject}`);
      return Promise.resolve({
        kind: 'started',
        enrolment: { secret: SECRET, recoveryCodes: [RECOVERY] },
      });
    },
    authenticateTotp(subject, token, code) {
      fake.calls.push(`totp ${subject} ${token.reveal()} ${code}`);
      if (code !== TOTP) return Promise.resolve({ kind: 'failed', reason: 'invalid' });
      return Promise.resolve({
        kind: 'signed_in',
        session: providerSession(fake.startedAt ?? clock, fake.replaces),
      });
    },
    revoke(token) {
      fake.calls.push(`revoke ${token.reveal()}`);
      if (fake.revokes === 'throws') return Promise.reject(new Error('down'));
      return Promise.resolve(fake.revokes === 'yes');
    },
  };
  return fake;
}

interface Upstream {
  readonly requests: {
    url: string;
    method: string;
    headers: Headers;
    body: string | undefined;
    redirect: RequestInit['redirect'];
  }[];
  answer: { status: number; body: string; headers?: Record<string, string> };
  /** When set, answers instead of `answer` (the stream tests hand back an open body). */
  respond?: ((init: RequestInit | undefined) => Response | Promise<Response>) | undefined;
}

function setup(storeOptions: Parameters<typeof createSessionStore>[0] = {}) {
  const provider = fakeProvider();
  const upstream: Upstream = {
    requests: [],
    answer: { status: 200, body: '{"data":{"reviews":[]},"meta":{}}' },
  };
  const fetchStub = vi.fn((url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    upstream.requests.push({
      url,
      method: init?.method ?? 'GET',
      headers,
      body: typeof init?.body === 'string' ? init.body : undefined,
      redirect: init?.redirect,
    });
    if (upstream.respond !== undefined) return Promise.resolve(upstream.respond(init));
    return Promise.resolve(
      new Response(upstream.answer.status === 204 ? null : upstream.answer.body, {
        status: upstream.answer.status,
        headers: {
          'content-type': 'application/json',
          'x-request-id': 'req-1',
          'set-cookie': 'upstream=1',
          'x-internal': 'secret-ish',
          ...upstream.answer.headers,
        },
      }),
    );
  });
  const store = createSessionStore({ now: () => clock, ...storeOptions });
  const layer = createStaffSessionLayer({
    provider,
    origin: ORIGIN,
    cookieName: COOKIE,
    apiOrigin: API,
    operations: [
      { method: 'GET', path: '/api/v1/me' },
      { method: 'GET', path: '/api/v1/manage/diagnostic-reviews' },
      { method: 'POST', path: '/api/v1/manage/diagnostic-reviews/{reviewId}/start' },
      { method: 'GET', path: '/api/v1/manage/ops/queues/{queueId}/events', stream: true },
    ],
    store,
    fetch: fetchStub as unknown as typeof fetch,
    now: () => clock,
  });
  return { provider, upstream, store, layer, fetchStub };
}

type Setup = ReturnType<typeof setup>;

function post(path: string, body: unknown, cookie?: string, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      ...(cookie === undefined ? {} : { cookie: `${COOKIE}=${cookie}` }),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function get(path: string, cookie?: string, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${path}`, {
    headers: { ...(cookie === undefined ? {} : { cookie: `${COOKIE}=${cookie}` }), ...headers },
  });
}

function cookieOf(response: Response): { value: string; maxAge: number } | undefined {
  const header = response.headers.get('set-cookie');
  if (header === null) return undefined;
  const match = new RegExp(
    `^${COOKIE}=([^;]*); Path=/; Max-Age=(\\d+); Secure; HttpOnly; SameSite=Strict$`,
  ).exec(header);
  if (match === null) throw new Error(`unexpected set-cookie: ${header}`);
  return { value: match[1] ?? '', maxAge: Number(match[2]) };
}

async function signIn(s: Setup): Promise<string> {
  const sent = await s.layer.session(post('/session/email-code', { email: EMAIL }));
  const pending = cookieOf(sent)?.value ?? '';
  const confirmed = await s.layer.session(
    post('/session/email-code/confirm', { code: CODE }, pending),
  );
  expect(await confirmed.json()).toEqual({ outcome: 'signed_in' });
  return cookieOf(confirmed)?.value ?? '';
}

beforeEach(() => {
  clock = 1_000_000_000_000;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('sign-in through the layer (FIX-SEC-005 D3 to D5)', () => {
  it('sends the code, keeps a pending entry and sets a ten-minute cookie', async () => {
    const s = setup();
    const response = await s.layer.session(post('/session/email-code', { email: EMAIL }));
    expect(await response.json()).toEqual({ outcome: 'code_sent' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    // the literal ten minutes, not the constant (review MINOR-2)
    expect(cookieOf(response)?.maxAge).toBe(600);
    expect(s.provider.calls).toEqual([`send ${EMAIL}`]);
  });

  it('confirms the code into a session under a new key whose cookie ends with the staff limit', async () => {
    const s = setup();
    const sent = await s.layer.session(post('/session/email-code', { email: EMAIL }));
    const pending = cookieOf(sent)?.value ?? '';
    const confirmed = await s.layer.session(
      post('/session/email-code/confirm', { code: CODE }, pending),
    );
    const session = cookieOf(confirmed);
    expect(session?.value).not.toBe(pending);
    expect(session?.maxAge).toBe(STAFF_SESSION_MAX_AGE_MS / 1000);
    expect(s.store.get(pending)).toBeUndefined();
    expect(s.store.get(session?.value ?? '')?.kind).toBe('session');
  });

  it('a session the provider started earlier gets only the time left of the staff limit', async () => {
    const s = setup();
    s.provider.startedAt = clock - 2 * 3_600_000;
    const key = await signIn(s);
    const state = await s.layer.session(get('/session', key));
    expect(cookieOf(state)?.maxAge).toBe((STAFF_SESSION_MAX_AGE_MS - 2 * 3_600_000) / 1000);
  });

  it('a session already past the staff limit is refused, revoked and no cookie is kept', async () => {
    const s = setup();
    s.provider.startedAt = clock - STAFF_SESSION_MAX_AGE_MS;
    const sent = await s.layer.session(post('/session/email-code', { email: EMAIL }));
    const confirmed = await s.layer.session(
      post('/session/email-code/confirm', { code: CODE }, cookieOf(sent)?.value),
    );
    expect(await confirmed.json()).toEqual({ outcome: 'failed', reason: 'expired' });
    expect(confirmed.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(s.provider.calls.at(-1)).toBe('revoke session-token-fixture');
    expect(s.store.size).toBe(0);
  });

  it('an unknown address gets the same answer, and its code fails without asking the provider', async () => {
    const s = setup();
    s.provider.send = 'unknown';
    const sent = await s.layer.session(post('/session/email-code', { email: EMAIL }));
    expect(await sent.json()).toEqual({ outcome: 'code_sent' });
    const confirmed = await s.layer.session(
      post('/session/email-code/confirm', { code: CODE }, cookieOf(sent)?.value),
    );
    expect(await confirmed.json()).toEqual({ outcome: 'failed', reason: 'invalid' });
    expect(s.provider.calls).toEqual([`send ${EMAIL}`]);
  });

  it('a malformed code or address never reaches the provider', async () => {
    const s = setup();
    const bad = await s.layer.session(post('/session/email-code', { email: 'no-at-sign' }));
    expect(await bad.json()).toEqual({ outcome: 'failed', reason: 'invalid' });
    const sent = await s.layer.session(post('/session/email-code', { email: EMAIL }));
    const pending = cookieOf(sent)?.value;
    for (const code of ['12345', '1234567', 'abcdef', ' 123456']) {
      const answer = await s.layer.session(post('/session/email-code/confirm', { code }, pending));
      expect(await answer.json(), code).toEqual({ outcome: 'failed', reason: 'invalid' });
    }
    expect(s.provider.calls).toEqual([`send ${EMAIL}`]);
  });

  it('a wrong code keeps the attempt; an expired one ends it and removes the cookie', async () => {
    const s = setup();
    const sent = await s.layer.session(post('/session/email-code', { email: EMAIL }));
    const pending = cookieOf(sent)?.value ?? '';
    s.provider.confirm = 'invalid';
    const wrong = await s.layer.session(
      post('/session/email-code/confirm', { code: CODE }, pending),
    );
    expect(await wrong.json()).toEqual({ outcome: 'failed', reason: 'invalid' });
    expect(s.store.get(pending)?.kind).toBe('pending');
    s.provider.confirm = 'expired';
    const expired = await s.layer.session(
      post('/session/email-code/confirm', { code: CODE }, pending),
    );
    expect(await expired.json()).toEqual({ outcome: 'failed', reason: 'expired' });
    expect(expired.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(s.store.get(pending)).toBeUndefined();
  });

  it('a pending attempt ends after ten minutes', async () => {
    const s = setup();
    const sent = await s.layer.session(post('/session/email-code', { email: EMAIL }));
    clock += 599_999;
    expect(s.store.get(cookieOf(sent)?.value ?? '')?.kind).toBe('pending');
    clock += 1; // 600 seconds exactly
    const late = await s.layer.session(
      post('/session/email-code/confirm', { code: CODE }, cookieOf(sent)?.value),
    );
    expect(await late.json()).toEqual({ outcome: 'failed', reason: 'expired' });
  });

  it('a new send over a live session revokes and forgets the old session', async () => {
    const s = setup();
    const key = await signIn(s);
    await s.layer.session(post('/session/email-code', { email: EMAIL }, key));
    expect(s.store.get(key)).toBeUndefined();
    expect(s.provider.calls).toContain('revoke session-token-fixture');
  });

  it("the state is the provider's answer: signed in, ended (cookie removed) or unavailable", async () => {
    const s = setup();
    expect(await (await s.layer.session(get('/session'))).json()).toEqual({ state: 'signed_out' });
    const key = await signIn(s);
    const live = await s.layer.session(get('/session', key));
    const body = (await live.json()) as { state: string; person: string };
    expect(body.state).toBe('signed_in');
    expect(body.person).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(body)).not.toContain('user-test-1');
    s.provider.refreshAnswer = 'failed';
    const down = await s.layer.session(get('/session', key));
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ state: 'unavailable' });
    expect(s.store.get(key)?.kind).toBe('session');
    s.provider.refreshAnswer = 'ended';
    const ended = await s.layer.session(get('/session', key));
    expect(await ended.json()).toEqual({ state: 'signed_out' });
    expect(ended.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(s.store.get(key)).toBeUndefined();
  });

  it('a session past the staff limit is gone from the store', async () => {
    const s = setup();
    const key = await signIn(s);
    clock += STAFF_SESSION_MAX_AGE_MS;
    const state = await s.layer.session(get('/session', key));
    expect(await state.json()).toEqual({ state: 'signed_out' });
    expect(state.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});

describe('the second factor through the layer', () => {
  it('status, enrolment and the code act on the server-held session', async () => {
    const s = setup();
    const key = await signIn(s);
    expect(await (await s.layer.session(get('/session/second-factor', key))).json()).toEqual({
      status: 'not_enrolled',
    });
    const started = await s.layer.session(post('/session/second-factor/enrolment', {}, key));
    expect(await started.json()).toEqual({
      outcome: 'started',
      enrolment: { secret: SECRET, recovery_codes: [RECOVERY] },
    });
    expect(started.headers.get('cache-control')).toBe('no-store');
    const wrong = await s.layer.session(
      post('/session/second-factor/challenge', { code: '111111' }, key),
    );
    expect(await wrong.json()).toEqual({ outcome: 'failed', reason: 'invalid' });
    const ok = await s.layer.session(
      post('/session/second-factor/enrolment/confirm', { code: TOTP }, key),
    );
    expect(await ok.json()).toEqual({ outcome: 'verified' });
    expect(s.provider.calls).toContain(`totp user-test-1 session-token-fixture ${TOTP}`);
  });

  it('the factor does not move the session end', async () => {
    const s = setup();
    const key = await signIn(s);
    clock += 3_600_000;
    s.provider.startedAt = clock; // a provider answer must never extend the end
    await s.layer.session(post('/session/second-factor/challenge', { code: TOTP }, key));
    const state = await s.layer.session(get('/session', key));
    expect(cookieOf(state)?.maxAge).toBe((STAFF_SESSION_MAX_AGE_MS - 3_600_000) / 1000);
  });

  const revoked = (s: Setup) => s.provider.calls.filter((call) => call.startsWith('revoke '));
  const challenge = (s: Setup, key: string) =>
    s.layer.session(post('/session/second-factor/challenge', { code: TOTP }, key));
  const heldToken = (s: Setup, key: string) => {
    const held = s.store.get(key);
    return held?.kind === 'session' ? held.session.sessionToken.reveal() : undefined;
  };

  it('a step that stays in the same session, or does not say, revokes nothing', async () => {
    const s = setup();
    const key = await signIn(s);
    expect(await (await challenge(s, key)).json()).toEqual({ outcome: 'verified' });
    const original = s.provider.authenticateTotp.bind(s.provider);
    s.provider.authenticateTotp = async (...input) => {
      const answer = await original(...input);
      if (answer.kind !== 'signed_in') return answer;
      const { subject, sessionToken, bearer, startedAt } = answer.session;
      return { kind: 'signed_in', session: { subject, sessionToken, bearer, startedAt } };
    };
    expect(await (await challenge(s, key)).json()).toEqual({ outcome: 'verified' });
    expect(revoked(s)).toEqual([]);
  });

  it.each(['yes', 'no', 'throws'] as const)(
    'a step that answers with another session keeps that one and ends the earlier one (ended: %s)',
    async (revokes) => {
      const s = setup();
      const key = await signIn(s);
      clock += 3_600_000;
      s.provider.replaces = true;
      s.provider.revokes = revokes;
      expect(await (await challenge(s, key)).json()).toEqual({ outcome: 'verified' });
      expect(revoked(s)).toEqual(['revoke session-token-fixture']);
      expect(heldToken(s, key)).toBe('session-token-second');
      // the end of the sign-in does not move, though the other session began later
      expect(cookieOf(await s.layer.session(get('/session', key)))?.maxAge).toBe(
        (STAFF_SESSION_MAX_AGE_MS - 3_600_000) / 1000,
      );
    },
  );

  it.each(['gone', 'failing'] as const)(
    'when the store cannot keep the other session (%s), that one is ended',
    async (fault) => {
      const s = setup();
      const key = await signIn(s);
      s.provider.replaces = true;
      s.store.update = () => {
        if (fault === 'failing') throw new Error('store down');
        return false;
      };
      const answer = await challenge(s, key);
      expect(await answer.json()).toEqual({
        outcome: 'failed',
        reason: fault === 'gone' ? 'expired' : 'unavailable',
      });
      expect(revoked(s)).toEqual(['revoke session-token-second']);
    },
  );

  it('a renewal of the earlier session that ends with it leaves the session that replaced it', async () => {
    const s = setup();
    const key = await signIn(s);
    clock += BEARER_RENEW_MS;
    let release: (() => void) | undefined;
    s.provider.refresh = () =>
      new Promise((resolve) => {
        release = () => {
          resolve({ kind: 'ended' });
        };
      });
    const forwarded = s.layer.forward(get('/api/v1/me', key));
    await new Promise((r) => setTimeout(r, 0));
    s.provider.replaces = true;
    expect(await (await challenge(s, key)).json()).toEqual({ outcome: 'verified' });
    release?.();
    expect(cookieOf(await forwarded)).toBeUndefined();
    expect(heldToken(s, key)).toBe('session-token-second');
  });

  it('without a session every factor step is refused and the provider is not asked', async () => {
    const s = setup();
    expect(await (await s.layer.session(get('/session/second-factor'))).json()).toEqual({
      status: 'unknown',
    });
    for (const path of [
      '/session/second-factor/enrolment/confirm',
      '/session/second-factor/challenge',
    ]) {
      const answer = await s.layer.session(post(path, { code: TOTP }));
      expect(await answer.json()).toEqual({ outcome: 'failed', reason: 'expired' });
    }
    const enrol = await s.layer.session(post('/session/second-factor/enrolment', {}));
    expect(await enrol.json()).toEqual({ outcome: 'failed', reason: 'expired' });
    expect(s.provider.calls).toEqual([]);
  });
});

describe('sign-out (AC-12)', () => {
  it('revokes at the provider, forgets the session and removes the cookie', async () => {
    const s = setup();
    const key = await signIn(s);
    const out = await s.layer.session(post('/session/sign-out', {}, key));
    expect(await out.json()).toEqual({ outcome: 'signed_out', revoked: true });
    expect(out.headers.get('set-cookie')).toBe(
      `${COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`,
    );
    expect(s.store.get(key)).toBeUndefined();
    expect(s.provider.calls.at(-1)).toBe('revoke session-token-fixture');
  });
});

describe('the CSRF control (AC-12, D6)', () => {
  const foreign = [
    { origin: 'https://evil.example' },
    { origin: ORIGIN, 'sec-fetch-site': 'cross-site' },
    { origin: ORIGIN, 'sec-fetch-site': 'same-site' },
  ];

  it('refuses every state-changing session route from another origin, or without one, and changes nothing', async () => {
    const s = setup();
    const key = await signIn(s);
    const calls = s.provider.calls.length;
    const paths = [
      '/session/email-code',
      '/session/email-code/confirm',
      '/session/second-factor/enrolment',
      '/session/second-factor/enrolment/confirm',
      '/session/second-factor/challenge',
      '/session/sign-out',
    ];
    for (const path of paths) {
      for (const headers of foreign) {
        const answer = await s.layer.session(post(path, { email: EMAIL }, key, headers));
        expect(answer.status, `${path} ${JSON.stringify(headers)}`).toBe(403);
        expect(answer.headers.get('set-cookie')).toBeNull();
      }
      const noOrigin = new Request(`${ORIGIN}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${key}` },
        body: '{}',
      });
      expect((await s.layer.session(noOrigin)).status, path).toBe(403);
    }
    expect(s.provider.calls.length).toBe(calls);
    expect(s.store.get(key)?.kind).toBe('session');
  });

  it('refuses a body that is not JSON, too large, or with other keys', async () => {
    const s = setup();
    const form = new Request(`${ORIGIN}/session/email-code`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
      body: `email=${EMAIL}`,
    });
    expect((await s.layer.session(form)).status).toBe(400);
    const large = post('/session/email-code', { email: 'a'.repeat(5000) });
    expect((await s.layer.session(large)).status).toBe(400);
    const extra = post('/session/email-code', { email: EMAIL, createUser: true });
    expect((await s.layer.session(extra)).status).toBe(400);
    expect(s.provider.calls).toEqual([]);
  });

  it('answers an unknown path 404 and a wrong method 400', async () => {
    const s = setup();
    expect((await s.layer.session(get('/session/other'))).status).toBe(404);
    expect((await s.layer.session(get('/session/sign-out'))).status).toBe(400);
    expect((await s.layer.session(get('/sessionx'))).status).toBe(404);
  });
});

describe('the forwarder (AC-11, D8, D14)', () => {
  it('adds the server-held bearer and forwards only the declared headers', async () => {
    const s = setup();
    const key = await signIn(s);
    const response = await s.layer.forward(
      get('/api/v1/manage/diagnostic-reviews?limit=5', key, {
        authorization: 'Bearer from-the-browser',
        'x-correlation-id': 'c-1',
        'x-fixora-client': 'operations-web',
        'x-other': 'dropped',
      }),
    );
    expect(response.status).toBe(200);
    const sent = s.upstream.requests[0];
    expect(sent?.url).toBe(`${API}/api/v1/manage/diagnostic-reviews?limit=5`);
    expect(sent?.headers.get('authorization')).toMatch(/^Bearer jwt-fixture-\d+$/);
    expect(sent?.headers.get('cookie')).toBeNull();
    expect(sent?.headers.get('x-other')).toBeNull();
    expect(sent?.headers.get('x-correlation-id')).toBe('c-1');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('x-internal')).toBeNull();
    expect(response.headers.get('x-request-id')).toBe('req-1');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('without a session the request goes without a bearer, and the API answers for itself', async () => {
    const s = setup();
    await s.layer.forward(
      get('/api/v1/me', undefined, { authorization: 'Bearer from-the-browser' }),
    );
    expect(s.upstream.requests[0]?.headers.get('authorization')).toBeNull();
  });

  it('forwards a declared command with its body and key', async () => {
    const s = setup();
    const key = await signIn(s);
    s.upstream.answer = {
      status: 200,
      body: '{"data":{},"meta":{}}',
      headers: { 'idempotency-replayed': 'true' },
    };
    const response = await s.layer.forward(
      post('/api/v1/manage/diagnostic-reviews/r-1/start', { version: 2 }, key, {
        'idempotency-key': 'k-1',
      }),
    );
    expect(response.headers.get('idempotency-replayed')).toBe('true');
    expect(s.upstream.requests[0]?.body).toBe('{"version":2}');
    expect(s.upstream.requests[0]?.headers.get('idempotency-key')).toBe('k-1');
  });

  it('refuses an operation the app does not call, and a foreign origin, before anything is sent', async () => {
    const s = setup();
    const key = await signIn(s);
    for (const path of [
      '/api/v1/manage/users/u-1/suspend',
      '/api/v1/me/../manage',
      '/api/v2/me',
      '/other',
    ]) {
      const answer = await s.layer.forward(post(path, {}, key));
      expect(answer.status, path).toBe(404);
    }
    expect((await s.layer.forward(post('/api/v1/me', {}, key))).status).toBe(404); // GET only
    const foreign = await s.layer.forward(
      post('/api/v1/manage/diagnostic-reviews/r-1/start', {}, key, {
        origin: 'https://evil.example',
      }),
    );
    expect(foreign.status).toBe(403);
    expect(s.upstream.requests).toEqual([]);
  });

  it('refuses an oversized body locally', async () => {
    const s = setup();
    const key = await signIn(s);
    const answer = await s.layer.forward(
      post('/api/v1/manage/diagnostic-reviews/r-1/start', { notes: 'x'.repeat(70 * 1024) }, key),
    );
    expect(answer.status).toBe(400);
    expect(s.upstream.requests).toEqual([]);
  });

  it('renews the bearer once it is older than the bound, and only then', async () => {
    const s = setup();
    const key = await signIn(s);
    await s.layer.forward(get('/api/v1/me', key));
    clock += BEARER_RENEW_MS - 1;
    await s.layer.forward(get('/api/v1/me', key));
    expect(s.provider.calls.filter((c) => c.startsWith('refresh'))).toHaveLength(0);
    clock += 1;
    await Promise.all([
      s.layer.forward(get('/api/v1/me', key)),
      s.layer.forward(get('/api/v1/me', key)),
    ]);
    expect(s.provider.calls.filter((c) => c.startsWith('refresh'))).toHaveLength(1);
    const bearers = s.upstream.requests.map((r) => r.headers.get('authorization'));
    expect(bearers[0]).toBe(bearers[1]);
    expect(bearers[2]).not.toBe(bearers[1]);
  });

  it('a renewal that finds the session ended forwards without a bearer and removes the cookie', async () => {
    const s = setup();
    const key = await signIn(s);
    clock += BEARER_RENEW_MS;
    s.provider.refreshAnswer = 'ended';
    const answer = await s.layer.forward(get('/api/v1/me', key));
    expect(s.upstream.requests[0]?.headers.get('authorization')).toBeNull();
    expect(answer.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('AUTH_SESSION_TOO_OLD from the API ends the session here, revokes it and removes the cookie', async () => {
    const s = setup();
    const key = await signIn(s);
    s.upstream.answer = {
      status: 401,
      body: '{"error":{"code":"AUTH_SESSION_TOO_OLD","message":"x","retryable":false}}',
    };
    const answer = await s.layer.forward(get('/api/v1/manage/diagnostic-reviews', key));
    expect(answer.status).toBe(401);
    expect(answer.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(s.store.get(key)).toBeUndefined();
    expect(s.provider.calls.at(-1)).toBe('revoke session-token-fixture');
    const state = await s.layer.session(get('/session', key));
    expect(await state.json()).toEqual({ state: 'signed_out' });
  });

  it('another 401 leaves the session for the browser to renew', async () => {
    const s = setup();
    const key = await signIn(s);
    s.upstream.answer = {
      status: 401,
      body: '{"error":{"code":"AUTH_MULTI_FACTOR_REQUIRED","message":"x","retryable":false}}',
    };
    const answer = await s.layer.forward(get('/api/v1/manage/diagnostic-reviews', key));
    expect(answer.headers.get('set-cookie')).toBeNull();
    expect(s.store.get(key)?.kind).toBe('session');
  });

  it('an unreachable or redirecting API is a retryable 503 in the API envelope', async () => {
    const s = setup();
    s.fetchStub.mockImplementationOnce(() =>
      Promise.reject(new Error('connect refused api.example.test')),
    );
    const down = await s.layer.forward(get('/api/v1/me'));
    expect(down.status).toBe(503);
    const body = (await down.json()) as { error: { code: string; retryable: boolean } };
    expect(body.error).toMatchObject({ code: 'API_NOT_READY', retryable: true });
    expect(JSON.stringify(body)).not.toContain('api.example.test');
    s.upstream.answer = { status: 302, body: '' };
    expect((await s.layer.forward(get('/api/v1/me'))).status).toBe(503);
  });
});

describe('review fix round (MINOR-2, MINOR-3, notes)', () => {
  it('a JSON body sent with another content type is refused before anything is called', async () => {
    const s = setup();
    for (const type of [
      'text/plain',
      'application/jsonx',
      'text/json',
      'application/json; charset=latin1',
    ]) {
      const answer = await s.layer.session(
        new Request(`${ORIGIN}/session/email-code`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': type },
          body: JSON.stringify({ email: EMAIL }),
        }),
      );
      expect(answer.status, type).toBe(400);
      expect(((await answer.json()) as { error: { code: string } }).error.code).toBe(
        'API_UNSUPPORTED_MEDIA_TYPE',
      );
    }
    expect(s.provider.calls).toEqual([]);
  });

  it('the forwarder never follows a redirect of the API', async () => {
    const s = setup();
    await s.layer.forward(get('/api/v1/me'));
    expect(s.upstream.requests[0]?.redirect).toBe('manual');
  });

  it('an API answer larger than the bound is refused as unavailable, not passed on', async () => {
    const s = setup();
    s.upstream.answer = { status: 200, body: `{"data":"${'x'.repeat(1024 * 1024)}"}` };
    const answer = await s.layer.forward(get('/api/v1/me'));
    expect(answer.status).toBe(503);
    expect(((await answer.json()) as { error: { code: string } }).error.code).toBe('API_NOT_READY');
  });

  it('a provider that throws at once leaves no renewal behind: the next renewal asks again', async () => {
    const s = setup();
    const key = await signIn(s);
    const original = s.provider.refresh.bind(s.provider);
    let throws = true;
    s.provider.refresh = (token) => {
      if (throws) throw new Error('synchronous failure');
      return original(token);
    };
    const down = await s.layer.session(get('/session', key));
    expect(down.status).toBe(503);
    throws = false;
    const back = await s.layer.session(get('/session', key));
    expect(await back.json()).toMatchObject({ state: 'signed_in' });
    expect(s.provider.calls.filter((c) => c.startsWith('refresh'))).toHaveLength(1);
  });

  it('with the pending bound full a waiting sign-in still confirms, and sessions are untouched', async () => {
    const s = setup({ maxPending: 3 });
    const sessionKey = await signIn(s);
    const waiting: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const sent = await s.layer.session(post('/session/email-code', { email: EMAIL }));
      waiting.push(cookieOf(sent)?.value ?? '');
    }
    // the bound is full: the newest waiting sign-in confirms
    const confirmed = await s.layer.session(
      post('/session/email-code/confirm', { code: CODE }, waiting[2]),
    );
    expect(await confirmed.json()).toEqual({ outcome: 'signed_in' });
    // two more sends: the oldest waiting sign-in is the one evicted
    await s.layer.session(post('/session/email-code', { email: EMAIL }));
    await s.layer.session(post('/session/email-code', { email: EMAIL }));
    const evicted = await s.layer.session(
      post('/session/email-code/confirm', { code: CODE }, waiting[0]),
    );
    expect(await evicted.json()).toEqual({ outcome: 'failed', reason: 'expired' });
    const kept = await s.layer.session(
      post('/session/email-code/confirm', { code: CODE }, waiting[1]),
    );
    expect(await kept.json()).toEqual({ outcome: 'signed_in' });
    expect(await (await s.layer.session(get('/session', sessionKey))).json()).toMatchObject({
      state: 'signed_in',
    });
  });
});

describe('re-review fix round (F1, F3)', () => {
  it('unknown-address sends never push out a real waiting sign-in while they can push out each other', async () => {
    const s = setup({ maxPending: 3 });
    const sent = await s.layer.session(post('/session/email-code', { email: EMAIL }));
    const waiting = cookieOf(sent)?.value ?? '';
    s.provider.send = 'unknown';
    for (let i = 0; i < 30; i += 1) {
      await s.layer.session(
        post('/session/email-code', { email: `nobody${String(i)}@example.test` }),
      );
    }
    s.provider.send = 'known';
    const confirmed = await s.layer.session(
      post('/session/email-code/confirm', { code: CODE }, waiting),
    );
    expect(await confirmed.json()).toEqual({ outcome: 'signed_in' });
  });

  it('a renewal that finishes after the authenticator step keeps the session holding the factor', async () => {
    const s = setup();
    const key = await signIn(s);
    clock += BEARER_RENEW_MS;
    let release: (() => void) | undefined;
    const original = s.provider.refresh.bind(s.provider);
    s.provider.refresh = (token) =>
      new Promise((resolve) => {
        release = () => {
          resolve(original(token));
        };
      });
    // a forwarded call starts a renewal that waits on the provider
    const forwarded = s.layer.forward(get('/api/v1/me', key));
    await new Promise((r) => setTimeout(r, 0));
    expect(release).toBeDefined();
    // meanwhile the authenticator step stores the session that holds the factor
    const verified = await s.layer.session(
      post('/session/second-factor/challenge', { code: TOTP }, key),
    );
    expect(await verified.json()).toEqual({ outcome: 'verified' });
    const withFactor = s.store.get(key);
    release?.();
    await forwarded;
    // the older renewal answer did not overwrite it
    expect(s.store.get(key)).toBe(withFactor);
    expect(s.upstream.requests.at(-1)?.headers.get('authorization')).toBe(
      withFactor?.kind === 'session' ? `Bearer ${withFactor.session.bearer.reveal()}` : 'none',
    );
  });
});

describe('no session material leaves the server (AC-15 of FIX-SEC-004, D13)', () => {
  it('writes nothing to the console and returns no token, code or address in any answer', async () => {
    const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const spies = methods.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const s = setup();
    const bodies: string[] = [];
    const record = async (response: Response) => {
      bodies.push(await response.clone().text(), JSON.stringify([...response.headers]));
      return response;
    };
    const sent = await record(await s.layer.session(post('/session/email-code', { email: EMAIL })));
    const pending = cookieOf(sent)?.value;
    const confirmed = await record(
      await s.layer.session(post('/session/email-code/confirm', { code: CODE }, pending)),
    );
    const key = cookieOf(confirmed)?.value;
    await record(await s.layer.session(get('/session', key)));
    await record(
      await s.layer.session(post('/session/second-factor/challenge', { code: TOTP }, key)),
    );
    await record(await s.layer.forward(get('/api/v1/me', key)));
    s.provider.refreshAnswer = 'failed';
    await record(await s.layer.session(get('/session', key)));
    await record(await s.layer.session(post('/session/sign-out', {}, key)));
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    const all = bodies.join('\n');
    for (const secret of [
      EMAIL,
      CODE,
      TOTP,
      'session-token-fixture',
      'jwt-fixture',
      'method-fixture',
      'user-test-1',
    ]) {
      expect(all, secret).not.toContain(secret);
    }
  });
});

describe('a forwarded stream (FIX-OPSW-014 D-11)', () => {
  const PATH = '/api/v1/manage/ops/queues/q-1/events';
  const encoder = new TextEncoder();

  /** An upstream event stream the test writes to, which records the abort of its call. */
  function openUpstream(s: Setup) {
    const state: { aborted: boolean; write: (text: string) => void; end: () => void } = {
      aborted: false,
      write: () => undefined,
      end: () => undefined,
    };
    s.upstream.respond = (init) => {
      const body = new ReadableStream<Uint8Array>({
        start(sink) {
          state.write = (text) => {
            sink.enqueue(encoder.encode(text));
          };
          state.end = () => {
            sink.close();
          };
          init?.signal?.addEventListener('abort', () => {
            state.aborted = true;
            try {
              sink.error(new Error('aborted'));
            } catch {
              // already closed
            }
          });
        },
      });
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'x-request-id': 'req-stream',
          'set-cookie': 'upstream=1',
          'x-internal': 'secret-ish',
        },
      });
    };
    return state;
  }

  const decoder = new TextDecoder();
  async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
    const { done, value } = await reader.read();
    return done ? '<end>' : decoder.decode(value);
  }

  it('passes the open stream through as it arrives, with the server-held bearer and no upstream header but the ids', async () => {
    const s = setup();
    const key = await signIn(s);
    const up = openUpstream(s);
    const response = await s.layer.forward(
      get(PATH, key, { authorization: 'Bearer from-the-browser', accept: 'text/event-stream' }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-request-id')).toBe('req-stream');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('x-internal')).toBeNull();
    const sent = s.upstream.requests.at(-1);
    expect(sent?.url).toBe(`${API}${PATH}`);
    expect(sent?.headers.get('authorization')).toMatch(/^Bearer jwt-fixture-\d+$/);
    expect(sent?.headers.get('cookie')).toBeNull();
    expect(sent?.redirect).toBe('manual');
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    up.write('event: sync\ndata: {}\n\n');
    expect(await readChunk(reader)).toBe('event: sync\ndata: {}\n\n');
    // the second event arrives while the first was already read: nothing waits for the end
    up.write('event: changed\ndata: {}\n\n');
    expect(await readChunk(reader)).toBe('event: changed\ndata: {}\n\n');
    up.end();
    expect(await readChunk(reader)).toBe('<end>');
    expect(up.aborted).toBe(false);
  });

  it('an open stream outlives the deadline of an ordinary call', async () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      const up = openUpstream(s);
      const response = await s.layer.forward(get(PATH));
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(up.aborted).toBe(false);
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      up.write(': keep-alive\n\n');
      expect(await readChunk(reader)).toBe(': keep-alive\n\n');
    } finally {
      vi.useRealTimers();
    }
  });

  it('the upstream call ends when the browser leaves', async () => {
    const s = setup();
    const up = openUpstream(s);
    const left = new AbortController();
    const response = await s.layer.forward(
      new Request(`${ORIGIN}${PATH}`, { signal: left.signal }),
    );
    expect(response.status).toBe(200);
    left.abort();
    expect(up.aborted).toBe(true);
    // and when the reader of the response gives it up
    const again = setup();
    const second = openUpstream(again);
    const other = await again.layer.forward(get(PATH));
    await other.body?.cancel();
    expect(second.aborted).toBe(true);
  });

  it('signing out ends the streams opened under that session, and only those', async () => {
    const s = setup();
    const key = await signIn(s);
    const mine = openUpstream(s);
    const response = await s.layer.forward(get(PATH, key));
    const anonymous = openUpstream(s);
    await s.layer.forward(get(PATH));
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    await s.layer.session(post('/session/sign-out', {}, key));
    expect(mine.aborted).toBe(true);
    expect(await readChunk(reader)).toBe('<end>');
    expect(anonymous.aborted).toBe(false);
  });

  it('a session the provider ended ends its streams at the next renewal', async () => {
    const s = setup();
    const key = await signIn(s);
    const up = openUpstream(s);
    await s.layer.forward(get(PATH, key));
    s.upstream.respond = undefined;
    clock += BEARER_RENEW_MS + 1;
    s.provider.refreshAnswer = 'ended';
    await s.layer.forward(get('/api/v1/me', key));
    expect(up.aborted).toBe(true);
  });

  it('a stream ends itself when its session reaches its end, though no call comes', async () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      const key = await signIn(s);
      const up = openUpstream(s);
      await s.layer.forward(get(PATH, key));
      await vi.advanceTimersByTimeAsync(STAFF_SESSION_MAX_AGE_MS - 1);
      expect(up.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(up.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a session that ended while the API answered gets no stream', async () => {
    const s = setup();
    const key = await signIn(s);
    let aborted = false;
    s.upstream.respond = async (init) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      // the person signs out in another tab before the answer arrives
      await s.layer.session(post('/session/sign-out', {}, key));
      return new Response(new ReadableStream<Uint8Array>(), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };
    const answer = await s.layer.forward(get(PATH, key));
    expect(answer.status).toBe(503);
    expect(aborted).toBe(true);
    expect(answer.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('a browser that left while the API answered gets no stream, and nothing is kept', async () => {
    const s = setup();
    const up = openUpstream(s);
    const left = new AbortController();
    left.abort();
    const answer = await s.layer.forward(new Request(`${ORIGIN}${PATH}`, { signal: left.signal }));
    expect(answer.status).toBe(503);
    expect(up.aborted).toBe(true);
  });

  it('one session holds at most the bound of open streams; one that ends frees a place', async () => {
    const s = setup();
    const key = await signIn(s);
    const opened: Response[] = [];
    for (let n = 0; n < MAX_STREAMS_PER_SESSION; n += 1) {
      openUpstream(s);
      opened.push(await s.layer.forward(get(PATH, key)));
    }
    expect(opened.every((response) => response.status === 200)).toBe(true);
    const extra = openUpstream(s);
    const refused = await s.layer.forward(get(PATH, key));
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ error: { code: 'API_STREAM_CAPACITY' } });
    expect(extra.aborted).toBe(true);
    // a browser that gives one up, by cancelling or by leaving, frees its place
    await opened[0]?.body?.cancel();
    openUpstream(s);
    expect((await s.layer.forward(get(PATH, key))).status).toBe(200);
    // another session is not counted with it
    const other = setup();
    const otherKey = await signIn(other);
    openUpstream(other);
    expect((await other.layer.forward(get(PATH, otherKey))).status).toBe(200);
  });

  it('a page of another site or origin cannot open a stream; an ordinary read is as before', async () => {
    const s = setup();
    const key = await signIn(s);
    const before = s.upstream.requests.length;
    for (const site of ['cross-site', 'same-site', 'none']) {
      const answer = await s.layer.forward(get(PATH, key, { 'sec-fetch-site': site }));
      expect(answer.status, site).toBe(403);
    }
    expect(s.upstream.requests).toHaveLength(before);
    openUpstream(s);
    expect(
      (await s.layer.forward(get(PATH, key, { 'sec-fetch-site': 'same-origin' }))).status,
    ).toBe(200);
    s.upstream.respond = undefined;
    const read = await s.layer.forward(get('/api/v1/me', key, { 'sec-fetch-site': 'cross-site' }));
    expect(read.status).toBe(200);
  });

  it('a refusal of a stream is read whole and answered as any other', async () => {
    const s = setup();
    s.upstream.answer = {
      status: 403,
      body: '{"error":{"code":"AUTH_FORBIDDEN","message":"x","retryable":false,"details":{}}}',
    };
    const refused = await s.layer.forward(get(PATH));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: 'AUTH_FORBIDDEN' } });
  });

  it('an API without the stream answers "no stream" (204), any other 404 stays a 404', async () => {
    const s = setup();
    const notFound = (code: string) =>
      JSON.stringify({ error: { code, message: 'x', retryable: false, details: {} } });
    s.upstream.answer = { status: 404, body: notFound('API_ROUTE_NOT_FOUND') };
    const none = await s.layer.forward(get(PATH));
    expect(none.status).toBe(204);
    expect(await none.text()).toBe('');
    expect(none.headers.get('cache-control')).toBe('no-store');
    s.upstream.answer = { status: 404, body: notFound('OPERATIONS_CASE_NOT_FOUND') };
    expect((await s.layer.forward(get(PATH))).status).toBe(404);
    // an ordinary operation's route-not-found is not rewritten
    s.upstream.answer = { status: 404, body: notFound('API_ROUTE_NOT_FOUND') };
    expect((await s.layer.forward(get('/api/v1/me'))).status).toBe(404);
  });

  it('a 200 that is no event stream is refused as unavailable, and its call ended', async () => {
    const s = setup();
    let aborted = false;
    s.upstream.respond = (init) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return new Response('{"data":{}}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const answer = await s.layer.forward(get(PATH));
    expect(answer.status).toBe(503);
    expect(await answer.json()).toMatchObject({ error: { code: 'API_NOT_READY' } });
    expect(aborted).toBe(true);
  });

  it('an operation that is not declared a stream is read whole even when the API answers a stream', async () => {
    const s = setup();
    s.upstream.answer = {
      status: 200,
      body: 'event: sync\ndata: {}\n\n',
      headers: { 'content-type': 'text/event-stream' },
    };
    const answer = await s.layer.forward(get('/api/v1/me'));
    expect(await answer.text()).toBe('event: sync\ndata: {}\n\n');
  });

  it('a stream is declared on a GET, as a boolean', () => {
    const build = (operation: object) =>
      createStaffSessionLayer({
        provider: fakeProvider(),
        origin: ORIGIN,
        cookieName: COOKIE,
        apiOrigin: API,
        operations: [operation as never],
      });
    expect(() => build({ method: 'POST', path: '/api/v1/x/events', stream: true })).toThrow(
      TypeError,
    );
    expect(() => build({ method: 'GET', path: '/api/v1/x/events', stream: 'yes' })).toThrow(
      TypeError,
    );
    expect(() => build({ method: 'GET', path: '/api/v1/x/events', stream: false })).not.toThrow();
  });
});
