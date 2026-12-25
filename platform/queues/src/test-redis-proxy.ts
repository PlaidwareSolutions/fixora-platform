/**
 * Test support (G-PROD-004-6): a TCP proxy in front of the suite's Redis, so a test can take Redis
 * away from one program without stopping the server other tests use. `down` drops every connection
 * and refuses new ones; `silent` accepts and keeps connections but passes nothing on, which is what
 * a hung server or a lost network path looks like; `up` works on the same port again. A connection
 * that was open while the proxy was silent has lost bytes, so `up` drops it.
 */
import net from 'node:net';

export type TestRedisState = 'up' | 'down' | 'silent';

export interface TestRedisProxy {
  /** The target's URL with the proxy's host and port. */
  readonly url: string;
  become(state: TestRedisState): Promise<void>;
  close(): Promise<void>;
}

export async function createTestRedisProxy(target: string): Promise<TestRedisProxy> {
  const upstreamUrl = new URL(target);
  const sockets = new Set<net.Socket>();
  let state: TestRedisState = 'up';
  let server: net.Server | undefined;
  let port = 0;

  const listen = async (): Promise<void> => {
    if (server !== undefined) return;
    const next = net.createServer((client) => {
      const upstream = net.connect(Number(upstreamUrl.port) || 6379, upstreamUrl.hostname);
      for (const [socket, other] of [
        [client, upstream],
        [upstream, client],
      ] as const) {
        sockets.add(socket);
        socket.on('error', () => undefined);
        socket.on('data', (chunk) => {
          if (state === 'up') other.write(chunk);
        });
        socket.on('close', () => {
          sockets.delete(socket);
          other.destroy();
        });
      }
    });
    await new Promise<void>((resolve, reject) => {
      next.once('error', reject);
      next.listen(port, '127.0.0.1', resolve);
    });
    port = (next.address() as net.AddressInfo).port;
    server = next;
  };
  const drop = (): void => {
    for (const socket of sockets) socket.destroy();
  };
  const down = async (): Promise<void> => {
    const current = server;
    server = undefined;
    if (current === undefined) return;
    const closed = new Promise<void>((resolve) =>
      current.close(() => {
        resolve();
      }),
    );
    drop();
    await closed;
  };

  await listen();
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String(port);
  return Object.freeze({
    url: url.toString(),
    async become(next: TestRedisState) {
      if (state === 'silent' && next === 'up') drop();
      state = next;
      if (next === 'down') await down();
      else await listen();
    },
    close: down,
  });
}
