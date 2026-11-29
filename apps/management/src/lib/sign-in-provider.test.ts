import { describe, expect, it, vi } from 'vitest';

import type { ClientSettings } from './settings';
import { STAFF_OFFERED_METHODS, createSignInProvider } from './sign-in-provider';

const CLIENT = { app: 'management-web', version: 't', buildId: 't' };

function settings(overrides: Partial<ClientSettings>): ClientSettings {
  return {
    appEnv: 'staging',
    configured: true,
    apiBaseUrl: 'https://manage.example.test',
    sameOriginApi: true,
    authProvider: 'stytch',
    client: CLIENT,
    ...overrides,
  };
}

function ownOrigin() {
  const urls: string[] = [];
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    urls.push(`${init?.method ?? 'GET'} ${url}`);
    const body =
      url === '/session/email-code'
        ? { outcome: 'code_sent' }
        : url === '/session/email-code/confirm'
          ? { outcome: 'signed_in' }
          : { state: 'signed_in', person: 'p'.repeat(43) };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
  return { urls, fetch: fetch as unknown as typeof globalThis.fetch };
}

describe('createSignInProvider (AC-09; FIX-SEC-005 D11, D12)', () => {
  it('offers the email code only, and no OAuth', () => {
    const provider = createSignInProvider(settings({}), undefined, { fetch: ownOrigin().fetch });
    expect(STAFF_OFFERED_METHODS).toEqual(['email_code']);
    expect(provider.methods).toEqual(['email_code']);
    expect(provider.oauthProviders).toEqual([]);
    expect(provider.secondFactor).toBeDefined();
  });

  it('with the identity provider the browser talks only to its own /session routes and holds no credential', async () => {
    const { urls, fetch } = ownOrigin();
    const provider = createSignInProvider(settings({}), undefined, { fetch });
    await provider.signIn({ method: 'email_code', step: 'send', email: 'staff@example.test' });
    expect(
      await provider.signIn({ method: 'email_code', step: 'confirm', code: '123456' }),
    ).toEqual({
      kind: 'signed_in',
    });
    expect(urls).toEqual([
      'POST /session/email-code',
      'POST /session/email-code/confirm',
      'GET /session',
    ]);
    expect(await provider.credential()).toBeUndefined();
    expect(provider.contentSecurityOrigins).toEqual({ connect: [], frame: [], script: [] });
  });

  it('the identity provider without its own-origin settings is not composed', () => {
    expect(createSignInProvider(settings({ sameOriginApi: false }), undefined).name).toBe('none');
  });

  it('offers nothing and is always signed out when sign-in is not configured', async () => {
    const provider = createSignInProvider(
      settings({ authProvider: 'none', configured: false }),
      undefined,
    );
    expect(provider.methods).toEqual([]);
    expect(await provider.restore()).toBe('signed_out');
    expect(await provider.credential()).toBeUndefined();
    expect(await provider.signIn({ method: 'fixture', token: 'x' })).toEqual({
      kind: 'failed',
      reason: 'not_supported',
    });
  });

  it('never composes the test provider outside development', () => {
    for (const appEnv of ['staging', 'production'] as const) {
      const provider = createSignInProvider(
        settings({ appEnv, authProvider: 'fixture', sameOriginApi: false }),
        undefined,
      );
      expect(provider.name).toBe('none');
      expect(provider.methods).toEqual([]);
    }
    const dev = createSignInProvider(
      settings({ appEnv: 'development', authProvider: 'fixture', sameOriginApi: false }),
      undefined,
    );
    expect(dev.methods).toContain('fixture');
  });
});
