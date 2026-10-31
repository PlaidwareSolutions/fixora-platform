/**
 * fixora-worker entry point (`apps/worker`).
 *
 * Since FIX-EVT-003 this is a running process: it starts the outbox dispatcher (see
 * `bootstrap.ts`) and stops it on SIGTERM or SIGINT, closing every connection before exit. A
 * configuration problem is reported as the standard findings on standard error and exits 1; no
 * value is ever printed. `pnpm --filter @fixora/worker start` runs the built `dist/main.js`.
 */
import { ConfigError, formatFinding } from '@fixora/platform-config';

import { startWorker } from './bootstrap.js';

const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    controller.abort();
  });
}

startWorker({ source: process.env, signal: controller.signal }).then(
  () => {
    process.exitCode = 0;
  },
  (error: unknown) => {
    if (error instanceof ConfigError) {
      for (const finding of error.findings) process.stderr.write(`${formatFinding(finding)}\n`);
    } else {
      const name = error instanceof Error ? error.name : 'Error';
      const message = error instanceof Error ? error.message : 'unknown failure';
      process.stderr.write(`fixora-worker failed to start: ${name}: ${message}\n`);
    }
    process.exitCode = 1;
  },
);
