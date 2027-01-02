/**
 * @fixora/test-utils/outage-proxy: test support of the FIX-PROD-004 outage drills of the API, the
 * worker and the AI worker: a TCP proxy in front of the PostgreSQL or Redis
 * of the suite. `cut` drops every connection and refuses new ones, which is what the programs see
 * when the server is gone; `restore` listens again on the same port. The server itself is never
 * stopped, so nothing else that uses it notices.
 */
import net from 'node:net';

export interface OutageProxy {
  /** The target's URL with the proxy's host and port. */
  readonly url: string;
  cut(): Promise<void>;
  restore(): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_PORTS: Readonly<Record<string, number>> = Object.freeze({
  'postgres:': 5432,
  'postgresql:': 5432,
  'redis:': 6379,
});

export async function createOutageProxy(target: string): Promise<OutageProxy> {
  const upstreamUrl = new URL(target);
  const upstreamPort = Number(upstreamUrl.port) || DEFAULT_PORTS[upstreamUrl.protocol];
  if (upstreamPort === undefined)
    throw new Error('outage proxy: a postgres or redis URL is needed');
  const sockets = new Set<net.Socket>();
  let server: net.Server | undefined;
  let port = 0;

  const restore = async (): Promise<void> => {
    if (server !== undefined) return;
    const next = net.createServer((client) => {
      const upstream = net.connect(upstreamPort, upstreamUrl.hostname);
      for (const [socket, other] of [
        [client, upstream],
        [upstream, client],
      ] as const) {
        sockets.add(socket);
        socket.on('error', () => undefined);
        socket.on('close', () => {
          sockets.delete(socket);
          other.destroy();
        });
      }
      client.pipe(upstream);
      upstream.pipe(client);
    });
    await new Promise<void>((resolve, reject) => {
      next.once('error', reject);
      next.listen(port, '127.0.0.1', resolve);
    });
    port = (next.address() as net.AddressInfo).port;
    server = next;
  };
  const cut = async (): Promise<void> => {
    const current = server;
    if (current === undefined) return;
    server = undefined;
    const closed = new Promise<void>((resolve) =>
      current.close(() => {
        resolve();
      }),
    );
    for (const socket of sockets) socket.destroy();
    await closed;
  };

  await restore();
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String(port);
  return { url: url.toString(), cut, restore, close: cut };
}
