import { EventEmitter } from 'node:events';
import { type ServerResponse, createServer } from 'node:http';

import { definePermission } from '@fixora/platform-auth';
import {
  createFakeAuthenticationProvider,
  createFakeAuthorizer,
} from '@fixora/platform-auth/testing';
import { type MemorySink, createLogger, createMemorySink } from '@fixora/platform-observability';
import { createLocalStatusNotifier } from '@fixora/platform-realtime';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { createStubActorResolver } from '../test-support/access.js';
import { parseCorsOrigins } from './cors.js';
import { createRequestListener } from './pipeline.js';
import { type RouteInput, createRouter, defineRoute } from './router.js';
import { type ApiServer, createApiServer } from './server.js';
import { StreamRegistry, runStatusStream } from './stream.js';

/** Status streams end to end over `node:http` (FIX-API-006, decisions D2 to D6; AC-01). */
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const CONTEXT = {
  request_id: '00000000-0000-4000-8000-000000000001',
  correlation_id: '00000000-0000-4000-8000-000000000002',
};
const READ_WORK_ORDER = definePermission({
  key: 'test.work-order.read',
  owner: 'FIX-API-006',
  description: 'Watch a test work order',
});
/** The browser origin the stream harness allows (FIX-SEC-002, decision D9). */
const APP_ORIGIN = 'https://app.fixora.invalid';
const open: ApiServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close(500)));
});

const streamRoute = (notifier = createLocalStatusNotifier(), overrides: Partial<RouteInput> = {}) =>
  defineRoute({
    method: 'GET',
    path: '/api/v1/work-orders/:id/events',
    operationId: 'watchWorkOrder',
    auth: 'authenticated',
    stream: {
      permission: READ_WORK_ORDER,
      resource: (request) => ({ type: 'work_order', id: request.params.id ?? '' }),
      notifier,
    },
    ...overrides,
  });

async function start(settings = { heartbeatMs: 60, maxLifetimeMs: 2000, maxStreams: 5 }) {
  const sink: MemorySink = createMemorySink();
  const notifier = createLocalStatusNotifier();
  const server = createApiServer({
    router: createRouter([streamRoute(notifier)]),
    logger: createLogger({ identity, sink }),
    actorResolver: createStubActorResolver(),
    provider: createFakeAuthenticationProvider({
      credentials: { 'token-1': { subject: 'user-1' }, 'token-2': { subject: 'user-2' } },
    }),
    authorizer: createFakeAuthorizer({
      grants: [
        {
          provider: 'fake',
          subject: 'user-1',
          permission: 'test.work-order.read',
          resource: { type: 'work_order', id: 'wo-1' },
        },
      ],
    }),
    settings: {
      bodyLimitBytes: 1024,
      requestTimeoutMs: 1000,
      stream: settings,
      cors: parseCorsOrigins(APP_ORIGIN, 'development'),
    },
  });
  const address = await server.listen(0, '127.0.0.1');
  open.push(server);
  const base = `http://127.0.0.1:${String(address.port)}`;
  const lines = () => sink.records.filter((record) => record.message === 'api request');
  return { server, notifier, base, lines };
}

