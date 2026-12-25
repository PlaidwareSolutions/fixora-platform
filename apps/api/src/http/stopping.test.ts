import { type ChildProcess, spawn } from 'node:child_process';
import { type Socket, createConnection } from 'node:net';
import { resolve } from 'node:path';

import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterEach, describe, expect, test } from 'vitest';

import { TEST_ROUTE_AUTHORIZER, createStubActorResolver } from '../test-support/access.js';
import { UNSELECTED_PROVIDER } from './authentication.js';
import { createRouter } from './router.js';
import { createApiServer } from './server.js';

/**
 * A request that arrives while the server is stopping, on a connection opened before, and that the
 * pipeline answers at once (an unknown path). Setting its `connection: close` after that answer
 * threw outside every handler: Node then ends the process, and every request still running with it.
 */
const sockets: Socket[] = [];
let child: ChildProcess | undefined;
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
  child?.kill('SIGKILL');
  child = undefined;
});

/** A raw connection that has sent `text`; `received` is everything answered so far. */
async function connection(port: number, text: string) {
  const socket = createConnection(port, '127.0.0.1');
  sockets.push(socket);
  let received = '';
  socket.on('data', (chunk: Buffer) => {
    received += chunk.toString('utf8');
  });
  socket.on('error', () => undefined);
  const ended = new Promise<void>((done) =>
    socket.once('close', () => {
      done();
    }),
  );
  await new Promise<void>((done) =>
    socket.once('connect', () => {
      done();
    }),
  );
  socket.write(text);
  return { socket, ended, received: () => received };
}

describe('a request that arrives while the server stops', () => {
  test.each(['/nothing', '/api/v1/nothing', '/webhooks/nothing'])(
    '%s is answered, told to close, and throws nothing',
    async (path) => {
      const server = createApiServer({
        router: createRouter([]),
        logger: createLogger({
          identity: {
            service_name: 'fixora-api',
            service_version: 'test',
            environment: 'development',
          },
          sink: createMemorySink(),
        }),
        provider: UNSELECTED_PROVIDER,
        authorizer: TEST_ROUTE_AUTHORIZER,
        actorResolver: createStubActorResolver(),
        settings: { bodyLimitBytes: 64, requestTimeoutMs: 200 },
      });
      const { port } = await server.listen(0); // deployed form
      const late = await connection(port, `GET ${path} HTTP/1.1\r\nHost: localhost\r\n`);
      await expect.poll(() => late.socket.bytesWritten).toBeGreaterThan(0);
      await new Promise((done) => setTimeout(done, 50)); // the half-sent request reaches the server
      const closed = server.close(1000);
      late.socket.write('\r\n');
      await closed;
      await late.ended;
      expect(late.received()).toMatch(/^HTTP\/1\.1 404 /);
      expect(late.received().toLowerCase()).toContain('\r\nconnection: close\r\n');
    },
  );

  test('the process lives on, and a request still running on another connection gets its answer', async () => {
    const started = spawn(
      process.execPath,
      [
        '--import',
        // the sources name each other `.js`; Node runs the `.ts` beside them
        `data:text/javascript,${encodeURIComponent(
          "import{registerHooks as r}from'node:module';r({resolve:(s,c,n)=>n(/^\\.{1,2}\\//.test(s)&&c.parentURL?.endsWith('.ts')?s.replace(/\\.js$/,'.ts'):s,c)})",
        )}`,
        resolve(import.meta.dirname, '..', 'test-support', 'stopping-server.ts'),
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    child = started;
    let output = '';
    let errors = '';
    started.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    started.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString('utf8')));
    const exited = new Promise<number | null>((done) =>
      started.once('exit', (code) => {
        done(code);
      }),
    );
    const printed = (what: RegExp) =>
      expect.poll(() => what.exec(output + errors)?.[1], { timeout: 20_000 }).toBeDefined();

    await printed(/^port (\d+)$/m);
    const port = Number(/^port (\d+)$/m.exec(output)?.[1]);
    const late = await connection(port, 'GET /nothing HTTP/1.1\r\nHost: localhost\r\n');
    const running = await connection(port, 'GET /api/v1/slow HTTP/1.1\r\nHost: localhost\r\n\r\n');
    await printed(/^(slow)$/m);
    started.kill('SIGTERM');
    await printed(/^(stopping)$/m);
    late.socket.write('\r\n');

    await running.ended;
    expect(running.received(), errors).toMatch(/^HTTP\/1\.1 200 [\s\S]*"late"/);
    expect(late.received()).toMatch(/^HTTP\/1\.1 404 /);
    expect(await exited, errors).toBe(0);
    expect(output).toMatch(/^stopped$/m);
  }, 30_000);
});
