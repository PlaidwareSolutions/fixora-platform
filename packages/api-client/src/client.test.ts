import { describe, expect, it } from 'vitest';

import { createApiClient } from './client.js';
import { isUuid } from './ids.js';

const IDENTITY = { app: 'homeowner-web', version: '1.2.3', buildId: 'build-1' };
const KEY = '11111111-1111-4111-8111-111111111111';
const CORRELATION = '22222222-2222-4222-8222-222222222222';

interface Seen {
  url: string;
  init: RequestInit;
}

function scripted(responses: (Response | Error)[]): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchFn = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    seen.push({
      url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      init: init ?? {},
    });
    const next = responses.shift();
    if (next === undefined) throw new Error('no scripted response');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { fetch: fetchFn, seen };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const META = { request_id: KEY, correlation_id: CORRELATION };

describe('createApiClient', () => {
  it('marks every failure of an operation the contract sends once, and of no other (FIX-DIAG-013)', async () => {
    const refusal = { error: { code: 'DIAGNOSIS_LABEL_CHECK_UNAVAILABLE' }, meta: META };
    const { fetch } = scripted([
      json(503, refusal),
      new Error('the connection dropped'),
      new Response('<html>', { status: 502 }),
      new Error('the connection dropped'),
    ]);
    const client = createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'tok.en.value',
      fetch,
    });
    for (const kind of ['api', 'network', 'malformed']) {
      const result = await client.call('readEquipmentLabel', {
        params: { propertyId: KEY },
        body: { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: 'AAAA' },
        idempotencyKey: KEY,
      });
      expect(result).toMatchObject({ ok: false, failure: { kind, singleAttempt: true } });
    }
    const other = await client.call('getCurrentUserContext', {});
    expect(other.ok ? undefined : other.failure.singleAttempt).toBeUndefined();
  });

  it('sends the request, correlation, client and bearer headers on every call (AC-02)', async () => {
    const { fetch, seen } = scripted([json(200, { data: { registered: false }, meta: META })]);
    const client = createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'tok.en.value',
      fetch,
    });
    const result = await client.call('getCurrentUserContext', { correlationId: CORRELATION });
    expect(result).toMatchObject({
      ok: true,
      status: 200,
      data: { registered: false },
      correlationId: CORRELATION,
    });
    const headers = seen[0]?.init.headers as Record<string, string>;
    expect(seen[0]?.url).toBe('https://api.example.test/api/v1/me');
    expect(isUuid(headers['x-request-id'])).toBe(true);
    expect(headers['x-correlation-id']).toBe(CORRELATION);
    expect(headers['x-fixora-client']).toBe('homeowner-web');
    expect(headers['x-fixora-client-version']).toBe('1.2.3');
    expect(headers['x-fixora-build-id']).toBe('build-1');
    expect(headers.authorization).toBe('Bearer tok.en.value');
    expect(seen[0]?.init.credentials).toBe('omit');
  });

  it('sends cookies only when asked, to its own origin, and still no bearer it was not given (FIX-SEC-005)', async () => {
    const { fetch, seen } = scripted([json(200, { data: { registered: false }, meta: META })]);
    const client = createApiClient({
      baseUrl: 'https://ops.example.test',
      client: IDENTITY,
      credential: () => undefined,
      credentials: 'same-origin',
      fetch,
    });
    await client.call('getCurrentUserContext', { correlationId: CORRELATION });
    expect(seen[0]?.url).toBe('https://ops.example.test/api/v1/me');
    expect(seen[0]?.init.credentials).toBe('same-origin');
    expect((seen[0]?.init.headers as Record<string, string>).authorization).toBeUndefined();
    expect(() =>
      createApiClient({
        baseUrl: 'https://ops.example.test',
        client: IDENTITY,
        credential: () => undefined,
        credentials: 'include' as 'omit',
      }),
    ).toThrow(TypeError);
  });

  it('generates a fresh correlation id when none is given and a new request id per call', async () => {
    const { fetch, seen } = scripted([
      json(200, { data: { registered: false }, meta: META }),
      json(200, { data: { registered: false }, meta: META }),
    ]);
    const client = createApiClient({
      baseUrl: 'http://localhost:4310',
      client: IDENTITY,
      credential: () => undefined,
      fetch,
    });
    await client.call('getCurrentUserContext', {});
    await client.call('getCurrentUserContext', {});
    const [a, b] = seen.map((entry) => entry.init.headers as Record<string, string>);
    expect(isUuid(a?.['x-correlation-id'])).toBe(true);
    expect(a?.['x-request-id']).not.toBe(b?.['x-request-id']);
    expect(a?.authorization).toBeUndefined();
  });

  it('requires and sends the Idempotency-Key of an idempotent operation, and reports a replay', async () => {
    const { fetch, seen } = scripted([
      json(
        201,
        { data: { household_id: KEY, household_role: 'owner', version: 1 }, meta: META },
        { 'idempotency-replayed': 'true' },
      ),
    ]);
    const client = createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'abc',
      fetch,
    });
    await expect(
      // @ts-expect-error the key is required by the generated table
      client.call('createHousehold', {}),
    ).rejects.toThrow(/idempotencyKey/);
    const result = await client.call('createHousehold', { idempotencyKey: KEY });
    expect(result.ok && result.replayed).toBe(true);
    expect((seen[0]?.init.headers as Record<string, string>)['idempotency-key']).toBe(KEY);
  });

  it('expands and encodes path parameters from the generated template', async () => {
    const { fetch, seen } = scripted([json(200, { data: {}, meta: META })]);
    const client = createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'abc',
      fetch,
    });
    await client.call('getHousehold', { params: { householdId: 'a/b' } });
    expect(seen[0]?.url).toBe('https://api.example.test/api/v1/households/a%2Fb');
  });

  it('encodes query parameters from the generated table', async () => {
    const { fetch, seen } = scripted([json(200, { data: {}, meta: META })]);
    const client = createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'abc',
      fetch,
    });
    await client.call('checkServiceability', { query: { postal_code: '77 1&' } });
    expect(seen[0]?.url).toBe('https://api.example.test/api/v1/serviceability?postal_code=77+1%26');
  });

  it('returns the error envelope as an api failure with Retry-After and never throws', async () => {
    const { fetch } = scripted([
      json(
        429,
        { error: { code: 'RATE_LIMITED', message: 'slow down', retryable: true }, meta: META },
        { 'retry-after': '3', 'x-request-id': KEY },
      ),
    ]);
    const client = createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'abc',
      fetch,
    });
    const result = await client.call('getCurrentUserContext', { correlationId: CORRELATION });
    expect(result).toEqual({
      ok: false,
      failure: {
        kind: 'api',
        status: 429,
        code: 'RATE_LIMITED',
        message: 'slow down',
        retryable: true,
        details: {},
        retryAfterMs: 3000,
        requestId: KEY,
        correlationId: CORRELATION,
      },
    });
  });

  it('maps a network error, a timeout and an unreadable body to their failure kinds', async () => {
    const network = scripted([new TypeError('fetch failed')]);
    const a = createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'abc',
      fetch: network.fetch,
    });
    expect(await a.call('getCurrentUserContext', {})).toMatchObject({
      ok: false,
      failure: { kind: 'network' },
    });

    const hanging = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      })) as typeof fetch;
    const b = createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'abc',
      fetch: hanging,
      timeoutMs: 5,
    });
    expect(await b.call('getCurrentUserContext', {})).toMatchObject({
      ok: false,
      failure: { kind: 'timeout' },
    });

    const garbage = scripted([new Response('<html>', { status: 502 })]);
    const c = createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'abc',
      fetch: garbage.fetch,
    });
    expect(await c.call('getCurrentUserContext', {})).toMatchObject({
      ok: false,
      failure: { kind: 'malformed', status: 502 },
    });
  });

  it('refuses a non-https base URL off loopback and a credential that is not a token', async () => {
    expect(() =>
      createApiClient({
        baseUrl: 'http://api.example.test',
        client: IDENTITY,
        credential: () => 'abc',
      }),
    ).toThrow(/https/);
    const { fetch } = scripted([]);
    const client = createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'bad token\n',
      fetch,
    });
    await expect(client.call('getCurrentUserContext', {})).rejects.toThrow(/bearer token/);
  });
});