/** Opens a stream and reads it as text; `until` resolves once the text satisfies a predicate. */
async function connect(base: string, headers: Record<string, string> = {}, id = 'wo-1') {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/v1/work-orders/${id}/events`, {
    headers: { authorization: 'Bearer token-1', ...headers },
    signal: controller.signal,
  });
  let text = '';
  let done = false;
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  const pump = (async () => {
    if (reader === undefined) return;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value as Uint8Array, { stream: true });
      }
    } catch {
      // aborted by the test
    }
    done = true;
  })();
  const until = async (predicate: (t: string) => boolean, ms = 2000) => {
    const deadline = Date.now() + ms;
    while (!predicate(text)) {
      if (Date.now() > deadline)
        throw new Error(`stream text never matched: ${JSON.stringify(text)}`);
      await new Promise((r) => setTimeout(r, 10));
    }
    return text;
  };
  return {
    response,
    until,
    text: () => text,
    ended: () => done,
    close: async () => {
      controller.abort();
      await pump;
    },
    finished: () => pump,
  };
}

const waitFor = async (predicate: () => boolean, ms = 2000) => {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition never held');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('stream route declarations (D2)', () => {
  test('a stream is an authenticated GET under /api/v1 ending in /events, with a declared permission and no handle', () => {
    const route = streamRoute();
    expect(route.stream?.permission).toBe(READ_WORK_ORDER);
    const ok = (): Promise<{ status: 204 }> => Promise.resolve({ status: 204 });
    const refused: Partial<RouteInput>[] = [
      { method: 'POST' },
      { auth: 'anonymous' },
      { body: 'json' },
      { idempotency: 'required' },
      { path: '/api/v1/work-orders/:id' },
      { path: '/health/events' },
      { handle: ok },
      {
        stream: {
          permission: { key: 'not.declared', owner: 'x', description: 'x' },
          resource: () => ({ type: 'work_order', id: '1' }),
          notifier: createLocalStatusNotifier(),
        },
      },
      {
        stream: {
          permission: READ_WORK_ORDER,
          resource: () => ({ type: 'x', id: '1' }),
          notifier: {} as never,
        },
      },
    ];
    for (const overrides of refused)
      expect(
        () => streamRoute(undefined, overrides),
        JSON.stringify(Object.keys(overrides)),
      ).toThrow(TypeError);
    const forged = { ...route, auth: 'anonymous' };
    expect(() => createRouter([forged as never])).toThrow(TypeError);
  });

  test('a listener with a stream route needs the stream settings', () => {
    expect(() =>
      createRequestListener({
        router: createRouter([streamRoute()]),
        logger: createLogger({ identity, sink: createMemorySink() }),
        actorResolver: createStubActorResolver(),
        provider: createFakeAuthenticationProvider({ credentials: {} }),
        authorizer: createFakeAuthorizer({ grants: [] }),
        settings: { bodyLimitBytes: 1024, requestTimeoutMs: 1000 },
      }),
    ).toThrow(/settings\.stream/);
  });
});

describe('a stream of a platform-wide key (FIX-OPSW-014 D-1)', () => {
  test('scope is "resource" or "platform" when given', () => {
    const base = {
      permission: READ_WORK_ORDER,
      resource: () => ({ type: 'work_order', id: '1' }),
      notifier: createLocalStatusNotifier(),
    };
    expect(streamRoute(undefined, { stream: base }).stream?.scope).toBeUndefined();
    expect(streamRoute(undefined, { stream: { ...base, scope: 'platform' } }).stream?.scope).toBe(
      'platform',
    );
    expect(() => streamRoute(undefined, { stream: { ...base, scope: 'all' as never } })).toThrow(
      TypeError,
    );
  });

  test('the key is decided on no resource, the stream still hears only its own record', async () => {
    const asked: unknown[] = [];
    const notifier = createLocalStatusNotifier();
    const server = createApiServer({
      router: createRouter([
        streamRoute(notifier, {
          stream: {
            permission: READ_WORK_ORDER,
            scope: 'platform',
            resource: (request) => ({ type: 'work_order', id: request.params.id ?? '' }),
            notifier,
          },
        }),
      ]),
      logger: createLogger({ identity, sink: createMemorySink() }),
      actorResolver: createStubActorResolver(),
      provider: createFakeAuthenticationProvider({
        credentials: { 'token-1': { subject: 'user-1' }, 'token-2': { subject: 'user-2' } },
      }),
      authorizer: {
        name: 'platform-only',
        decide: (request) => {
          asked.push(request.resource);
          const allowed =
            request.resource === undefined && request.principal.identity.subject === 'user-1';
          return Promise.resolve({ kind: allowed ? 'allow' : 'deny' });
        },
      },
      settings: {
        bodyLimitBytes: 1024,
        requestTimeoutMs: 1000,
        stream: { heartbeatMs: 60, maxLifetimeMs: 2000, maxStreams: 5 },
      },
    });
    open.push(server);
    const base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
    const denied = await fetch(`${base}/api/v1/work-orders/wo-1/events`, {
      headers: { authorization: 'Bearer token-2' },
    });
    expect(denied.status).toBe(403);
    const stream = await connect(base);
    expect(stream.response.status).toBe(200);
    await stream.until((text) => text.includes('event: sync'));
    expect(asked).toEqual([undefined, undefined]);
    notifier.publish({ resource: { type: 'work_order', id: 'wo-2' } });
    notifier.publish({ resource: { type: 'work_order', id: 'wo-1' }, version: 3 });
    const text = await stream.until((value) => value.includes('event: changed'));
    expect(text).toContain('"id":"wo-1"},"version":3');
    expect(text).not.toContain('wo-2');
    await stream.close();
  });
});

describe('opening a stream (D3)', () => {
  test('no credential, no grant, another resource, or HEAD: the standard error envelope and nothing subscribed', async () => {
    const h = await start();
    const anonymous = await fetch(`${h.base}/api/v1/work-orders/wo-1/events`);
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });
    for (const [token, id] of [
      ['token-2', 'wo-1'],
      ['token-1', 'wo-2'],
    ] as const) {
      const denied = await fetch(`${h.base}/api/v1/work-orders/${id}/events`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ error: { code: 'AUTH_FORBIDDEN' } });
    }
    const head = await fetch(`${h.base}/api/v1/work-orders/wo-1/events`, {
      method: 'HEAD',
      headers: { authorization: 'Bearer token-1' },
    });
    expect(head.status).toBe(400);
    expect(h.notifier.subscribers()).toBe(0);
  });

  test('a stream still being authorised when shutdown begins is refused, never opened', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let deciding: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      deciding = resolve;
    });
    const inner = createFakeAuthorizer({
      grants: [
        {
          provider: 'fake',
          subject: 'user-1',
          permission: 'test.work-order.read',
          resource: { type: 'work_order', id: 'wo-1' },
        },
      ],
    });
    const notifier = createLocalStatusNotifier();
    const listener = createRequestListener({
      router: createRouter([streamRoute(notifier)]),
      logger: createLogger({ identity, sink: createMemorySink() }),
      actorResolver: createStubActorResolver(),
      provider: createFakeAuthenticationProvider({
        credentials: { 'token-1': { subject: 'user-1' } },
      }),
      authorizer: {
        name: 'slow',
        decide: async (request) => {
          deciding();
          await gate;
          return inner.decide(request);
        },
      },
      settings: {
        bodyLimitBytes: 1024,
        requestTimeoutMs: 2000,
        stream: { heartbeatMs: 50, maxLifetimeMs: 5000, maxStreams: 5 },
      },
    });
    const server = createServer(listener);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as { port: number }).port;
    const pending = fetch(`http://127.0.0.1:${String(port)}/api/v1/work-orders/wo-1/events`, {
      headers: { authorization: 'Bearer token-1' },
    });
    await started;
    listener.closeStreams(); // shutdown begins while the stream is being authorised
    release();
    const response = await pending;
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'API_STREAM_CAPACITY' } });
    expect(notifier.subscribers()).toBe(0);
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  });

  test('a process at its stream cap answers API_STREAM_CAPACITY, retryable', async () => {
    const h = await start({ heartbeatMs: 60, maxLifetimeMs: 5000, maxStreams: 1 });
    const first = await connect(h.base);
    await first.until((t) => t.includes('event: sync'));
    const second = await fetch(`${h.base}/api/v1/work-orders/wo-1/events`, {
      headers: { authorization: 'Bearer token-1' },
    });
    expect(second.status).toBe(503);
    expect(await second.json()).toMatchObject({
      error: { code: 'API_STREAM_CAPACITY', retryable: true },
    });
    await first.close();
  });
});

