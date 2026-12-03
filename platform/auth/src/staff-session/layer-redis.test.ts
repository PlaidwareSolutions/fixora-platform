import { describe, expect, it, vi } from 'vitest';

import { BearerCredential } from '../credential.js';
import { createStaffSessionLayer } from './layer.js';
import type { ProviderSession, ServerSignInProvider } from './port.js';
import { createRedisSessionStore, type SessionKv } from './redis-store.js';

const ORIGIN = 'https://ops.example.test';
const COOKIE = '__Host-fixora-ops';
const NOW = 1_000_000_000_000;

const session: ProviderSession = {
  subject: 'user-1',
  sessionToken: new BearerCredential('st'),
  bearer: new BearerCredential('jwt'),
  startedAt: NOW,
};

const provider: ServerSignInProvider = {
  name: 'fake',
  sendEmailCode: () => Promise.resolve({ kind: 'sent', attempt: new BearerCredential('a') }),
  confirmEmailCode: () => Promise.resolve({ kind: 'signed_in', session }),
  refresh: () => Promise.resolve({ kind: 'active', session }),
  secondFactorStatus: () => Promise.resolve('enrolled'),
  startEnrolment: () => Promise.resolve({ kind: 'failed', reason: 'not_supported' }),
  authenticateTotp: () => Promise.resolve({ kind: 'signed_in', session }),
  revoke: () => Promise.resolve(true),
};

function build(kv: SessionKv) {
  const store = createRedisSessionStore({
    kv,
    now: () => NOW,
    keyFor: (id) => `fixora:development:session:staff-operations:${id}`,
  });
  return createStaffSessionLayer({
    provider,
    origin: ORIGIN,
    cookieName: COOKIE,
    apiOrigin: 'https://api.example.test',
    operations: [],
    store,
    now: () => NOW,
  });
}

const post = (path: string, body: unknown, cookie?: string) =>
  new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      ...(cookie === undefined ? {} : { cookie: `${COOKIE}=${cookie}` }),
    },
    body: JSON.stringify(body),
  });

const valueOf = (response: Response): string =>
  /=([^;]*);/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '';

function memoryKv(): SessionKv & { down: boolean; writesDown: boolean } {
  const data = new Map<string, string>();
  const kv = {
    down: false,
    writesDown: false,
    get: (k: string) =>
      kv.down ? Promise.reject(new Error('down')) : Promise.resolve(data.get(k) ?? null),
    setWithTtl: (k: string, v: string) => {
      if (kv.down || kv.writesDown) return Promise.reject(new Error('down'));
      data.set(k, v);
      return Promise.resolve(true);
    },
    delete: (k: string) => Promise.resolve(data.delete(k)),
  };
  return kv;
}

describe('the staff layer on the Redis store (FIX-SEC-005 Part 3c)', () => {
  it('signs in, reads the session back and signs out through Redis', async () => {
    const kv = memoryKv();
    const layer = build(kv);
    const sent = await layer.session(post('/session/email-code', { email: 'staff@example.test' }));
    const confirmed = await layer.session(
      post('/session/email-code/confirm', { code: '123456' }, valueOf(sent)),
    );
    expect(await confirmed.json()).toEqual({ outcome: 'signed_in' });
    const key = valueOf(confirmed);
    const state = await layer.session(
      new Request(`${ORIGIN}/session`, { headers: { cookie: `${COOKIE}=${key}` } }),
    );
    expect(await state.json()).toMatchObject({ state: 'signed_in' });
    const out = await layer.session(post('/session/sign-out', {}, key));
    expect(await out.json()).toEqual({ outcome: 'signed_out', revoked: true });
  });

  it('answers 503, never signed-in, while Redis is down', async () => {
    const kv = memoryKv();
    const layer = build(kv);
    const sent = await layer.session(post('/session/email-code', { email: 'staff@example.test' }));
    const key = valueOf(sent);
    kv.down = true;
    const response = await layer.session(
      post('/session/email-code/confirm', { code: '123456' }, key),
    );
    expect(response.status).toBe(503);
  });

  it('ends the provider session when Redis cannot take the new session, and answers 503', async () => {
    const revokeSpy = vi.spyOn(provider, 'revoke');
    const kv = memoryKv();
    const layer = build(kv);
    const sent = await layer.session(post('/session/email-code', { email: 'staff@example.test' }));
    const key = valueOf(sent);
    kv.writesDown = true;
    const response = await layer.session(
      post('/session/email-code/confirm', { code: '123456' }, key),
    );
    expect(response.status).toBe(503);
    expect(revokeSpy).toHaveBeenCalledOnce();
  });
});
