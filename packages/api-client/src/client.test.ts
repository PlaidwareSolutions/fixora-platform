import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApiClient } from './client.js';
import { runCommand } from './command.js';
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

  it('sends nothing when the caller has given up already, nor when it does while the credential is awaited', async () => {
    const given = { baseUrl: 'https://api.example.test', client: IDENTITY };
    const aborted = {
      ok: false,
      failure: { kind: 'aborted', correlationId: CORRELATION, notSent: true },
    };
    const caller = new AbortController();
    const input = { correlationId: CORRELATION, signal: caller.signal };
    const late = scripted([json(200, { data: {}, meta: META })]);
    const during = createApiClient({
      ...given,
      credential: () => {
        caller.abort();
        return Promise.resolve('abc');
      },
      fetch: late.fetch,
    });
    expect(await during.call('getCurrentUserContext', input)).toEqual(aborted);
    expect(late.seen).toHaveLength(0);

    const before = scripted([json(200, { data: {}, meta: META })]);
    const credential = vi.fn(() => 'abc');
    const client = createApiClient({ ...given, credential, fetch: before.fetch });
    expect(await client.call('getCurrentUserContext', input)).toEqual(aborted);
    expect(before.seen).toHaveLength(0);
    expect(credential).not.toHaveBeenCalled();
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

describe('the deadline and the caller’s signal cover the body', () => {
  const OK = JSON.stringify({ data: { registered: false }, meta: META });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  interface OpenBody {
    readonly fetch: typeof fetch;
    readonly seen: Seen[];
    /** Sends the rest of the first answer's body and ends it. */
    readonly finish: (rest: string) => void;
    /** Breaks the first answer's connection in the middle of its body. */
    readonly drop: () => void;
  }

  /**
   * Answers whose headers and first bytes are there at once while the body stays open. `follows`: the
   * body errors with the request's signal, as a browser's does; otherwise it ignores it.
   */
  function openBody(first: string, status = 200, follows = true): OpenBody {
    const seen: Seen[] = [];
    const bodies: ReadableStreamDefaultController<Uint8Array>[] = [];
    const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
    const fetchFn = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push({ url: url instanceof Request ? url.url : String(url), init: init ?? {} });
      const stream = new ReadableStream<Uint8Array>({
        start(body) {
          bodies.push(body);
          body.enqueue(encode(first));
          if (follows) {
            init?.signal?.addEventListener('abort', () => {
              body.error(new DOMException('aborted', 'AbortError'));
            });
          }
        },
      });
      return Promise.resolve(new Response(stream, { status }));
    };
    return {
      fetch: fetchFn,
      seen,
      finish: (rest) => {
        bodies[0]?.enqueue(encode(rest));
        bodies[0]?.close();
      },
      drop: () => {
        bodies[0]?.error(new TypeError('terminated'));
      },
    };
  }

  function clientOf(fetchFn: typeof fetch): ReturnType<typeof createApiClient> {
    return createApiClient({
      baseUrl: 'https://api.example.test',
      client: IDENTITY,
      credential: () => 'abc',
      fetch: fetchFn,
    });
  }

  /** The result once it is there, without waiting for one that never comes. */
  function watch<T>(work: Promise<T>): { readonly result: () => T | undefined } {
    const box: { value?: T } = {};
    void work.then((value) => {
      box.value = value;
    });
    return { result: () => box.value };
  }

  it.each([
    ['follows the signal', true],
    ['ignores the signal', false],
  ])('ends a stalled body that %s as missing headers end: timeout', async (_name, follows) => {
    const body = openBody('{"data":', 200, follows);
    const call = watch(
      clientOf(body.fetch).call('getCurrentUserContext', { correlationId: CORRELATION }),
    );
    await vi.advanceTimersByTimeAsync(14_999);
    expect(call.result()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    // exactly the failure of missing headers: no status, nothing of the answer that did come
    expect(call.result()).toEqual({
      ok: false,
      failure: { kind: 'timeout', correlationId: CORRELATION },
    });
    expect(body.seen[0]?.init.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is one deadline for headers and body, not one for each', async () => {
    const body = openBody('{"data":');
    const late: typeof fetch = async (url, init) => {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      return body.fetch(url, init);
    };
    const call = watch(clientOf(late).call('getCurrentUserContext', {}));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(call.result()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(call.result()).toMatchObject({ ok: false, failure: { kind: 'timeout' } });
  });

  it('does not repeat a write whose body stalled, and never calls it refused', async () => {
    // a refusal's status without its body is no answer either
    for (const status of [200, 409]) {
      const body = openBody('{', status);
      const call = watch(
        clientOf(body.fetch).call('readEquipmentLabel', {
          params: { propertyId: KEY },
          body: { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: 'AAAA' },
          idempotencyKey: KEY,
          correlationId: CORRELATION,
        }),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      expect(call.result()).toEqual({
        ok: false,
        failure: { kind: 'timeout', correlationId: CORRELATION, singleAttempt: true },
      });
      expect(body.seen).toHaveLength(1);
    }
  });

  it('is to the runner what missing headers are: the same key on every attempt, handed back at the end', async () => {
    const body = openBody('{');
    const client = clientOf(body.fetch);
    const intent = { idempotencyKey: KEY, correlationId: CORRELATION };
    const run = watch(
      runCommand(
        (next) =>
          client.call('completeWork', {
            params: { workOrderId: KEY },
            body: { expected_version: 1 },
            idempotencyKey: next.idempotencyKey,
            correlationId: next.correlationId,
          }),
        { intent },
      ),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run.result()).toMatchObject({ ok: false, state: 'timeout', intent });
    expect(
      body.seen.map(({ init }) => (init.headers as Record<string, string>)['idempotency-key']),
    ).toEqual([KEY, KEY, KEY]);
  });

  it('takes a body that ends just in time, and clears its timer', async () => {
    const body = openBody(OK.slice(0, 10));
    const call = watch(clientOf(body.fetch).call('getCurrentUserContext', {}));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(vi.getTimerCount()).toBe(1);
    body.finish(OK.slice(10));
    await vi.advanceTimersByTimeAsync(0);
    expect(call.result()).toMatchObject({ ok: true, status: 200, data: { registered: false } });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(body.seen[0]?.init.signal?.aborted).toBe(false);
  });

  it.each([
    ['follows the signal', true],
    ['ignores the signal', false],
  ])('ends as aborted when the caller gives up during a body that %s', async (_name, follows) => {
    const body = openBody('{"data":', 200, follows);
    const caller = new AbortController();
    const call = watch(
      clientOf(body.fetch).call('getCurrentUserContext', {
        correlationId: CORRELATION,
        signal: caller.signal,
      }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(call.result()).toBeUndefined();
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(call.result()).toEqual({
      ok: false,
      failure: { kind: 'aborted', correlationId: CORRELATION },
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a whole but unreadable body malformed, with its status', async () => {
    const body = openBody('<html>', 502);
    const call = watch(
      clientOf(body.fetch).call('getCurrentUserContext', { correlationId: CORRELATION }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    body.finish('</html>');
    await vi.advanceTimersByTimeAsync(0);
    expect(call.result()).toEqual({
      ok: false,
      failure: { kind: 'malformed', status: 502, correlationId: CORRELATION },
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends a body that breaks off as a lost connection, whatever its status said', async () => {
    for (const status of [200, 409]) {
      const body = openBody('{"data":', status);
      const call = watch(
        clientOf(body.fetch).call('completeWork', {
          params: { workOrderId: KEY },
          body: { expected_version: 1 },
          idempotencyKey: KEY,
          correlationId: CORRELATION,
        }),
      );
      await vi.advanceTimersByTimeAsync(1_000);
      body.drop();
      await vi.advanceTimersByTimeAsync(0);
      expect(call.result()).toEqual({
        ok: false,
        failure: { kind: 'network', correlationId: CORRELATION },
      });
      expect(vi.getTimerCount()).toBe(0);
      expect(body.seen).toHaveLength(1);
    }
  });

  it('leaves no timer and no listener on the caller’s signal, however the call ends', async () => {
    const answers: (Response | Error)[] = [
      new Response(OK, { status: 200 }),
      new Response('<html>', { status: 502 }),
      new Error('the connection dropped'),
    ];
    for (const answer of answers) {
      const { fetch: fetchFn } = scripted([answer]);
      const caller = new AbortController();
      const added = vi.spyOn(caller.signal, 'addEventListener');
      const removed = vi.spyOn(caller.signal, 'removeEventListener');
      await clientOf(fetchFn).call('getCurrentUserContext', { signal: caller.signal });
      expect(vi.getTimerCount()).toBe(0);
      expect(added).toHaveBeenCalledTimes(1);
      expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0]?.[1]);
    }
  });
});