describe('an open stream (D4 to D6, AC-01)', () => {
  test('sync first, then changed for its own resource only, heartbeats, never state', async () => {
    const h = await start();
    const stream = await connect(h.base);
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(stream.response.headers.get('cache-control')).toBe('no-store');
    expect(stream.response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    const first = await stream.until((t) => t.includes('\n\n'));
    expect(
      first.startsWith('event: sync\ndata: {"resource":{"type":"work_order","id":"wo-1"}}\n\n'),
    ).toBe(true);
    h.notifier.publish({ resource: { type: 'work_order', id: 'wo-2' }, version: 9 });
    h.notifier.publish({ resource: { type: 'work_order', id: 'wo-1' }, version: 3 });
    const text = await stream.until(
      (t) => t.includes('event: changed') && t.includes(': keep-alive'),
    );
    expect(text).toContain(
      'event: changed\ndata: {"resource":{"type":"work_order","id":"wo-1"},"version":3}\n\n',
    );
    expect(text).not.toContain('wo-2');
    expect(text).not.toMatch(/^id:/m); // no event ids: nothing to replay
    await stream.close();
    await waitFor(() => h.notifier.subscribers() === 0);
    await waitFor(() => h.lines().length === 1);
    expect(h.lines()[0]).toMatchObject({
      status: 200,
      stream: 'client-closed',
      operation_id: 'watchWorkOrder',
    });
    expect(h.lines()[0]?.client_disconnected).toBeUndefined();
  });

  test('a stream opened from an allowed origin carries the CORS headers on its 200; its preflight lists GET alone, never HEAD (FIX-SEC-002 D9)', async () => {
    const h = await start();
    const stream = await connect(h.base, { origin: APP_ORIGIN });
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get('access-control-allow-origin')).toBe(APP_ORIGIN);
    expect(stream.response.headers.get('access-control-expose-headers')).toBe(
      'x-request-id, x-correlation-id, idempotency-replayed, retry-after',
    );
    expect(stream.response.headers.get('vary')).toBe('Origin');
    expect(stream.response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    await stream.until((t) => t.startsWith('event: sync'));
    await stream.close();
    const other = await connect(h.base, { origin: 'https://evil.fixora.invalid' });
    expect(other.response.status).toBe(200);
    expect(other.response.headers.get('access-control-allow-origin')).toBeNull();
    expect(other.response.headers.get('vary')).toBe('Origin');
    await other.close();
    const preflight = await fetch(`${h.base}/api/v1/work-orders/wo-1/events`, {
      method: 'OPTIONS',
      headers: {
        origin: APP_ORIGIN,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET');
  });

  test('AC-01: a reconnect with Last-Event-ID starts with sync again and replays nothing it missed', async () => {
    const h = await start();
    const first = await connect(h.base);
    await first.until((t) => t.includes('event: sync'));
    await first.close();
    await waitFor(() => h.notifier.subscribers() === 0);
    h.notifier.publish({ resource: { type: 'work_order', id: 'wo-1' }, version: 4 }); // missed while away
    const again = await connect(h.base, { 'last-event-id': 'anything' });
    const text = await again.until((t) => t.includes('\n\n'));
    expect(text.startsWith('event: sync\n')).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(again.text()).not.toContain('event: changed'); // the missed notice is not replayed: sync covers it
    await again.close();
  });

  test('a stream ends at its lifetime, so the client reconnects and is authorised again (D5)', async () => {
    const h = await start({ heartbeatMs: 1000, maxLifetimeMs: 150, maxStreams: 5 });
    const stream = await connect(h.base);
    await stream.finished();
    expect(stream.text()).toContain('event: sync');
    await waitFor(() => h.lines().length === 1);
    expect(h.lines()[0]).toMatchObject({ status: 200, stream: 'lifetime' });
    expect(h.notifier.subscribers()).toBe(0);
  });

  test('shutdown ends open streams at once, so close converges', async () => {
    const h = await start({ heartbeatMs: 60, maxLifetimeMs: 60_000, maxStreams: 5 });
    const stream = await connect(h.base);
    await stream.until((t) => t.includes('event: sync'));
    const at = performance.now();
    await h.server.close(10_000);
    expect(performance.now() - at).toBeLessThan(2000);
    await stream.finished();
    await waitFor(() => h.lines().length === 1);
    expect(h.lines()[0]).toMatchObject({ stream: 'shutdown' });
  });
});

describe('runStatusStream', () => {
  /** A response stand-in whose write can refuse, as Node's does when its buffer is full. */
  function fakeResponse(initiallyAccepts: boolean) {
    const emitter = new EventEmitter();
    const state = {
      written: [] as string[],
      destroyed: false,
      ended: false,
      accepts: initiallyAccepts,
    };
    const response = Object.assign(emitter, {
      writableEnded: false,
      writeHead: () => response,
      write: (chunk: string) => {
        state.written.push(chunk);
        return state.accepts;
      },
      end: () => {
        state.ended = true;
      },
      destroy: () => {
        state.destroyed = true;
      },
    });
    return {
      response: response as unknown as ServerResponse,
      state,
      emit: (event: string) => emitter.emit(event),
      accept: (value: boolean) => {
        state.accepts = value;
      },
    };
  }

  test('a congested socket keeps only the newest notice and writes it on drain, skipping heartbeats', async () => {
    const { response, state, emit, accept } = fakeResponse(false);
    const registry = new StreamRegistry();
    const notifier = createLocalStatusNotifier();
    const ended = runStatusStream({
      response,
      context: CONTEXT,
      resource: { type: 'work_order', id: 'wo-1' },
      notifier,
      settings: { heartbeatMs: 10, maxLifetimeMs: 10_000, maxStreams: 1 },
      registry,
    });
    expect(state.written).toHaveLength(1); // sync, which filled the buffer
    for (const version of [2, 3, 4])
      notifier.publish({ resource: { type: 'work_order', id: 'wo-1' }, version });
    await new Promise((r) => setTimeout(r, 40)); // heartbeats due, but the socket is congested
    expect(state.written).toHaveLength(1);
    accept(true);
    emit('drain');
    expect(state.written.slice(1)).toEqual([
      'event: changed\ndata: {"resource":{"type":"work_order","id":"wo-1"},"version":4}\n\n',
    ]);
    expect(state.destroyed).toBe(false);
    registry.endAll('shutdown');
    expect(await ended).toBe('shutdown');
    expect(state.ended).toBe(true);
    expect(registry.size).toBe(0);
    expect(registry.closed).toBe(true);
    expect(notifier.subscribers()).toBe(0);
  });

  test('a first write that fails ends the stream and arms no timer', async () => {
    vi.useFakeTimers();
    try {
      const { response, state } = fakeResponse(true);
      (response as unknown as { write: () => never }).write = () => {
        throw new Error('socket gone');
      };
      const reason = await runStatusStream({
        response,
        context: CONTEXT,
        resource: { type: 'work_order', id: 'wo-1' },
        notifier: createLocalStatusNotifier(),
        settings: { heartbeatMs: 1000, maxLifetimeMs: 10_000, maxStreams: 1 },
        registry: new StreamRegistry(),
      });
      expect(reason).toBe('failed');
      expect(state.destroyed).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a notifier that cannot subscribe ends the stream as failed', async () => {
    const { response, state } = fakeResponse(true);
    const reason = await runStatusStream({
      response,
      context: CONTEXT,
      resource: { type: 'work_order', id: 'wo-1' },
      notifier: {
        publish: () => undefined,
        subscribe: () => {
          throw new Error('broker down');
        },
      },
      settings: { heartbeatMs: 1000, maxLifetimeMs: 10_000, maxStreams: 1 },
      registry: new StreamRegistry(),
    });
    expect(reason).toBe('failed');
    expect(state.destroyed).toBe(true);
  });
});
