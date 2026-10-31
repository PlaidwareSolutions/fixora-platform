/**
 * fixora-api entry point (`apps/api`).
 *
 * Since FIX-API-001 this is a running process: it starts the HTTP server (see `bootstrap.ts`) and
 * stops it on SIGTERM or SIGINT, closing every connection before exit. A configuration problem is
 * reported as the standard findings on standard error and exits 1; no value is ever printed. Any
 * other failure is reported as a start-up failure until the server is listening and as a shutdown
 * failure after, with the stable code of its cause (a driver code such as `ECONNREFUSED`) and never
 * a value. `pnpm --filter @fixora/api start` runs the built `dist/main.js`. The 13 domain modules
 * this process hosts arrive with their requirements; they are logical modules inside this one
 * deployable, never 13 services.
 */
import { ConfigError, formatFinding } from '@fixora/platform-config';

import { startApi } from './bootstrap.js';

const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    controller.abort();
  });
}

let listening = false;

function causeCode(error: Error): string {
  const cause: unknown = error.cause;
  if (!(cause instanceof Error)) return '';
  const code: unknown = (cause as { code?: unknown }).code;
  return ` (cause ${typeof code === 'string' ? code : cause.name})`;
}

startApi({
  source: process.env,
  signal: controller.signal,
  onListening: () => {
    listening = true;
  },
}).then(
  () => {
    process.exitCode = 0;
  },
  (error: unknown) => {
    if (error instanceof ConfigError) {
      for (const finding of error.findings) process.stderr.write(`${formatFinding(finding)}\n`);
    } else {
      const when = listening ? 'failed while stopping' : 'failed to start';
      const described =
        error instanceof Error
          ? `${error.name}: ${error.message}${causeCode(error)}`
          : 'Error: unknown failure';
      process.stderr.write(`fixora-api ${when}: ${described}\n`);
    }
    process.exitCode = 1;
  },
);
