import { describe, expect, it } from 'vitest';

import { canOpenStreams, createApiClient } from './client.js';
import { isUuid } from './ids.js';
import { MAX_STREAM_LINE_LENGTH, type StatusStreamEvent, createEventParser } from './stream.js';

const IDENTITY = { app: 'operations-web', version: '1.2.3', buildId: 'build-1' };
const QUEUE = '11111111-1111-4111-8111-111111111111';
const SYNC = 'event: sync\ndata: {"resource":{"type":"ops-queue","id":"q"}}\n\n';
const CHANGED = 'event: changed\ndata: {"resource":{"type":"ops-queue","id":"q"},"version":4}\n\n';
const encoder = new TextEncoder();

/** A response body the test writes to. */
function openBody() {
  let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
  const state = { cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      sink = controller;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return {
    body,
    state,
    write: (text: string) => sink?.enqueue(encoder.encode(text)),
    end: () => sink?.close(),
    fail: () => sink?.error(new Error('broken')),
  };
}

function streamResponse(
  body: ReadableStream<Uint8Array> | string,
  type = 'text/event-stream; charset=utf-8',
) {
  return new Response(body, { status: 200, headers: { 'content-type': type } });
}

interface Seen {
  url: string;
  init: RequestInit;
}

function clientWith(
  respond: (init: RequestInit) => Response | Promise<Response>,
  credential: () => string | undefined = () => 'token-1',
  credentials?: 'omit' | 'same-origin',
) {
  const seen: Seen[] = [];
  const client = createApiClient({
    baseUrl: 'https://api.example.test',
    client: IDENTITY,
    credential,
    ...(credentials === undefined ? {} : { credentials }),
    fetch: ((url: string, init?: RequestInit) => {
      seen.push({ url, init: init ?? {} });
      return Promise.resolve().then(() => respond(init ?? {}));
    }) as typeof fetch,
  });
  return { client, seen };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('createEventParser', () => {
  const parsed = (chunks: string[]): { kinds: string[]; ok: boolean } => {
    const kinds: string[] = [];
    const parse = createEventParser((event) => kinds.push(event.kind));
    let ok = true;
    for (const chunk of chunks) ok = parse(chunk) && ok;
    return { kinds, ok };
  };

  it('reads sync and changed, whole or split anywhere', () => {
    expect(parsed([SYNC + CHANGED]).kinds).toEqual(['sync', 'changed']);
    const text = SYNC + CHANGED + CHANGED;
    for (let cut = 1; cut < text.length; cut += 1) {
      expect(parsed([text.slice(0, cut), text.slice(cut)]).kinds, String(cut)).toEqual([
        'sync',
        'changed',
        'changed',
      ]);
    }
    expect(parsed(text.split('')).kinds).toEqual(['sync', 'changed', 'changed']);
  });

  it('ignores heartbeat comments, unknown events, events without a name and other fields', () => {
    expect(
      parsed([
        ': keep-alive\n\n',
        'event: other\ndata: {}\n\n',
        'data: {"resource":{}}\n\n',
        'id: 4\nretry: 100\nevent: changed\ndata: x\n\n',
        'event:sync\n\n',
        'event: sync \n\n',
        'event\n\n',
      ]).kinds,
    ).toEqual(['changed', 'sync']);
  });

  it('takes LF, CRLF and CR line ends, and dispatches only at the blank line', () => {
    expect(parsed(['event: sync\r\ndata: {}\r\n\r\nevent: changed\rdata: {}\r\r']).kinds).toEqual([
      'sync',
      'changed',
    ]);
    // a CRLF split between two chunks is one line end, not two
    expect(parsed(['event: sync\r', '\ndata: {}\r', '\n\r', '\n']).kinds).toEqual(['sync']);
    expect(parsed(['event: sync\ndata: {}\n']).kinds).toEqual([]);
  });

  it('reports nothing of what an event carried', () => {
    const events: StatusStreamEvent[] = [];
    createEventParser((event) => events.push(event))(CHANGED);
    expect(events).toEqual([{ kind: 'changed' }]);
    expect(Object.keys(events[0] ?? {})).toEqual(['kind']);
    expect(Object.isFrozen(events[0])).toBe(true);
  });

  it('refuses a line longer than the bound', () => {
    expect(parsed([`data: ${'x'.repeat(MAX_STREAM_LINE_LENGTH)}`]).ok).toBe(false);
    expect(parsed([`data: ${'x'.repeat(MAX_STREAM_LINE_LENGTH - 7)}\n\n`]).ok).toBe(true);
  });
});

describe('openStatusStream', () => {
  it('opens the stream with the credential as a header, never in the URL, and no client deadline', async () => {
    const up = openBody();
    const { client, seen } = clientWith(() => streamResponse(up.body));
    const kinds: string[] = [];
    const stream = client.openStatusStream('streamOpsQueueEvents', {
      params: { queueId: QUEUE },
      onEvent: (event) => kinds.push(event.kind),
    });
    await flush();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(`https://api.example.test/api/v1/manage/ops/queues/${QUEUE}/events`);
    expect(seen[0]?.url).not.toContain('token-1');
    const headers = seen[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer token-1');
    expect(headers.accept).toBe('text/event-stream');
    expect(isUuid(headers['x-request-id'] ?? '')).toBe(true);
    expect(isUuid(headers['x-correlation-id'] ?? '')).toBe(true);
    expect(headers['x-fixora-client']).toBe('operations-web');
    expect(seen[0]?.init).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    });
    up.write(SYNC);
    up.write(': keep-alive\n\n');
    up.write(CHANGED);
    await flush();
    expect(kinds).toEqual(['sync', 'changed']);
    up.end();
    expect(await stream.done).toEqual({ kind: 'ended' });
  });

  it('a backend-for-frontend client sends no bearer and the same-origin cookies', async () => {
    const up = openBody();
    const { client, seen } = clientWith(
      () => streamResponse(up.body),
      () => undefined,
      'same-origin',
    );
    const stream = client.openStatusStream('streamOpsCaseEvents', {
      params: { caseId: QUEUE },
      onEvent: () => undefined,
    });
    await flush();
    expect((seen[0]?.init.headers as Record<string, string>).authorization).toBeUndefined();
    expect(seen[0]?.init.credentials).toBe('same-origin');
    stream.close();
    expect(await stream.done).toEqual({ kind: 'closed' });
  });

  it('a refusal is reported with its status and nothing is read', async () => {
    for (const status of [401, 403, 404, 503]) {
      const { client } = clientWith(
        () =>
          new Response('{"error":{"code":"X"}}', {
            status,
            headers: { 'content-type': 'application/json' },
          }),
      );
      const kinds: string[] = [];
      const stream = client.openStatusStream('streamOpsQueueEvents', {
        params: { queueId: QUEUE },
        onEvent: (event) => kinds.push(event.kind),
      });
      expect(await stream.done, String(status)).toEqual({ kind: 'refused', status });
      expect(kinds).toEqual([]);
    }
  });

  it('the network, a 200 that is no event stream, a broken stream and an overlong line are failed', async () => {
    const network = clientWith(() => Promise.reject(new TypeError('network')));
    const open = (client: ReturnType<typeof clientWith>['client'], kinds: string[] = []) =>
      client.openStatusStream('streamOpsQueueEvents', {
        params: { queueId: QUEUE },
        onEvent: (event) => kinds.push(event.kind),
      });
    expect(await open(network.client).done).toEqual({ kind: 'failed' });

    const kinds: string[] = [];
    const page = clientWith(() => streamResponse(SYNC, 'text/html'));
    expect(await open(page.client, kinds).done).toEqual({ kind: 'failed' });
    expect(kinds).toEqual([]);

    const up = openBody();
    const broken = open(clientWith(() => streamResponse(up.body)).client, kinds);
    await flush();
    up.write(SYNC);
    await flush();
    up.fail();
    expect(await broken.done).toEqual({ kind: 'failed' });
    expect(kinds).toEqual(['sync']);

    const long = openBody();
    const overlong = open(clientWith(() => streamResponse(long.body)).client);
    await flush();
    long.write('x'.repeat(MAX_STREAM_LINE_LENGTH + 1));
    expect(await overlong.done).toEqual({ kind: 'failed' });
  });

  it('a bad credential is failed, never sent', async () => {
    const { client, seen } = clientWith(
      () => streamResponse(SYNC),
      () => 'not a token',
    );
    const stream = client.openStatusStream('streamOpsQueueEvents', {
      params: { queueId: QUEUE },
      onEvent: () => undefined,
    });
    expect(await stream.done).toEqual({ kind: 'failed' });
    expect(seen).toEqual([]);
  });

  it('close ends the request, and nothing is heard after it', async () => {
    const up = openBody();
    let signal: AbortSignal | undefined;
    const { client } = clientWith((init) => {
      signal = init.signal ?? undefined;
      init.signal?.addEventListener('abort', () => {
        up.fail();
      });
      return streamResponse(up.body);
    });
    const kinds: string[] = [];
    const stream = client.openStatusStream('streamOpsQueueEvents', {
      params: { queueId: QUEUE },
      onEvent: (event) => kinds.push(event.kind),
    });
    await flush();
    up.write(SYNC);
    await flush();
    stream.close();
    expect(signal?.aborted).toBe(true);
    expect(await stream.done).toEqual({ kind: 'closed' });
    expect(kinds).toEqual(['sync']);
    // the caller's own signal closes it too, and a stream closed before it opened sends nothing
    const outer = new AbortController();
    outer.abort();
    const never = clientWith(() => streamResponse(SYNC));
    const closed = never.client.openStatusStream('streamOpsQueueEvents', {
      params: { queueId: QUEUE },
      onEvent: () => undefined,
      signal: outer.signal,
    });
    expect(await closed.done).toEqual({ kind: 'closed' });
    expect(never.seen).toEqual([]);
  });

  it('only a stream operation opens a stream, and call refuses one', async () => {
    const { client } = clientWith(() => streamResponse(SYNC));
    expect(canOpenStreams(client)).toBe(true);
    expect(canOpenStreams({ call: (operation, input) => client.call(operation, input) })).toBe(
      false,
    );
    expect(() =>
      client.openStatusStream('listOpsQueues' as never, { onEvent: () => undefined }),
    ).toThrow(/is not a stream/);
    expect(() =>
      client.openStatusStream('streamOpsQueueEvents', {
        params: { queueId: '' },
        onEvent: () => undefined,
      }),
    ).toThrow(TypeError);
    await expect(
      client.call('streamOpsQueueEvents' as never, { params: { queueId: QUEUE } } as never),
    ).rejects.toThrow(/is a stream/);
  });
});
