import { describe, expect, test, vi } from 'vitest';

import {
  assertProviderOverrideAllowed,
  createStaffAppLayer,
  heldStaffAppLayer,
  loadStaffAppKeys,
  runsOnHostingPlatform,
  staffAppLayerUnavailable,
  staffAppServerSettings,
  withStaffAppLayer,
} from './staff-app.js';

const SECRET = 'fixture-stytch-secret-0000';
const LOCAL = {
  NODE_ENV: 'test',
  APP_ENV: 'development',
  SERVICE_NAME: 'x-web',
  SERVICE_VERSION: 't',
  STYTCH_PROJECT_ID: 'fixture-project-0000',
  STYTCH_SECRET: SECRET,
  STYTCH_ENV: 'test',
} as const;
const PROVIDER = 'http://127.0.0.1:5602';

function settings(source: Record<string, string | undefined> = LOCAL, override?: string) {
  return staffAppServerSettings({
    source,
    appEnv: (source.APP_ENV ?? 'development') as 'development',
    origin: 'http://127.0.0.1:5600',
    apiOrigin: 'http://127.0.0.1:5601/ignored',
    providerApiOrigin: override,
  });
}

describe('the shared staff-app composition (FIX-SEC-005 Part 2, P2-D1)', () => {
  test('the provider-host override: only a local development process, never a deployed service of any environment', () => {
    const cases: [
      string,
      Record<string, string | undefined>,
      'development' | 'staging' | 'production',
      boolean,
    ][] = [
      ['development, local', LOCAL, 'development', true],
      ['development, deployed', { ...LOCAL, RAILWAY_ENVIRONMENT_ID: 'e' }, 'development', false],
      [
        'development, deployed (commit)',
        { ...LOCAL, RAILWAY_GIT_COMMIT_SHA: 'abc' },
        'development',
        false,
      ],
      ['staging, local', LOCAL, 'staging', false],
      ['staging, deployed', { ...LOCAL, RAILWAY_PROJECT_ID: 'p' }, 'staging', false],
      ['production, local', LOCAL, 'production', false],
      ['production, deployed', { ...LOCAL, RAILWAY_SERVICE_ID: 's' }, 'production', false],
    ];
    for (const [name, source, appEnv, allowed] of cases) {
      const run = () => {
        assertProviderOverrideAllowed(source, appEnv, PROVIDER);
      };
      if (allowed) expect(run, name).not.toThrow();
      else expect(run, name).toThrow(/STAFF_PROVIDER_API_ORIGIN is refused/);
      // without the key every environment starts
      expect(() => {
        assertProviderOverrideAllowed(source, appEnv, undefined);
      }, name).not.toThrow();
    }
    expect(runsOnHostingPlatform({ RAILWAY_SERVICE_ID: '' })).toBe(false);
    expect(() => settings({ ...LOCAL, RAILWAY_ENVIRONMENT_ID: 'e' }, PROVIDER)).toThrow(
      /STAFF_PROVIDER_API_ORIGIN is refused/,
    );
  });

  test('the adapter still accepts the override only as http on loopback', () => {
    expect(() =>
      createStaffAppLayer({
        appName: 'operations-web',
        settings: settings(LOCAL, 'https://evil.example'),
        cookieName: '__Host-fixora-x',
        operations: [],
      }),
    ).toThrow(TypeError);
  });

  test('the three provider keys are required together, named by key and never by value', () => {
    for (const key of ['STYTCH_PROJECT_ID', 'STYTCH_SECRET', 'STYTCH_ENV'] as const) {
      let thrown: unknown;
      try {
        settings({ ...LOCAL, [key]: undefined });
      } catch (error) {
        thrown = error;
      }
      expect(String(thrown), key).toContain(key);
      expect(String(thrown)).not.toContain(SECRET);
    }
    expect(settings().apiOrigin).toBe('http://127.0.0.1:5601');
  });

  test('loads the two keys of the section', () => {
    expect(loadStaffAppKeys({ ...LOCAL, STAFF_APP_ORIGIN: 'http://127.0.0.1:5600' })).toEqual({
      STAFF_APP_ORIGIN: 'http://127.0.0.1:5600',
    });
  });

  test('one layer per application per process; a failed build is retried', () => {
    const build = vi.fn(() =>
      createStaffAppLayer({
        appName: 'operations-web',
        settings: settings(),
        cookieName: '__Host-fixora-a',
        operations: [],
      }),
    );
    const first = heldStaffAppLayer('test-app-a', build);
    expect(heldStaffAppLayer('test-app-a', build)).toBe(first);
    expect(build).toHaveBeenCalledOnce();
    const other = heldStaffAppLayer('test-app-b', () =>
      createStaffAppLayer({
        appName: 'operations-web',
        settings: settings(),
        cookieName: '__Host-fixora-b',
        operations: [],
      }),
    );
    expect(other).not.toBe(first);
    let calls = 0;
    const failing = () => {
      calls += 1;
      throw new Error('misconfigured');
    };
    expect(() => heldStaffAppLayer('test-app-c', failing)).toThrow();
    expect(() => heldStaffAppLayer('test-app-c', failing)).toThrow();
    expect(calls).toBe(2);
    expect(() => heldStaffAppLayer('Bad Name', build)).toThrow(TypeError);
  });

  test('an absent or misconfigured layer answers without detail, never cached', async () => {
    const absent = await withStaffAppLayer(
      () => undefined,
      () => Promise.resolve(new Response('x')),
    );
    expect(absent.status).toBe(404);
    const broken = await withStaffAppLayer(
      () => {
        throw new Error(`secret ${SECRET}`);
      },
      () => Promise.resolve(new Response('x')),
    );
    expect(broken.status).toBe(503);
    expect(await broken.text()).toBe('{"status":"misconfigured"}');
    expect(staffAppLayerUnavailable(false).headers.get('cache-control')).toBe('no-store');
  });

  test('the layer it composes uses the given cookie, origin and operations', async () => {
    const urls: string[] = [];
    const fetchStub = vi.fn((url: string) => {
      urls.push(url);
      return Promise.resolve(new Response(JSON.stringify({ email_id: 'e' }), { status: 200 }));
    });
    const layer = createStaffAppLayer({
      appName: 'operations-web',
      settings: settings(LOCAL, PROVIDER),
      cookieName: '__Host-fixora-mgmt',
      operations: [{ method: 'GET', path: '/api/v1/me' }],
      fetch: fetchStub as unknown as typeof fetch,
    });
    const sent = await layer.session(
      new Request('http://127.0.0.1:5600/session/email-code', {
        method: 'POST',
        headers: { origin: 'http://127.0.0.1:5600', 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'staff@example.test' }),
      }),
    );
    expect(sent.headers.get('set-cookie')).toMatch(/^__Host-fixora-mgmt=[A-Za-z0-9_-]{43}; /);
    expect(urls).toEqual([`${PROVIDER}/v1/otps/email/send`]);
    await layer.forward(new Request('http://127.0.0.1:5600/api/v1/me'));
    expect(urls.at(-1)).toBe('http://127.0.0.1:5601/api/v1/me');
    expect(
      (await layer.forward(new Request('http://127.0.0.1:5600/api/v1/manage/policies'))).status,
    ).toBe(404);
  });

  test('a provider failure reaches the process log, named after the application (G-PROD-006-4)', async () => {
    const written: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    try {
      const layer = createStaffAppLayer({
        appName: 'operations-web',
        settings: settings(LOCAL, PROVIDER),
        cookieName: '__Host-fixora-mgmt',
        operations: [],
        fetch: () => Promise.resolve(new Response('', { status: 503 })),
      });
      await layer.session(
        new Request('http://127.0.0.1:5600/session/email-code', {
          method: 'POST',
          headers: { origin: 'http://127.0.0.1:5600', 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'staff@example.test' }),
        }),
      );
    } finally {
      stdout.mockRestore();
    }
    const lines = written
      .join('')
      .split('\n')
      .filter((line) => line.includes('authentication provider call failed'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      level: 'warn',
      service_name: 'operations-web',
      operation: 'email_code_send',
      outcome: 'provider_error',
      http_status: 503,
    });
    expect(lines[0]).not.toContain('staff@example.test');
  });

  test('another session at the authenticator step: the earlier one is ended, and a failure of that is logged and stops nothing', async () => {
    const written: string[] = [];
    const revoked: unknown[] = [];
    const answer = (id: string) => ({
      user_id: 'user-test-1',
      session_token: `token-of-${id}`,
      session_jwt: 'aaa.bbb.ccc',
      session: { session_id: id, user_id: 'user-test-1', started_at: new Date().toISOString() },
    });
    const answers: Record<string, unknown> = {
      '/v1/otps/email/send': { email_id: 'email-test-1' },
      '/v1/otps/authenticate': answer('session-1'),
      '/v1/totps/authenticate': answer('session-2'),
    };
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const outcomes: unknown[] = [];
    try {
      const layer = createStaffAppLayer({
        appName: 'operations-web',
        settings: settings(LOCAL, PROVIDER),
        cookieName: '__Host-fixora-mgmt',
        operations: [],
        fetch: (input, init) => {
          const path = new URL(input).pathname;
          if (path === '/v1/sessions/revoke') {
            revoked.push(JSON.parse(init?.body as string));
            return Promise.resolve(new Response('', { status: 503 }));
          }
          return Promise.resolve(new Response(JSON.stringify(answers[path]), { status: 200 }));
        },
      });
      let cookie = '';
      for (const [path, body] of [
        ['/session/email-code', { email: 'staff@example.test' }],
        ['/session/email-code/confirm', { code: '123456' }],
        ['/session/second-factor/challenge', { code: '246810' }],
      ] as const) {
        const response = await layer.session(
          new Request(`http://127.0.0.1:5600${path}`, {
            method: 'POST',
            headers: {
              origin: 'http://127.0.0.1:5600',
              'content-type': 'application/json',
              cookie,
            },
            body: JSON.stringify(body),
          }),
        );
        cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
        outcomes.push(await response.json());
      }
    } finally {
      stdout.mockRestore();
    }
    expect(outcomes.at(-1)).toEqual({ outcome: 'verified' });
    expect(revoked).toEqual([{ session_token: 'token-of-session-1' }]);
    const lines = written
      .join('')
      .split('\n')
      .filter((line) => line.includes('authentication provider call failed'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      level: 'warn',
      operation: 'session_revoke',
      outcome: 'provider_error',
    });
    expect(written.join('')).not.toContain('token-of-');
  });
});

describe('sessions in Redis (FIX-SEC-005 Part 3c, ADR-0022)', () => {
  const URL_FIXTURE = 'redis://:fixture-password-0000@127.0.0.1:6390';

  test('without REDIS_URL the sessions live in the process; a blank value is no value', () => {
    expect(settings().redis).toBeUndefined();
    expect(settings({ ...LOCAL, REDIS_URL: '   ' }).redis).toBeUndefined();
  });

  test('with REDIS_URL the settings carry it, and a malformed one is refused naming the key only', () => {
    expect(settings({ ...LOCAL, REDIS_URL: URL_FIXTURE }).redis).toBeDefined();
    let message = '';
    try {
      settings({ ...LOCAL, REDIS_URL: 'http://fixture-password-0000@x' });
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(/REDIS_URL/);
    expect(message).not.toContain('fixture-password-0000');
  });

  test('the layer builds over Redis without connecting until a command runs', () => {
    const layer = createStaffAppLayer({
      appName: 'operations-web',
      settings: settings({ ...LOCAL, REDIS_URL: URL_FIXTURE }),
      cookieName: '__Host-fixora-r',
      operations: [],
    });
    expect(typeof layer.session).toBe('function');
  });
});
