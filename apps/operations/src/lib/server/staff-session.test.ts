import { describe, expect, it, vi } from 'vitest';

import { FORWARDED_OPERATION_IDS, FORWARDED_OPERATIONS } from './forwarded-operations';
import { OPERATIONS_SESSION_COOKIE, createOperationsStaffSessionLayer } from './staff-session';

const ORIGIN = 'http://127.0.0.1:5600';
const API = 'http://127.0.0.1:5601';
const PROVIDER = 'http://127.0.0.1:5602';
const SECRET = 'fixture-stytch-secret-0000';

const ENV = {
  NODE_ENV: 'test',
  APP_ENV: 'development',
  SERVICE_NAME: 'operations-web',
  SERVICE_VERSION: 'test',
  PUBLIC_APP_ENV: 'development',
  PUBLIC_AUTH_PROVIDER: 'stytch',
  PUBLIC_API_BASE_URL: API,
  STAFF_APP_ORIGIN: ORIGIN,
  STYTCH_PROJECT_ID: 'fixture-project-0000',
  STYTCH_SECRET: SECRET,
  STYTCH_ENV: 'test',
  STAFF_PROVIDER_API_ORIGIN: PROVIDER,
} as const;

function recordingFetch() {
  const urls: string[] = [];
  const fetch = vi.fn((url: string) => {
    urls.push(url);
    const body = url.endsWith('/v1/otps/email/send')
      ? { email_id: 'email-test-1' }
      : { data: { registered: false }, meta: {} };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
  return { urls, fetch: fetch as unknown as typeof globalThis.fetch };
}

describe('the operations backend-for-frontend composition (FIX-SEC-005 D2, D7, D12)', () => {
  it('is absent without the identity provider, and with the development fixture', () => {
    expect(
      createOperationsStaffSessionLayer({ ...ENV, PUBLIC_AUTH_PROVIDER: 'none' }),
    ).toBeUndefined();
    expect(
      createOperationsStaffSessionLayer({ ...ENV, PUBLIC_AUTH_PROVIDER: 'fixture' }),
    ).toBeUndefined();
  });

  it('refuses to start without a server key, naming the key and never a value', () => {
    for (const key of [
      'STYTCH_PROJECT_ID',
      'STYTCH_SECRET',
      'STYTCH_ENV',
      'STAFF_APP_ORIGIN',
    ] as const) {
      let thrown: unknown;
      try {
        createOperationsStaffSessionLayer({ ...ENV, [key]: undefined });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, key).toBeInstanceOf(Error);
      expect(String(thrown)).toContain(key);
      expect(String(thrown)).not.toContain(SECRET);
    }
  });

  it('replaces the provider host only on a local development process, never a deployed one (M10, MINOR-1)', () => {
    const staging = {
      ...ENV,
      APP_ENV: 'staging',
      PUBLIC_APP_ENV: 'staging',
      PUBLIC_API_BASE_URL: 'https://api.example.test',
      STAFF_APP_ORIGIN: 'https://ops.example.test',
    } as const;
    const cases = [
      { name: 'development, local', env: ENV, refused: false },
      {
        name: 'development, deployed',
        env: { ...ENV, RAILWAY_ENVIRONMENT_ID: 'env-1' },
        refused: true,
      },
      {
        name: 'development, deployed (commit marker)',
        env: { ...ENV, RAILWAY_GIT_COMMIT_SHA: 'abc' },
        refused: true,
      },
      { name: 'staging, local', env: staging, refused: true },
      { name: 'staging, deployed', env: { ...staging, RAILWAY_PROJECT_ID: 'p-1' }, refused: true },
    ];
    for (const { name, env, refused } of cases) {
      const run = () => createOperationsStaffSessionLayer(env);
      if (refused) expect(run, name).toThrow(/STAFF_PROVIDER_API_ORIGIN is refused/);
      else expect(run, name).not.toThrow();
    }
    // an empty marker is not a marker; without the key a deployed Development service starts
    expect(() =>
      createOperationsStaffSessionLayer({ ...ENV, RAILWAY_SERVICE_ID: '' }),
    ).not.toThrow();
    expect(() =>
      createOperationsStaffSessionLayer({
        ...ENV,
        RAILWAY_ENVIRONMENT_ID: 'env-1',
        STAFF_PROVIDER_API_ORIGIN: undefined,
      }),
    ).not.toThrow();
    // the loopback-only restriction of the adapter still holds locally
    expect(() =>
      createOperationsStaffSessionLayer({
        ...ENV,
        STAFF_PROVIDER_API_ORIGIN: 'https://evil.example',
      }),
    ).toThrow(TypeError);
  });

  it('wires the provider, the cookie, the origin check and the API origin as configured', async () => {
    const { urls, fetch } = recordingFetch();
    const layer = createOperationsStaffSessionLayer(ENV, fetch);
    expect(layer).toBeDefined();
    const sent = await layer?.session(
      new Request(`${ORIGIN}/session/email-code`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'staff@example.test' }),
      }),
    );
    expect(sent?.headers.get('set-cookie')).toMatch(
      new RegExp(`^${OPERATIONS_SESSION_COOKIE}=[A-Za-z0-9_-]{43}; Path=/;`),
    );
    expect(urls).toEqual([`${PROVIDER}/v1/otps/email/send`]);
    const foreign = await layer?.session(
      new Request(`${ORIGIN}/session/sign-out`, {
        method: 'POST',
        headers: { origin: 'http://127.0.0.1:5609', 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    expect(foreign?.status).toBe(403);
    await layer?.forward(new Request(`${ORIGIN}/api/v1/me`));
    expect(urls.at(-1)).toBe(`${API}/api/v1/me`);
  });

  it('forwards the nine operations of this app, each with its contract method and path', () => {
    expect(FORWARDED_OPERATIONS).toHaveLength(FORWARDED_OPERATION_IDS.length);
    expect(FORWARDED_OPERATIONS).toContainEqual({ method: 'GET', path: '/api/v1/me' });
    for (const operation of FORWARDED_OPERATIONS) expect(operation.path).toMatch(/^\/api\/v1\//);
  });
});

describe('the one-time invitation link on the server side (FIX-OPSW-007 Part 2, P2-4)', () => {
  const TOKEN = 'FIXTURE-SECRET-'.padEnd(43, 'x');
  const LINK = `/organization-invitations/accept#token=${TOKEN}`;
  const PATH = '/api/v1/organizations/00000601-0000-4000-8000-000000000000/invitations';
  const invite = () =>
    new Request(`${ORIGIN}${PATH}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', 'idempotency-key': 'k-1' },
      body: JSON.stringify({ role_keys: ['contractor_admin'] }),
    });

  /** Everything this process writes while `run` runs. */
  async function written(run: () => Promise<void>): Promise<string> {
    const lines: unknown[] = [];
    const keep = (...args: unknown[]): boolean => {
      lines.push(...args.map((a) => (a instanceof Error ? `${a.message} ${a.stack ?? ''}` : a)));
      return true;
    };
    const spies = [
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
        vi.spyOn(console, method).mockImplementation(keep),
      ),
      vi.spyOn(process.stdout, 'write').mockImplementation(keep),
      vi.spyOn(process.stderr, 'write').mockImplementation(keep),
    ];
    try {
      await run();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    return lines.map(String).join('\n');
  }

  it('is passed on once, marked no-store whatever the API said, kept nowhere and written nowhere', async () => {
    let calls = 0;
    const layer = createOperationsStaffSessionLayer(ENV, () => {
      calls += 1;
      const first = calls === 1 ? { acceptance_link: LINK } : {};
      return Promise.resolve(
        new Response(JSON.stringify({ data: { status: 'PENDING', ...first }, meta: {} }), {
          status: 201,
          headers: {
            'content-type': 'application/json',
            'cache-control': 'public, max-age=3600',
            etag: '"1"',
          },
        }),
      );
    });
    const log = await written(async () => {
      const answer = await layer?.forward(invite());
      expect(answer?.status).toBe(201);
      expect(answer?.headers.get('cache-control')).toBe('no-store');
      expect(answer?.headers.get('etag')).toBeNull();
      expect(JSON.stringify([...(answer?.headers ?? [])])).not.toContain(TOKEN);
      expect(await answer?.text()).toContain(TOKEN);
      // the same request again asks the API again; nothing here answers for it
      const again = await layer?.forward(invite());
      expect(calls).toBe(2);
      expect(await again?.text()).not.toContain(TOKEN);
    });
    expect(log).not.toContain(TOKEN);
  });

  it('is in no error answer and no line when the call breaks around it', async () => {
    const broken: [string, () => Promise<Response>][] = [
      ['the call fails', () => Promise.reject(new Error(`socket closed after ${LINK}`))],
      [
        'the answer stops half way',
        () => {
          let sent = false;
          return Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                pull(controller) {
                  if (sent) controller.error(new Error(`cut at ${LINK}`));
                  else controller.enqueue(new TextEncoder().encode(`{"data":"${LINK}`));
                  sent = true;
                },
              }),
              { status: 201, headers: { 'content-type': 'application/json' } },
            ),
          );
        },
      ],
      [
        'the answer is too large',
        () =>
          Promise.resolve(
            new Response(LINK.padEnd(2 * 1024 * 1024, 'x'), {
              status: 201,
              headers: { 'content-type': 'application/json' },
            }),
          ),
      ],
    ];
    for (const [name, respond] of broken) {
      const layer = createOperationsStaffSessionLayer(ENV, respond);
      const log = await written(async () => {
        const answer = await layer?.forward(invite());
        expect(answer?.status, name).toBe(503);
        expect(answer?.headers.get('cache-control'), name).toBe('no-store');
        expect(await answer?.text(), name).not.toContain(TOKEN);
      });
      expect(log, name).not.toContain(TOKEN);
    }
  });
});
