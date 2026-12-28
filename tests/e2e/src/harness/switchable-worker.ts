import { type Server, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A built app behind an address of its own, whose `/sw.js` can be switched off and on again as by a
 * deploy. Playwright cannot rewrite the script the browser fetches for its own update check, and an
 * address of its own for the switched-off script hides what happens when the address stays the same:
 * here the browser does all of it by itself. Only for pages that need no API (its origin is not
 * known there).
 */
export interface SwitchableApp {
  readonly origin: string;
  /** What `/sw.js` serves from now on: the app's worker, or the same one with the switch off. */
  serve(enabled: boolean): void;
  close(): Promise<void>;
}

export async function switchableApp(appOrigin: string): Promise<SwitchableApp> {
  let enabled = true;
  const server: Server = createServer((asked, answer) => {
    const app = new URL(asked.url ?? '/', appOrigin);
    const headers = { ...asked.headers, host: app.host, 'accept-encoding': 'identity' };
    const passed = request(app, { method: asked.method, headers }, (got) => {
      if (app.pathname !== '/sw.js' || enabled) {
        answer.writeHead(got.statusCode ?? 502, got.headers);
        got.pipe(answer);
        return;
      }
      const chunks: Buffer[] = [];
      got.on('data', (chunk: Buffer) => chunks.push(chunk));
      got.on('end', () => {
        const script = Buffer.concat(chunks).toString();
        const off = script.replace('var ENABLED = true;', 'var ENABLED = false;');
        const kept = { ...got.headers };
        delete kept['content-length'];
        delete kept['transfer-encoding'];
        // a script without the switch must fail the test, not pass as switched off
        answer.writeHead(off === script ? 500 : (got.statusCode ?? 502), kept);
        answer.end(off);
      });
    });
    passed.on('error', () => answer.destroy());
    answer.on('close', () => passed.destroy());
    asked.pipe(passed);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    serve(next) {
      enabled = next;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
