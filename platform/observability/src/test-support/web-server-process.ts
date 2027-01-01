/* eslint-disable no-console -- what reaches the console is the case under test */
/**
 * A process of its own for `web-server-errors.test.ts`: the output as a web application installs it,
 * and after it the listeners Next.js 16 adds, which print the error and let the process go on.
 * Test-only.
 */
import { registerHooks } from 'node:module';

import type * as WebServerErrors from '../web-server-errors.js';

registerHooks({
  resolve: (name, context, next) =>
    next(
      name.startsWith('./') && context.parentURL?.endsWith('.ts') === true
        ? name.replace(/\.js$/, '.ts')
        : name,
      context,
    ),
});

const { installWebServerErrorOutput } = (await import(
  new URL('../web-server-errors.ts', import.meta.url).href
)) as typeof WebServerErrors;

const PLANTED = 'planted sentence about a kitchen';
const failure = (): Error =>
  Object.assign(new Error(`${PLANTED}, message`, { cause: new Error(`${PLANTED}, cause`) }), {
    name: PLANTED,
    code: `${PLANTED}, code`,
    digest: `${PLANTED}, digest`,
  });

process.on('uncaughtException', (error: unknown) => {
  console.error('uncaughtException: ', error);
});
process.on('unhandledRejection', (reason: unknown) => {
  console.error(reason);
});

const output = installWebServerErrorOutput({
  service: 'test-web',
  source: process.env,
  routesManifest: process.argv[3] ?? '',
});

const later = (act: () => void): void => {
  setTimeout(act, 20);
};

const cases: Record<string, () => void> = {
  exception: () => {
    later(() => {
      throw failure();
    });
  },
  rejection: () => {
    void Promise.reject(failure());
  },
  postpone: () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- React's own signal
    void Promise.reject({ $$typeof: Symbol.for('react.postpone'), message: 'not an error' });
  },
  console: () => {
    console.error(failure());
    console.error('\u2a2f', failure());
    console.error(PLANTED);
    console.warn(PLANTED, { note: PLANTED });
    console.error();
  },
  settings: () => {
    console.error(
      Object.assign(new Error(PLANTED), {
        name: 'ConfigError',
        findings: [
          { code: 'CONFIG_MISSING', key: 'PUBLIC_API_BASE_URL', message: PLANTED },
          { code: 'CONFIG_INVALID', key: PLANTED, message: PLANTED },
          { code: PLANTED, key: 'PUBLIC_APP_ENV', message: PLANTED },
          PLANTED,
        ],
      }),
    );
  },
  request: () => {
    const context = { routePath: '/jobs/[id]', routeType: 'render', routerKind: PLANTED };
    output.requestFailed(failure(), context);
    output.requestFailed(failure(), { routePath: `/jobs/${PLANTED}`, routeType: PLANTED });
    output.requestFailed(PLANTED, undefined);
  },
};

cases[process.argv[2] ?? '']?.();
// the process goes on: this is printed after everything above, and the exit code stays 0
setTimeout(() => {
  console.log('still running');
  process.exit();
}, 200);
