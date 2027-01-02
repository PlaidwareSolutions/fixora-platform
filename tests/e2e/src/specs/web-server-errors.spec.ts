import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

/**
 * What the real server of each web application prints about an error
 * (`docs/implementation/web-uncaught-output-plan.md`): the built application under `next start`, in a
 * process of its own, with errors that carry a planted sentence. No browser. It is here because this
 * suite has the five built applications, and because a new version of Next.js may print elsewhere.
 */
const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..', '..', '..', '..');
const PRELOAD = resolve(ROOT, 'tests/e2e/src/harness/failing-web-server.ts');
const SENTENCE = 'planted sentence';

interface Running {
  readonly child: ChildProcess;
  readonly origin: string;
  readonly printed: () => string;
  /** Gives the process a command and waits until it has done it. */
  readonly tell: (command: string) => Promise<void>;
}

/** Whatever a failed test left running. */
const started = new Set<ChildProcess>();
test.afterEach(() => {
  for (const child of started) child.kill('SIGKILL');
  started.clear();
});

async function start(app: string): Promise<Running> {
  const cwd = resolve(ROOT, 'apps', app);
  const next = createRequire(resolve(cwd, 'package.json')).resolve('next/dist/bin/next');
  const child = spawn(
    process.execPath,
    ['--import', PRELOAD, next, 'start', '--hostname', '127.0.0.1', '--port', '0'],
    {
      cwd,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        APP_ENV: 'development',
        SERVICE_NAME: `${app}-web`,
        SERVICE_VERSION: 'e2e',
        PUBLIC_APP_ENV: 'development',
        PUBLIC_API_BASE_URL: 'http://127.0.0.1:9',
        PUBLIC_AUTH_PROVIDER: 'none',
        NEXT_TELEMETRY_DISABLED: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  started.add(child);
  let text = '';
  child.stdout.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
  const printed = (): string => text;
  await expect.poll(printed, { timeout: 20_000 }).toContain('Ready in');
  const origin = /http:\/\/127\.0\.0\.1:\d+/.exec(text)?.[0] ?? '';
  return {
    child,
    origin,
    printed,
    async tell(command) {
      const before = text.length;
      child.stdin.write(`${command}\n`);
      await expect.poll(() => text.slice(before)).toContain(`did ${command}\n`);
    },
  };
}

/** Reads the whole answer: the server waits at its end for one that is half read. */
async function get(url: string): Promise<{ readonly status: number; readonly text: string }> {
  const answer = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  return { status: answer.status, text: await answer.text() };
}

/**
 * Never waits without an end, which would hide the assertion that failed first: a server that has
 * ended closes no second time, and one that runs first waits for its open connections.
 */
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'close');
  child.kill('SIGTERM');
  const killer = setTimeout(() => child.kill('SIGKILL'), 3_000);
  await ended;
  clearTimeout(killer);
}

const linesOf = (text: string): Record<string, unknown>[] =>
  text
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

const APPLICATIONS = [
  { app: 'homeowner', page: '/' },
  { app: 'technician', page: '/' },
  { app: 'contractor', page: '/' },
  // the edge check reads the settings first, and has an answer and a line of its own
  { app: 'operations', page: '/ops' },
  { app: 'management', page: '/manage' },
] as const;

for (const { app, page } of APPLICATIONS) {
  test(`${app}-web prints a safe line for an error, and goes on`, async () => {
    test.setTimeout(60_000);
    const server = await start(app);
    try {
      // "Ready" is printed before `register()` has run (the plan's limits): an error given then ends
      // the process. An answer comes only after it.
      expect((await get(`${server.origin}/health`)).status).toBe(200);
      for (const [command, what, errorClass] of [
        ['exception', 'an uncaught exception', 'Error'],
        ['rejection', 'an unhandled rejection', 'Error'],
        ['thrown text', 'an uncaught exception', 'NotAnError'],
        ['rejected text', 'an unhandled rejection', 'NotAnError'],
      ] as const) {
        const before = server.printed().length;
        await server.tell(command);
        const line = { message: `${app}-web goes on after ${what}`, error_class: errorClass };
        await expect
          .poll(() => linesOf(server.printed().slice(before)))
          .toContainEqual(expect.objectContaining({ ...line, service_version: 'e2e' }));
      }
      expect((await get(`${server.origin}/health`)).status).toBe(200);

      // the page itself fails once the request hook has read its settings: the first number of good
      // reads that gets there differs between the applications
      const failed = (): Record<string, unknown> | undefined =>
        linesOf(server.printed()).find(
          ({ message }) => message === `${app}-web failed to answer a request`,
        );
      for (let reads = 1; reads <= 8 && failed() === undefined; reads += 1) {
        await server.tell(`good reads ${String(reads)}`);
        const answer = await get(`${server.origin}${page}?word=in-the-address`);
        expect(answer.text).not.toContain(SENTENCE);
      }
      expect(failed()).toMatchObject({ error_class: 'Error', route: page, answer: 'render' });

      await server.tell('good reads all');
      expect((await get(`${server.origin}${page}`)).status).toBe(200);
      expect(server.child.exitCode).toBeNull();
      expect(server.printed()).not.toContain(SENTENCE);
      expect(server.printed()).not.toContain('in-the-address');
    } finally {
      await stop(server.child);
    }
  });
}
