/**
 * A process of its own for `uncaught.test.ts`, started with Node's type stripping: installs the
 * handler and fails in the way `argv[2]` names. Test-only.
 */
import { createRequire, registerHooks } from 'node:module';
import { Worker } from 'node:worker_threads';

import type * as Uncaught from '../uncaught.js';

// A case that does not end is a failed test, never a process that stays. The runner may be gone by then
// and this thread may be busy for ever, so another thread ends the process.
new Worker(`setTimeout(() => process.kill(process.pid, 'SIGKILL'), 20_000)`, {
  eval: true,
}).unref();

// the sources name each other as they are after the build
registerHooks({
  resolve: (name, context, next) =>
    next(
      name.startsWith('./') && context.parentURL?.endsWith('.ts') === true
        ? name.replace(/\.js$/, '.ts')
        : name,
      context,
    ),
});

// Node runs the source itself, so the file's real name; the compiler knows it as `uncaught.js`
const { installUncaughtHandler } = (await import(
  new URL('../uncaught.ts', import.meta.url).href
)) as typeof Uncaught;

// the driver of the database package: its error calls itself "error", and only its class has a name
const { DatabaseError } = createRequire(new URL('../../../database/package.json', import.meta.url))(
  'pg',
) as { DatabaseError: new (message: string, length: number, name: string) => Error };

const PLANTED = 'planted sentence about a kitchen';
const failure = (): Error =>
  Object.assign(new Error(`${PLANTED}, message`, { cause: new Error(`${PLANTED}, cause`) }), {
    code: `${PLANTED}, code`,
    note: `${PLANTED}, property`,
  });

const handler = installUncaughtHandler({ service: 'fixora-test', source: process.env });

/** Something that would keep the process alive for ever. */
const held = (): void => {
  setInterval(() => undefined, 1_000);
};

const cases: Record<string, () => void> = {
  exception: () => {
    throw failure();
  },
  rejection: () => {
    void Promise.reject(failure());
  },
  'rejected text': () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the case under test
    void Promise.reject(PLANTED);
  },
  aggregate: () => {
    throw new AggregateError([failure(), failure()], `${PLANTED}, aggregate`);
  },
  'named after content': () => {
    throw Object.assign(failure(), { name: PLANTED });
  },
  'a class of our own': () => {
    class PlantedSentenceAboutAKitchen extends Error {}
    throw new PlantedSentenceAboutAKitchen(PLANTED);
  },
  'known class and code': () => {
    throw Object.assign(new TypeError(PLANTED), { code: 'ECONNRESET' });
  },
  'the error of the database driver': () => {
    throw Object.assign(new DatabaseError(PLANTED, 1, 'error'), { code: '42501', detail: PLANTED });
  },
  'our own code with the cause of another': () => {
    throw Object.assign(new Error(PLANTED, { cause: { code: 'CERT_HAS_EXPIRED' } }), {
      name: 'AppError',
      code: 'DATABASE_UNAVAILABLE',
    });
  },
  'a long line that imitates our paths': () => {
    throw new Error(`\n    at ${'apps/a/src/'.repeat(60_000)}`);
  },
  'a long message before the frames': () => {
    throw new Error(`${PLANTED}\n`.repeat(20_000));
  },
  'imitated frames': () => {
    throw new Error(
      [
        PLANTED,
        '    at planted (/app/platform/observability/src/planted-sentence.ts:12:1)',
        '    at planted (/app/platform/observability/src/uncaught.ts:999999:1)',
        '    at planted (/app/platform/observability/src/../src/uncaught.ts:1:1)',
      ].join('\n'),
    );
  },
  'hostile error': () => {
    throw new Proxy(failure(), {
      get() {
        throw failure();
      },
      getPrototypeOf() {
        throw failure();
      },
    });
  },
  'second error while ending': () => {
    held();
    process.on('exit', () => {
      throw failure();
    });
    handler.reportTo({
      reportError() {
        queueMicrotask(() => {
          throw failure();
        });
        throw failure();
      },
    });
    throw failure();
  },
  'an exit listener that never returns': () => {
    process.on('exit', () => {
      for (;;);
    });
    throw failure();
  },
  reporter: () => {
    handler.reportTo({
      reportError(error, options) {
        process.stdout.write(
          `${JSON.stringify({ told: options.operation, text: String(error) })}\n`,
        );
      },
    });
    throw failure();
  },
  'caught at the start': () => {
    handler.writeFailure('failed to start', failure());
    process.exitCode = 1;
  },
};

setImmediate(() => {
  held();
  cases[process.argv[2] ?? '']?.();
  if (process.argv[2] === 'caught at the start') process.exit();
});
