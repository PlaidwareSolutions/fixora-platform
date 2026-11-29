import { type AddressInfo, type Server, type Socket, createServer } from 'node:net';
import { Agent } from 'node:https';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  type PinnedRequest,
  RequesterFailure,
  createHttpsRequester,
  pinnedLookup,
  requestOptions,
} from './requester.js';

/**
 * FIX-ECO-006 plan D-6, D-7: the `node:https` requester. The live tests connect only to loopback
 * servers this file starts (the no-network guard refuses anything else); the host name used is one
 * no resolver could answer, so a connection that arrives proves the pinned address was used.
 */
const servers: Server[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

function listen(onSocket: (socket: Socket) => void): Promise<number> {
  const server = createServer((socket) => {
    sockets.push(socket);
    onSocket(socket);
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
}

const request = (port: number, overrides: Partial<PinnedRequest> = {}): PinnedRequest => ({
  target: {
    hostname: 'hooks.partner-unresolvable.co',
    address: '127.0.0.1',
    family: 4,
    port,
    path: '/hook',
  },
  headers: { 'content-type': 'application/json' },
  body: new TextEncoder().encode('{}'),
  timeoutMs: 2000,
  maxResponseBytes: 1024,
  ...overrides,
});

const PROXY_VARIABLES = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'http_proxy',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
];

describe('pinnedLookup', () => {
  test('answers only the checked address, whatever name it is asked for', () => {
    const lookup = pinnedLookup('93.184.216.34', 4);
    const single = vi.fn();
    lookup('attacker-rebinds.example.com', {}, single);
    expect(single).toHaveBeenCalledWith(null, '93.184.216.34', 4);
    const all = vi.fn();
    lookup('anything.else', { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [{ address: '93.184.216.34', family: 4 }]);
    const bare = vi.fn();
    lookup('x', bare);
    expect(bare).toHaveBeenCalledWith(null, '93.184.216.34', 4);
  });
});

describe('requestOptions (what is fixed in code)', () => {
  test('TLS verification is on, the server name is the host name, the agent is its own and has no proxy', () => {
    const options = requestOptions(request(443));
    expect(options.rejectUnauthorized).toBe(true);
    expect(options.servername).toBe('hooks.partner-unresolvable.co');
    expect(options.headers.host).toBe('hooks.partner-unresolvable.co');
    expect(options.agent).toBeInstanceOf(Agent);
    expect((options.agent as unknown as { keepAlive: boolean }).keepAlive).toBe(false);
    expect('ca' in options || 'checkServerIdentity' in options || 'proxy' in options).toBe(false);
    options.agent.destroy();
  });

  test('proxy variables and NODE_TLS_REJECT_UNAUTHORIZED=0 change nothing', () => {
    const before = requestOptions(request(443));
    for (const name of PROXY_VARIABLES) vi.stubEnv(name, 'http://127.0.0.1:9');
    vi.stubEnv('NO_PROXY', '');
    vi.stubEnv('NODE_USE_ENV_PROXY', '1');
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    const after = requestOptions(request(443));
    const shape = (o: typeof before) => ({ ...o, agent: typeof o.agent, lookup: typeof o.lookup });
    expect(shape(after)).toEqual(shape(before));
    expect(after.rejectUnauthorized).toBe(true);
    before.agent.destroy();
    after.agent.destroy();
  });

  test('an address literal host sends no server name', () => {
    const options = requestOptions(
      request(443, {
        target: {
          hostname: '93.184.216.34',
          address: '93.184.216.34',
          family: 4,
          port: 443,
          path: '/',
        },
      }),
    );
    expect('servername' in options).toBe(false);
    options.agent.destroy();
  });
});

describe('the requester against loopback servers', () => {
  test('connects to the pinned address with the original host name as TLS server name, and never to a proxy', async () => {
    let proxied = 0;
    const proxyPort = await listen((socket) => {
      proxied += 1;
      socket.destroy();
    });
    for (const name of PROXY_VARIABLES) vi.stubEnv(name, `http://127.0.0.1:${String(proxyPort)}`);
    vi.stubEnv('NODE_USE_ENV_PROXY', '1');
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    const hello = new Promise<Buffer>((resolve) => {
      void listen((socket) => {
        socket.once('data', (chunk: Buffer) => {
          resolve(chunk);
          socket.destroy(); // never completes the handshake: nothing is sent
        });
      }).then((port) => {
        void createHttpsRequester()(request(port)).then(
          () => undefined,
          (error: unknown) => {
            failure = error;
          },
        );
      });
    });
    let failure: unknown;
    const bytes = await hello;
    expect(bytes[0]).toBe(0x16); // a TLS handshake record: TLS is always used
    expect(bytes.includes(Buffer.from('hooks.partner-unresolvable.co'))).toBe(true); // the server name
    await vi.waitFor(() => {
      expect(failure).toBeInstanceOf(RequesterFailure);
    });
    expect((failure as RequesterFailure).phase).toBe('connect');
    expect(proxied).toBe(0);
  });

  test('a peer that never answers ends in the timeout phase', async () => {
    const port = await listen(() => {
      // accepts and stays silent
    });
    const outcome = await createHttpsRequester()(request(port, { timeoutMs: 150 })).catch(
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(RequesterFailure);
    expect((outcome as RequesterFailure).phase).toBe('timeout');
  });

  test('a refused connection is the connect phase, and the error carries no address', async () => {
    const port = await listen((socket) => socket.destroy());
    await new Promise((resolve) => servers.pop()?.close(resolve));
    const outcome = await createHttpsRequester()(request(port)).catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(RequesterFailure);
    expect((outcome as RequesterFailure).phase).toBe('connect');
    expect((outcome as Error).message).not.toMatch(/127\.0\.0\.1|partner-unresolvable/);
  });

  test('an already-cancelled request is torn down before anything is written', async () => {
    let connections = 0;
    const port = await listen((socket) => {
      connections += 1;
      socket.destroy();
    });
    const controller = new AbortController();
    controller.abort();
    const outcome = await createHttpsRequester()(
      request(port, { signal: controller.signal }),
    ).catch((error: unknown) => error);
    expect((outcome as RequesterFailure).phase).toBe('connect');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(connections).toBe(0);
  });
});
