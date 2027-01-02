/**
 * fixora-api entry point (`apps/api`).
 *
 * Since FIX-API-001 this is a running process: it starts the HTTP server (see `bootstrap.ts`) and
 * stops it on SIGTERM or SIGINT, closing every connection before exit. A configuration problem is
 * reported as the standard findings on standard error and exits 1; no value is ever printed. Any
 * other failure is reported as a start-up failure until the server is listening and as a shutdown
 * failure after, in one log line with the class, a known code such as `ECONNREFUSED` and the place in
 * our code, never a message or a value. An error nobody caught gets the same line (`uncaught.ts`). `pnpm --filter @fixora/api start` runs the built `dist/main.js`. The 13 domain modules
 * this process hosts arrive with their requirements; they are logical modules inside this one
 * deployable, never 13 services.
 */
import { uncaught } from './uncaught.js';

import { ConfigError, formatFinding } from '@fixora/platform-config';

import { startApi } from './bootstrap.js';

const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    controller.abort();
  });
}

let listening = false;

startApi({
  source: process.env,
  signal: controller.signal,
  onListening: () => {
    listening = true;
  },
  onTelemetry: uncaught.reportTo,
}).then(
  () => {
    process.exitCode = 0;
  },
  (error: unknown) => {
    if (error instanceof ConfigError) {
      for (const finding of error.findings) process.stderr.write(`${formatFinding(finding)}\n`);
    } else {
      uncaught.writeFailure(listening ? 'failed while stopping' : 'failed to start', error);
    }
    process.exitCode = 1;
  },
);
