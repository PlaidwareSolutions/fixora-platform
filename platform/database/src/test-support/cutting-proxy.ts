import net from 'node:net';

/**
 * A TCP proxy in front of the test PostgreSQL that can cut a connection at an exact point of the
 * protocol, for the connection-loss suites. Test-only; never exported from the package.
 */

/** What the proxy does with one message from the client. */
export type Verdict = 'forward' | 'cut' | 'forward-then-cut-the-reply';

export interface CuttingProxy {
  readonly url: string;
  /** Decides per client message; `forward` for everything by default. */
  onClient: (text: string) => Verdict;
  /** Live connections through the proxy. */
  readonly open: number;
  cutAll(): void;
  close(): Promise<void>;
}

export async function createCuttingProxy(target: string): Promise<CuttingProxy> {
  const upstreamUrl = new URL(target);
  const pairs = new Set<() => void>();
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(upstreamUrl.port || 5432), upstreamUrl.hostname);
    let dropReply = false;
    const cut = (): void => {
      client.destroy();
      upstream.destroy();
      pairs.delete(cut);
    };
    pairs.add(cut);
    for (const socket of [client, upstream]) {
      socket.on('error', () => undefined);
      socket.on('close', cut);
    }
    client.on('data', (chunk) => {
      const verdict = proxy.onClient(chunk.toString('latin1'));
      if (verdict === 'cut') {
        cut();
        return;
      }
      if (verdict === 'forward-then-cut-the-reply') dropReply = true;
      upstream.write(chunk);
    });
    upstream.on('data', (chunk) => {
      if (dropReply) cut();
      else client.write(chunk);
    });
  });
  const proxy: CuttingProxy = {
    url: '',
    onClient: () => 'forward',
    get open() {
      return pairs.size;
    },
    cutAll() {
      for (const cut of [...pairs]) cut();
    },
    close() {
      proxy.cutAll();
      return new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String((server.address() as net.AddressInfo).port);
  return Object.assign(proxy, { url: url.toString() });
}
